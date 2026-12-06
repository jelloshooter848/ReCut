/**
 * Pure state machine for one FFmpeg export process watchdog (#179 section 5).
 *
 * Tracks `starting | encoding | finalizing | exited` so MP4 `+faststart` moov-atom rewrites
 * (where FFmpeg prints no progress for minutes on large files over USB/NAS) use a file-size-scaled
 * finalizing timeout instead of killing the finished render at 120 s.
 */

export type FfmpegRunPhase = 'starting' | 'encoding' | 'finalizing' | 'exited';

export interface FfmpegWatchState {
  readonly phase: FfmpegRunPhase;
  readonly lastProgressAt: number;
  readonly lastOutTimeSec: number;
  readonly lastTotalSize: number;
  readonly durationSec: number;
}

export type FfmpegWatchEvent =
  | { readonly type: 'progress'; readonly now: number; readonly outTimeSec?: number; readonly totalSize?: number; readonly ended?: boolean }
  | { readonly type: 'tick'; readonly now: number; readonly baseStallMs: number; readonly partBytes: number }
  | { readonly type: 'exit' };

export const FINALIZING_MIN_BYTES_PER_SEC = 5 * 1024 * 1024; // 5 MB/s conservative floor (USB/NAS)
const FINALIZING_DURATION_RATIO = 0.98;

export function createFfmpegWatch(now: number, durationSec: number): FfmpegWatchState {
  return {
    phase: 'starting',
    lastProgressAt: now,
    lastOutTimeSec: -1,
    lastTotalSize: -1,
    durationSec: Math.max(0, durationSec),
  };
}

/** Stall timeout while finalizing (e.g. MP4 +faststart rewrite): scales with output file size. */
export function finalizingStallMs(baseStallMs: number, partBytes: number): number {
  if (!Number.isFinite(partBytes) || partBytes <= 0) return baseStallMs;
  const scaled = Math.ceil(partBytes / FINALIZING_MIN_BYTES_PER_SEC) * 1000;
  return Math.max(baseStallMs, scaled);
}

export function activeStallLimitMs(state: FfmpegWatchState, baseStallMs: number, partBytes: number): number {
  return state.phase === 'finalizing' ? finalizingStallMs(baseStallMs, partBytes) : baseStallMs;
}

export function nextFfmpegWatch(
  state: FfmpegWatchState,
  event: FfmpegWatchEvent,
): { readonly state: FfmpegWatchState; readonly stalled: boolean } {
  if (state.phase === 'exited') return { state, stalled: false };

  switch (event.type) {
    case 'exit':
      return { state: { ...state, phase: 'exited' }, stalled: false };

    case 'progress': {
      let phase: FfmpegRunPhase = state.phase;
      let lastProgressAt = state.lastProgressAt;
      let lastOutTimeSec = state.lastOutTimeSec;
      let lastTotalSize = state.lastTotalSize;

      if (event.outTimeSec !== undefined && Number.isFinite(event.outTimeSec) && event.outTimeSec !== lastOutTimeSec) {
        lastOutTimeSec = event.outTimeSec;
        lastProgressAt = event.now;
        if (phase === 'starting') phase = 'encoding';
      }
      if (event.totalSize !== undefined && Number.isFinite(event.totalSize) && event.totalSize !== lastTotalSize) {
        lastTotalSize = event.totalSize;
        lastProgressAt = event.now;
        if (phase === 'starting') phase = 'encoding';
      }
      if (
        event.ended ||
        (state.durationSec > 0 && lastOutTimeSec >= state.durationSec * FINALIZING_DURATION_RATIO)
      ) {
        if (phase !== 'finalizing') {
          phase = 'finalizing';
          lastProgressAt = event.now;
        }
      }
      return {
        state: { ...state, phase, lastProgressAt, lastOutTimeSec, lastTotalSize },
        stalled: false,
      };
    }

    case 'tick': {
      const limit = activeStallLimitMs(state, event.baseStallMs, event.partBytes);
      const stalled = event.now - state.lastProgressAt >= limit;
      return { state, stalled };
    }
  }
}
