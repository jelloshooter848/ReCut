/**
 * Routes main-process job results into the project store:
 *  - proxy: queued/running/ready/failed → media.proxy (+ media element invalidation when ready)
 *  - sceneDetect: done → detected scenes; failed → status
 *  - export: toasts
 *  - download (OCR language installs): toasts + refresh of the OCR language list (src/state/ocrStatus.ts)
 *  - ocr: done → the OCR subtitle track of that media + stream (added, or the earlier one replaced); toasts
 *  - channelProxy: → media.channelProxies (preview audio of clips' channel selections; ./channelProxies.ts)
 *  - transcribe: done → the Whisper subtitle track of that media + audio stream + language (added, or replaced); toasts
 *  - download of a Whisper model: toasts + refresh of the model list (src/state/whisperStatus.ts)
 *  - collect (Collect Project): toasts
 * This is the ONLY job→project mirror (jobsStore → store): each terminal result is applied once (by job id) and
 * every write is additionally guarded by the media's current state, so results survive a project reload without
 * double-applying. Jobs are also mirrored into store.jobs so panels may read either store consistently.
 *
 * Note: status writes are quiet (not undoable) but per-tick progress is still NOT written to the store (only
 * status transitions); live progress is read from jobsStore by the UI.
 */
import { nextProxy } from '@shared/proxyState';
import { nextSceneDetectStatus } from '@shared/sceneDetectState';
import { suggestJobFinished } from '@/panels/project/suggestScenes';
import { mediaSpeechCues, nameFromSpeech } from '@shared/sceneNaming';
import type { JobInfo } from '@shared/model';
import type { SceneDetectResult, SuggestScenesResult } from '@shared/ipc';
import { useStore } from '@/state/store';
import { useJobsStore } from './jobsStore';
import { invalidateMediaPath } from './media';
import { requeueStaleProxy } from '@/state/mediaActions';
import { toast } from '@/components/ui/toastStore';
import { useOcrStatus } from '@/state/ocrStatus';
import { OCR_TITLE_TAIL, ocrTrackName } from '@/ocr/ocrUi';
import { iso6392ForOcr, ocrLanguage, type OcrResult } from '@shared/ocr';
import { uid } from '@shared/ids';
import { routeChannelProxyJob } from './channelProxies';
import { useWhisperStatus } from '@/state/whisperStatus';
import { isWhisperDownload, resumeTranscribe, useWhisperUi, whisperDownloadName } from '@/whisper/whisperUi';
import { whisperLanguage, whisperModel, whisperTrackName, type TranscribeResult } from '@shared/whisper';
import type { CollectResult } from '@shared/collect';

interface ProxyResultLike {
  path: string;
  width?: number;
  height?: number;
  cached?: boolean;
  audioStreams?: number[];
  sourcePath?: string;
  sourcePaths?: Record<string, string>;
}
interface ExportResultLike { outputPath?: string; sidecarPath?: string; warnings?: string[]; sourceWarnings?: string[] }

const handled = new Set<string>();
const fetchingResult = new Set<string>();
const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const isTerminal = (j: JobInfo) => j.status === 'done' || j.status === 'failed' || j.status === 'canceled';

/** Claim a terminal job id; false when it was already applied. */
function claim(job: JobInfo): boolean {
  if (handled.has(job.id)) return false;
  handled.add(job.id);
  return true;
}

