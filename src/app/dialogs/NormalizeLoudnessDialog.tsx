/**
 * Normalize Loudness dialog for selected timeline clips (#190).
 *
 * Measures each selected audio clip's source slice via FFmpeg's EBU R128 background job
 * (cached per content hash + stream + range, cancellable with live progress), then sets
 * every clip's `audio.gain` to hit the chosen target LUFS in a single undo step.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { NumberField } from '@/components/ui/NumberField';
import { Select } from '@/components/ui/Select';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { useStore } from '@/state/store';
import { activeSequence, selectedClips } from '@/state/selectors';
import { recutApi } from '@/state/mediaActions';
import { useJobsStore } from '@/app/jobsStore';
import { toast } from '@/components/ui/toastStore';
import type { Clip, ID, JobInfo, Sequence } from '@shared/model';
import {
  clampLoudnessTarget, clipGainForLoudness, DEFAULT_LOUDNESS_TARGET_LUFS, LOUDNESS_PRESETS,
  LOUDNESS_TARGET_MAX, LOUDNESS_TARGET_MIN, type LoudnessMeasureResult,
} from '@shared/loudness';
import { framesToSeconds } from '@shared/time';

interface NormalizeDialogState { open: boolean; setOpen(open: boolean): void }
export const useNormalizeLoudnessDialog = create<NormalizeDialogState>()((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
export function openNormalizeLoudnessDialog(): void { useNormalizeLoudnessDialog.getState().setOpen(true); }
export function closeNormalizeLoudnessDialog(): void { useNormalizeLoudnessDialog.getState().setOpen(false); }

/** Resolve all audio clips represented by the current selection (including linked audio clips of selected video clips). */
export function resolveTargetAudioClips(seq: Sequence, selected: Clip[]): Clip[] {
  const byId = new Map<ID, Clip>();
  const linkIds = new Set<ID>();
  for (const c of selected) {
    if (c.kind === 'audio') byId.set(c.id, c);
    if (c.linkId) linkIds.add(c.linkId);
  }
  if (linkIds.size > 0) {
    for (const t of seq.audioTracks) {
      if (t.locked) continue;
      for (const c of t.clips) {
        if (c.linkId && linkIds.has(c.linkId)) byId.set(c.id, c);
      }
    }
  }
  // Exclude clips on locked audio tracks
  const unlocked = new Set<ID>();
  for (const t of seq.audioTracks) {
    if (!t.locked) for (const c of t.clips) unlocked.add(c.id);
  }
  return [...byId.values()].filter((c) => unlocked.has(c.id));
}

function waitForJob(jobId: ID, signal: AbortSignal): Promise<JobInfo> {
  return new Promise((resolve, reject) => {
    const check = (jobs: JobInfo[]): boolean => {
      const j = jobs.find((x) => x.id === jobId);
      if (!j) return false;
      if (j.status === 'done' || j.status === 'failed' || j.status === 'canceled') {
        cleanup();
        resolve(j);
        return true;
      }
      return false;
    };
    const onAbort = () => {
      cleanup();
      reject(new Error('Canceled'));
    };
    const unsub = useJobsStore.subscribe((s) => { check(s.jobs); });
    const cleanup = () => {
      unsub();
      signal.removeEventListener('abort', onAbort);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) { onAbort(); return; }
    check(useJobsStore.getState().jobs);
  });
}

const PRESET_OPTIONS = [
  ...LOUDNESS_PRESETS.map((p) => ({ value: String(p.targetLufs), label: p.label })),
  { value: 'custom', label: 'Custom' },
];

