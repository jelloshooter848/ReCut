/**
 * Background EBU R128 loudness measurement worker (`ebur128`) with disk cache (#190).
 *
 * Runs as a cancellable JobQueue job in the 'media' lane with progress reporting, and caches
 * measurements under `<cacheDir>/loudness/` keyed by content hash + audio stream + range.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { JobInfo } from '@shared/model';
import {
  parseEbur128Summary,
  type LoudnessMeasureRequest,
  type LoudnessMeasureResult,
  type LoudnessMeasurement,
} from '@shared/loudness';
import type { JobQueue, JobRunContext } from '../jobs/jobQueue';
import { inFlightJob, trackInFlight, type InFlight } from '../jobs/inFlight';
import { cacheKeyForPath, cacheSubdir, removeQuietly } from './cache';
import { FfmpegError, ffmpegFileArg, runFfmpeg } from './ffmpeg';
import { probeMedia } from './probe';

const LOUDNESS_CACHE_VERSION = 1;
interface CachedLoudness {
  version: number;
  integratedLufs: number | null;
  lra?: number;
  peakDbfs?: number;
  silent?: boolean;
}

const inFlightLoudness: InFlight = new WeakMap();

function rangeKey(req: LoudnessMeasureRequest): string {
  const s = req.streamIndex !== undefined ? `s${req.streamIndex}` : 'sdef';
  const start = req.startSec !== undefined && req.startSec > 0 ? Math.round(req.startSec * 1000) : 0;
  const dur = req.durationSec !== undefined && req.durationSec > 0 ? Math.round(req.durationSec * 1000) : 0;
  return `${s}_${start}_${dur}`;
}

export function loudnessCachePath(contentKey: string, req: LoudnessMeasureRequest): string {
  return path.join(cacheSubdir('loudness'), `${contentKey}_${rangeKey(req)}.json`);
}

async function readCached(file: string): Promise<LoudnessMeasurement | null> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as CachedLoudness;
    if (raw.version !== LOUDNESS_CACHE_VERSION) return null;
    if (raw.silent || raw.integratedLufs === null) {
      return { integratedLufs: -Infinity, silent: true };
    }
    if (typeof raw.integratedLufs !== 'number' || !Number.isFinite(raw.integratedLufs)) return null;
    return {
      integratedLufs: raw.integratedLufs,
      ...(typeof raw.lra === 'number' ? { lra: raw.lra } : {}),
      ...(typeof raw.peakDbfs === 'number' ? { peakDbfs: raw.peakDbfs } : {}),
      silent: false,
    };
  } catch {
    return null;
  }
}

async function writeCached(file: string, m: LoudnessMeasurement): Promise<void> {
  const payload: CachedLoudness = {
    version: LOUDNESS_CACHE_VERSION,
    integratedLufs: Number.isFinite(m.integratedLufs) ? m.integratedLufs : null,
    ...(m.lra !== undefined ? { lra: m.lra } : {}),
    ...(m.peakDbfs !== undefined ? { peakDbfs: m.peakDbfs } : {}),
    silent: Boolean(m.silent || !Number.isFinite(m.integratedLufs)),
  };
  const part = `${file}.part-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await fsp.writeFile(part, JSON.stringify(payload), 'utf8');
    await fsp.rename(part, file);
  } catch {
    await removeQuietly(part);
  }
}

/** Measure integrated loudness (LUFS) of a media file or slice via FFmpeg `ebur128`. */
export async function measureLoudness(
  req: LoudnessMeasureRequest,
  ctx?: Pick<JobRunContext, 'signal' | 'setProgress' | 'onCancel'>,
): Promise<LoudnessMeasureResult> {
  const key = await cacheKeyForPath(req.path);
  const cacheFile = loudnessCachePath(key, req);
  const cached = await readCached(cacheFile);
  if (cached) {
    ctx?.setProgress(1, 'Cached');
    return { ...cached, cached: true };
  }

  const probe = await probeMedia(req.path);
  if (probe.audio.length === 0) {
    const silent: LoudnessMeasurement = { integratedLufs: -Infinity, silent: true };
    await writeCached(cacheFile, silent);
    ctx?.setProgress(1, 'No audio');
    return { ...silent, cached: false };
  }

  const mapSpec = req.streamIndex !== undefined && probe.audio.some((a) => a.index === req.streamIndex)
    ? `0:${req.streamIndex}`
    : '0:a:0';
  const start = req.startSec !== undefined && req.startSec > 0 ? req.startSec : 0;
  const fullDur = probe.duration > 0 ? Math.max(0.05, probe.duration - start) : 0;
  const dur = req.durationSec !== undefined && req.durationSec > 0
    ? (fullDur > 0 ? Math.min(req.durationSec, fullDur) : req.durationSec)
    : fullDur;

  const args: string[] = [];
  if (start > 0) args.push('-ss', start.toFixed(4));
  args.push('-i', ffmpegFileArg(req.path));
  if (req.durationSec !== undefined && req.durationSec > 0) args.push('-t', req.durationSec.toFixed(4));
  args.push(
    '-map', mapSpec,
    '-vn', '-sn', '-dn',
    '-af', 'ebur128=peak=true',
    '-f', 'null',
    '-',
  );

  ctx?.setProgress(0, 'Measuring loudness');
  const run = runFfmpeg(args, {
    stdout: 'progress',
    loglevel: 'info',
    duration: dur > 0 ? dur : undefined,
    signal: ctx?.signal,
    onProgress: (p) => ctx?.setProgress(p, `Measuring ${Math.round(p * 100)}%`),
  });
  ctx?.onCancel(() => run.cancel());

  const res = await run.promise;
  if (ctx?.signal.aborted) throw new FfmpegError('loudness measurement canceled', { canceled: true });
  const parsed = parseEbur128Summary(res.stderr);
  if (!parsed) {
    throw new Error('Could not read EBU R128 loudness measurement from FFmpeg output');
  }
  await writeCached(cacheFile, parsed);
  ctx?.setProgress(1, parsed.silent ? 'Silent' : `${parsed.integratedLufs.toFixed(1)} LUFS`);
  return { ...parsed, cached: false };
}

/** Queue (or join) a background loudness measurement job (#190). */
export async function startLoudnessJob(queue: JobQueue, req: LoudnessMeasureRequest): Promise<JobInfo> {
  const key = await cacheKeyForPath(req.path);
  const dedupeKey = `${key}_${rangeKey(req)}`;
  const existing = inFlightJob(queue, inFlightLoudness, dedupeKey);
  if (existing) return existing;
  const label = req.name || path.basename(req.path);
  const job = queue.add<LoudnessMeasureResult>({
    kind: 'loudness',
    title: `Measure loudness · ${label}`,
    mediaId: req.mediaId,
    run: (ctx) => measureLoudness(req, ctx),
  });
  trackInFlight(queue, inFlightLoudness, dedupeKey, job.id);
  return job;
}