function routeProxy(job: JobInfo): void {
  const st = useStore.getState();
  const targetIds = job.mediaIds?.length ? job.mediaIds : job.mediaId ? [job.mediaId] : [];
  const targets = targetIds.map((id) => st.project.media[id]).filter((m): m is NonNullable<typeof m> => !!m);
  if (targets.length === 0) return;
  switch (job.status) {
    case 'queued':
    case 'running':
    case 'canceling':
      for (const media of targets) {
        const next = nextProxy(media.proxy, { type: 'jobUpdate', status: job.status, jobId: job.id, progress: job.progress || 0 });
        if (next !== media.proxy) st.setProxy(media.id, next);
      }
      break;
    case 'done': {
      if (!claim(job)) return;
      const r = (job.result ?? null) as ProxyResultLike | null;
      for (const media of targets) {
        if (!r?.path) {
          if (media.proxy.status !== 'failed') st.setProxy(media.id, nextProxy(media.proxy, { type: 'jobFailed', jobId: job.id, error: 'Proxy job finished without a result' }));
          continue;
        }
        if (media.proxy.status === 'ready' && media.proxy.path === r.path) continue;
        // Drop stale elements BEFORE the store change: setProxy synchronously re-renders the paused Program frame.
        invalidateMediaPath(media.path);
        invalidateMediaPath(r.path);
        const next = nextProxy(media.proxy, {
          type: 'jobDone',
          jobId: job.id,
          path: r.path,
          width: r.width,
          height: r.height,
          audioStreams: r.audioStreams,
          sourcePath: r.sourcePaths?.[media.id] ?? r.sourcePath,
          currentSourcePath: media.path,
        });
        st.setProxy(media.id, next);
        if (next.status !== 'ready') continue;
        if (requeueStaleProxy(media.id)) continue;
        if (!r.cached) toast('ok', `Proxy ready: ${media.name}`);
      }
      break;
    }
    case 'failed':
      if (!claim(job)) return;
      for (const media of targets) {
        const err = job.error ?? 'Proxy failed';
        if (media.proxy.status === 'failed' && media.proxy.error === err) continue;
        st.setProxy(media.id, nextProxy(media.proxy, { type: 'jobFailed', jobId: job.id, error: err }));
        toast('error', `Proxy failed for ${media.name}: ${job.error ?? 'unknown error'}`);
      }
      break;
    case 'canceled':
      if (!claim(job)) return;
      for (const media of targets) {
        const next = nextProxy(media.proxy, { type: 'jobCanceled', jobId: job.id });
        if (next !== media.proxy) st.setProxy(media.id, next);
      }
      break;
  }
}

function routeSceneDetect(job: JobInfo): void {
  const st = useStore.getState();
  const media = job.mediaId ? st.project.media[job.mediaId] : undefined;
  if (!media) return;
  const hasShots = media.detectedScenes.length > 0;
  switch (job.status) {
    case 'queued':
    case 'running':
      if (media.sceneDetectStatus !== 'running') st.setSceneDetectStatus(media.id, 'running');
      break;
    case 'canceling':
      break;
    case 'done': {
      if (!claim(job)) return;
      const r = (job.result ?? null) as SceneDetectResult | null;
      if (!r || !Array.isArray(r.boundaries)) {
        if (media.sceneDetectStatus !== 'failed') { st.setSceneDetectStatus(media.id, 'failed'); toast('error', `Shot detection returned no result for ${media.name}`); }
        return;
      }
      const step = nextSceneDetectStatus(media.sceneDetectStatus, hasShots, {
        type: 'succeeded', sourcePath: r.sourcePath ?? job.meta?.sourcePath, currentSourcePath: media.path,
      });
      if (!step.applyShots) {
        if (step.status !== media.sceneDetectStatus) st.setSceneDetectStatus(media.id, step.status);
        return;
      }
      if (media.sceneDetectStatus === 'done' && media.detectedScenes.length > 0) return; // already applied
      // Name the shots from what is said in them when the media has a transcript or subtitles (#144).
      const cues = st.project.settings.nameShotsFromTranscript ? mediaSpeechCues(media, st.project.subtitleTracks) : null;
      st.setDetectedScenes(media.id, r.boundaries, r.duration > 0 ? r.duration : media.probe?.duration ?? 0, cues ? (a, b) => nameFromSpeech(cues, a, b) : undefined);
      toast('ok', `${r.boundaries.length} cut${r.boundaries.length === 1 ? '' : 's'} detected in ${media.name}`);
      break;
    }
    case 'failed': {
      if (!claim(job)) return;
      if (media.sceneDetectStatus === 'failed') return;
      st.setSceneDetectStatus(media.id, 'failed');
      toast('error', `Shot detection failed for ${media.name}: ${job.error ?? 'unknown error'}`);
      break;
    }
    case 'canceled': {
      if (!claim(job)) return;
      const step = nextSceneDetectStatus(media.sceneDetectStatus, hasShots, { type: 'canceled' });
      if (step.status !== media.sceneDetectStatus) st.setSceneDetectStatus(media.id, step.status);
      break;
    }
  }
}