export function NormalizeLoudnessDialog() {
  const open = useNormalizeLoudnessDialog((s) => s.open);
  const seq = useStore((s) => activeSequence(s));
  const media = useStore((s) => s.project.media);
  const selectedIds = useStore((s) => s.ui.selectedClipIds);
  const audioClips = useMemo(
    () => (open && seq ? resolveTargetAudioClips(seq, selectedClips(useStore.getState())) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, seq, selectedIds],
  );

  const [targetLufs, setTargetLufs] = useState(DEFAULT_LOUDNESS_TARGET_LUFS);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const activeJobIdsRef = useRef<ID[]>([]);

  useEffect(() => {
    if (!open) return;
    setRunning(false);
    setProgress(0);
    setStatusText('');
  }, [open]);

  if (!open) return null;

  const cancelRunning = () => {
    abortRef.current?.abort();
    const api = recutApi();
    for (const id of activeJobIdsRef.current) void api?.cancelJob(id).catch(() => {});
    activeJobIdsRef.current = [];
  };

  const handleClose = () => {
    if (running) cancelRunning();
    closeNormalizeLoudnessDialog();
  };

  const presetValue = LOUDNESS_PRESETS.some((p) => p.targetLufs === targetLufs) ? String(targetLufs) : 'custom';

  const apply = async () => {
    const api = recutApi();
    if (!seq || !audioClips.length) { closeNormalizeLoudnessDialog(); return; }
    if (!api?.measureLoudness) { toast('warn', 'Loudness measurement requires the desktop app'); return; }

    const target = clampLoudnessTarget(targetLufs);
    const ac = new AbortController();
    abortRef.current = ac;
    activeJobIdsRef.current = [];
    setRunning(true);
    setProgress(0);

    try {
      const gains: Record<ID, number> = {};
      let silentCount = 0;
      let failedCount = 0;
      const total = audioClips.length;

      for (let i = 0; i < total; i++) {
        if (ac.signal.aborted) break;
        const clip = audioClips[i];
        const m = media[clip.mediaId];
        if (!m || m.offline) { failedCount++; continue; }
        setStatusText(`Measuring ${clip.name} (${i + 1}/${total})…`);
        setProgress(i / total);

        const durationSec = framesToSeconds(clip.duration, seq.fps) * (clip.speed || 1);
        const streamIndex = clip.audioStream ?? m.preferredAudioStream;
        const job = await api.measureLoudness({
          mediaId: m.id,
          path: m.path,
          name: clip.name,
          streamIndex,
          startSec: Math.max(0, clip.sourceIn),
          durationSec: durationSec > 0 ? durationSec : undefined,
        });
        if (ac.signal.aborted) {
          void api.cancelJob(job.id).catch(() => {});
          break;
        }
        activeJobIdsRef.current.push(job.id);
        const final = await waitForJob(job.id, ac.signal);
        activeJobIdsRef.current = activeJobIdsRef.current.filter((id) => id !== job.id);

        if (final.status === 'canceled') { ac.abort(); break; }
        if (final.status === 'failed') { failedCount++; continue; }
        let res = final.result as LoudnessMeasureResult | undefined;
        if (!res && final.resultOmitted && api.getJobResult) {
          res = (await api.getJobResult(final.id)) as LoudnessMeasureResult | undefined;
        }
        if (!res || res.silent) { silentCount++; continue; }
        const gainDb = clipGainForLoudness(res.integratedLufs, target);
        if (gainDb === null) { silentCount++; continue; }
        gains[clip.id] = gainDb;
        setProgress((i + 1) / total);
      }

      if (ac.signal.aborted) {
        toast('info', 'Loudness normalization canceled');
        return;
      }

      const appliedCount = Object.keys(gains).length;
      if (appliedCount > 0) {
        useStore.getState().setClipsGain(seq.id, gains, `Normalize loudness (${target} LUFS)`);
        const extras: string[] = [];
        if (silentCount > 0) extras.push(`${silentCount} silent skipped`);
        if (failedCount > 0) extras.push(`${failedCount} failed`);
        const tail = extras.length ? ` (${extras.join(', ')})` : '';
        toast('ok', `Normalized ${appliedCount} clip${appliedCount === 1 ? '' : 's'} to ${target} LUFS${tail}`);
        closeNormalizeLoudnessDialog();
      } else if (silentCount > 0 && failedCount === 0) {
        toast('warn', 'Selected audio clips are silent and could not be normalized');
      } else {
        toast('error', 'Could not measure loudness for the selected clips');
      }
    } catch (e) {
      if (!ac.signal.aborted) {
        toast('error', `Loudness normalization failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
      activeJobIdsRef.current = [];
    }
  };

  return (
    <Dialog
      open
      title="Normalize Loudness"
      onClose={handleClose}
      width={420}
      onSubmit={() => { if (!running) void apply(); }}
      submitDisabled={!audioClips.length || running}
      footer={
        <>
          <Button onClick={handleClose}>{running ? 'Cancel' : 'Close'}</Button>
          <Button variant="primary" onClick={() => { void apply(); }} disabled={!audioClips.length || running} data-testid="normalize-apply">
            {running ? 'Measuring…' : 'Measure & Normalize'}
          </Button>
        </>
      }
    >
      <div className="col" style={{ gap: 10 }} data-testid="normalize-loudness-dialog">
        {!audioClips.length ? (
          <div className="text-dim text-sm">Select one or more unlocked audio clips (or linked video clips) first.</div>
        ) : (
          <div className="text-dim text-sm">
            Measures {audioClips.length} audio clip{audioClips.length === 1 ? '' : 's'} with EBU R128 and adjusts clip gain in one undo step.
          </div>
        )}
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <label className="text-dim" style={{ width: 90 }}>Preset</label>
          <Select
            value={presetValue}
            options={PRESET_OPTIONS}
            disabled={running}
            onChange={(v) => { if (v !== 'custom') setTargetLufs(Number(v)); }}
          />
        </div>
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <label className="text-dim" style={{ width: 90 }}>Target</label>
          <NumberField
            value={targetLufs}
            onChange={(v) => setTargetLufs(clampLoudnessTarget(v))}
            min={LOUDNESS_TARGET_MIN}
            max={LOUDNESS_TARGET_MAX}
            step={0.5}
            precision={1}
            unit="LUFS"
            disabled={running}
          />
        </div>
        {running ? (
          <div className="col" style={{ gap: 4 }}>
            <div className="text-xs text-dim ellipsis">{statusText}</div>
            <ProgressBar value={progress} />
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