function routeExport(job: JobInfo): void {
  if (!isTerminal(job) || !claim(job)) return;
  const r = (job.result ?? null) as ExportResultLike | null;
  if (job.status === 'done') {
    const out = r?.outputPath;
    toast('ok', out ? `Export finished: ${baseName(out)}` : 'Export finished', 8000);
    // A source FFmpeg could not read in full (electron/export/ffmpegWarnings.ts) comes first and stays up longer:
    // part of the file is silent or frozen. Its text already starts "Export finished, but ...".
    const src = r?.sourceWarnings?.length ? r.sourceWarnings[0] : undefined;
    const more = (r?.warnings?.length ?? 0) > 1 ? ` (+${r!.warnings!.length - 1} more)` : '';
    if (src) toast('warn', `${src}${more}`, 15000);
    else if (r?.warnings?.length) toast('warn', `Export warnings: ${r.warnings[0]}${r.warnings.length > 1 ? ` (+${r.warnings.length - 1})` : ''}`);
  } else if (job.status === 'failed') {
    toast('error', `Export failed: ${job.error ?? 'unknown error'}`);
  } else {
    toast('info', 'Export canceled');
  }
}

/** "English" from a download job titled "Install English OCR data (4.1 MB)"; the title itself otherwise. */
function downloadName(job: JobInfo): string {
  return /^Install (.+) OCR data\b/.exec(job.title)?.[1] ?? job.title;
}

function routeDownload(job: JobInfo): void {
  if (!isTerminal(job) || !claim(job)) return;
  if (isWhisperDownload(job)) {
    const model = whisperDownloadName(job);
    const id = useWhisperStatus.getState().models?.find((m) => m.name === model)?.id ?? null;
    if (job.status === 'done') {
      // #110: back to the Transcribe dialog closed for this download, with its choices and the new model.
      const waiting = !!useWhisperUi.getState().draft && !useWhisperUi.getState().transcribeFor;
      if (waiting) toast('ok', `${model} transcription model installed`, 0, { label: 'Transcribe…', run: () => resumeTranscribe(id) });
      else toast('ok', `${model} transcription model installed`, 8000);
    } else if (job.status === 'failed') {
      const api = window.recut;
      toast('error', `Could not install the ${model} transcription model: ${job.error ?? 'unknown error'}`, 12_000,
        id && api ? { label: 'Retry', run: () => { void api.whisperInstallModel(id).then(() => useWhisperStatus.getState().refresh()).catch((e: unknown) => toast('error', `Could not install the ${model} model: ${e instanceof Error ? e.message : String(e)}`)); } } : undefined);
    } else toast('info', `${model} model download canceled`);
    void useWhisperStatus.getState().refresh();
    return;
  }
  const name = downloadName(job);
  if (job.status === 'done') toast('ok', `${name} OCR language installed`);
  else if (job.status === 'failed') toast('error', `Could not install ${name} OCR data: ${job.error ?? 'unknown error'}`);
  else toast('info', `${name} OCR download canceled`);
  void useOcrStatus.getState().refresh();
}

/** "#3 (English)" from an OCR job title ("Read subtitles with OCR: film.mkv #3 (English)"); the title otherwise. */
function ocrJobLabel(job: JobInfo): string {
  return OCR_TITLE_TAIL.exec(job.title)?.[0] ?? job.title;
}

function isOcrResult(r: unknown): r is OcrResult {
  if (!r || typeof r !== 'object') return false;
  const o = r as Partial<OcrResult>;
  return Array.isArray(o.cues) && typeof o.language === 'string' && Number.isInteger(o.streamIndex);
}

function routeOcr(job: JobInfo): void {
  if (!isTerminal(job)) return;
  const st = useStore.getState();
  // If this job belongs to another project (user switched projects while OCR ran), leave it unclaimed (#179 section 11).
  if (job.meta?.projectId && job.meta.projectId !== st.project.id) return;
  if (!claim(job)) return;
  const media = job.mediaId ? st.project.media[job.mediaId] : undefined;
  if (job.status === 'failed') { toast('error', `OCR failed for ${media?.name ?? 'media'} ${ocrJobLabel(job)}: ${job.error ?? 'unknown error'}`); return; }
  if (job.status === 'canceled') { toast('info', `OCR canceled (${ocrJobLabel(job)})`); return; }
  const r = job.result;
  if (!isOcrResult(r)) { toast('error', `OCR returned no result (${ocrJobLabel(job)})`); return; }
  const name = ocrLanguage(r.language)?.name ?? r.language;
  const where = `#${r.streamIndex} (${name})`;
  if (!media) { toast('warn', `OCR of ${where} finished, but its media is no longer in the project`); return; }
  if (r.cues.length === 0) { toast('warn', `No subtitle text read from ${media.name} ${where}`); return; }
  const stream = media.probe?.subtitles.find((s) => s.index === r.streamIndex);
  st.putOcrSubtitleTrack({
    id: uid('sub'),
    name: ocrTrackName(r.language, r.streamIndex),
    language: stream?.language && stream.language !== 'und' ? stream.language : iso6392ForOcr(r.language),
    mediaId: media.id,
    cues: r.cues.map((c) => ({ ...c })),
    origin: 'ocr',
    streamIndex: r.streamIndex,
  });
  const n = r.cues.length;
  toast('ok', `${n} subtitle line${n === 1 ? '' : 's'} read from ${where}${r.cached ? ' (from cache)' : ''}`);
}

function isTranscribeResult(r: unknown): r is TranscribeResult {
  if (!r || typeof r !== 'object') return false;
  const o = r as Partial<TranscribeResult>;
  return Array.isArray(o.cues) && typeof o.language === 'string' && typeof o.model === 'string' && Number.isInteger(o.streamIndex);
}

function routeTranscribe(job: JobInfo): void {
  if (!isTerminal(job)) return;
  const st = useStore.getState();
  // If this job belongs to another project (user switched projects while transcribing), leave it unclaimed (#179 section 11).
  if (job.meta?.projectId && job.meta.projectId !== st.project.id) return;
  if (!claim(job)) return;
  const media = job.mediaId ? st.project.media[job.mediaId] : undefined;
  const label = media?.name ?? 'media';
  if (job.status === 'failed') { toast('error', `Transcription of ${label} failed: ${job.error ?? 'unknown error'}`); return; }
  if (job.status === 'canceled') { toast('info', `Transcription of ${label} canceled`); return; }
  const r = job.result;
  if (!isTranscribeResult(r)) { toast('error', `Transcription of ${label} returned no result`); return; }
  if (!media) { toast('warn', `Transcription finished, but its media is no longer in the project`); return; }
  if (r.cues.length === 0) { toast('warn', `No speech recognized in ${media.name}`); return; }
  const several = (media.probe?.audio.length ?? 0) > 1;
  const modelName = whisperModel(r.model)?.name ?? useWhisperStatus.getState().models?.find((x) => x.id === r.model)?.name ?? r.model;
  st.putWhisperSubtitleTrack({
    id: uid('sub'),
    name: whisperTrackName(r.language, modelName, r.translate, several ? r.streamIndex : undefined),
    language: whisperLanguage(r.language)?.iso6392 ?? 'und',
    mediaId: media.id,
    cues: r.cues.map((c) => ({ ...c })),
    origin: 'whisper',
    streamIndex: r.streamIndex,
  });
  const n = r.cues.length;
  toast('ok', `${n} line${n === 1 ? '' : 's'} transcribed from ${media.name} (Whisper ${modelName})${r.cached ? ' (from cache)' : ''}`);
}

function routeCollect(job: JobInfo): void {
  if (!isTerminal(job) || !claim(job)) return;
  if (job.status === 'done') {
    const r = (job.result ?? null) as CollectResult | null;
    toast('ok', r ? `Project collected to ${r.folder}` : 'Project collected', 8000);
    if (r?.missing.length) toast('warn', `Collect skipped ${r.missing.length} missing file${r.missing.length === 1 ? '' : 's'}: ${r.missing.map((m) => m.names[0] ?? baseName(m.path)).slice(0, 3).join(', ')}${r.missing.length > 3 ? ', …' : ''}`, 8000);
  } else if (job.status === 'failed') {
    toast('error', `Collect failed: ${job.error ?? 'unknown error'}`, 10_000);
  } else {
    // A queued Collect canceled before starting created no folder (#179 section 16).
    toast('info', job.startedAt ? 'Collect canceled; the destination folder is marked incomplete' : 'Collect canceled');
  }
}

/** Suggest Scenes analysis (#151): keep the result and open its review. */
function routeSuggestScenes(job: JobInfo): void {
  if (!job.mediaId || (job.status !== 'done' && job.status !== 'failed' && job.status !== 'canceled')) return;
  if (!claim(job)) return;
  suggestJobFinished(job.mediaId, job.status, job.status === 'done' ? (job.result ?? null) as SuggestScenesResult | null : null, job.error);
}

/** Reveal an exported file in the OS file manager (for UI that renders export results). */
export function revealExport(path: string): void { void window.recut?.showItemInFolder?.(path).catch(() => { /* ignore */ }); }

function routeSingleJob(job: JobInfo): void {
  if (job.kind === 'proxy') routeProxy(job);
  else if (job.kind === 'sceneDetect') routeSceneDetect(job);
  else if (job.kind === 'suggestScenes') routeSuggestScenes(job);
  else if (job.kind === 'export') routeExport(job);
  else if (job.kind === 'download') routeDownload(job);
  else if (job.kind === 'ocr') routeOcr(job);
  else if (job.kind === 'channelProxy') {
    // Claim terminal channelProxy jobs once so pruned entries never resurrect on subsequent snapshots (#179 section 6).
    if (!isTerminal(job) || claim(job)) routeChannelProxyJob(job);
  }
  else if (job.kind === 'transcribe') routeTranscribe(job);
  else if (job.kind === 'collect') routeCollect(job);
}

/** True only when the active project will actually consume and claim this omitted finished job's payload. */
function canRouteOmittedResult(job: JobInfo): boolean {
  const st = useStore.getState();
  switch (job.kind) {
    case 'ocr':
    case 'transcribe':
      return !(job.meta?.projectId && job.meta.projectId !== st.project.id);
    case 'proxy': {
      const ids = job.mediaIds?.length ? job.mediaIds : job.mediaId ? [job.mediaId] : [];
      return ids.some((id) => !!st.project.media[id]);
    }
    case 'sceneDetect':
      return !!(job.mediaId && st.project.media[job.mediaId]);
    case 'suggestScenes':
      return !!job.mediaId;
    case 'export':
    case 'collect':
    case 'channelProxy':
      return true;
    default:
      return false;
  }
}

/** Apply a job list to the store (exported for tests). */
export function routeJobs(jobs: JobInfo[]): void {
  useStore.getState().setJobs(jobs);
  const getJobResult = typeof window !== 'undefined' ? window.recut?.getJobResult : undefined;
  for (const job of jobs) {
    try {
      // If a finished job arrived via a slim snapshot (e.g. after renderer reload #181/#187) with its
      // payload omitted, fetch the full result on demand only when eligible for the current project.
      if (job.status === 'done' && job.result === undefined && job.resultOmitted && !handled.has(job.id) && getJobResult) {
        if (!canRouteOmittedResult(job)) continue;
        if (!fetchingResult.has(job.id)) {
          fetchingResult.add(job.id);
          void getJobResult(job.id).then((res) => {
            fetchingResult.delete(job.id);
            if (!handled.has(job.id)) routeSingleJob({ ...job, result: res, resultOmitted: false });
          }).catch(() => {
            fetchingResult.delete(job.id);
          });
        }
        continue;
      }
      routeSingleJob(job);
    } catch (e) {
      console.error('[jobsRouter] failed to route job', job.id, e);
    }
  }
  // Forget ids that left the main-process list so a cleared queue cannot grow the set unbounded.
  if (handled.size > 1000) { const alive = new Set(jobs.map((j) => j.id)); for (const id of handled) if (!alive.has(id)) handled.delete(id); }
}

export function resetJobsRouter(): void { handled.clear(); fetchingResult.clear(); }

let unsubscribe: (() => void) | null = null;

/** Subscribe to the jobs mirror. Idempotent; returns a dispose function. */
export function initJobsRouter(): () => void {
  if (unsubscribe) return unsubscribe;
  routeJobs(useJobsStore.getState().jobs);
  const off = useJobsStore.subscribe((s, prev) => { if (s.jobs !== prev.jobs) routeJobs(s.jobs); });
  unsubscribe = () => { off(); unsubscribe = null; };
  return unsubscribe;
}
