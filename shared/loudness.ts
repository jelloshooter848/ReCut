/**
 * Loudness measurement (EBU R128 / LUFS) and two-pass loudnorm helpers (#190).
 *
 * Pure module (no Node / DOM / Electron imports) shared by main, renderer, and tests.
 */
import type { ID } from './model';

export const DEFAULT_LOUDNESS_TARGET_LUFS = -16;
export const DEFAULT_LOUDNESS_TRUE_PEAK_DB = -1.5;
export const DEFAULT_LOUDNESS_LRA = 11;
export const LOUDNESS_TARGET_MIN = -40;
export const LOUDNESS_TARGET_MAX = -5;
export const CLIP_GAIN_MIN_DB = -60;
export const CLIP_GAIN_MAX_DB = 24;

export interface LoudnessPreset {
  readonly label: string;
  readonly targetLufs: number;
}

export const LOUDNESS_PRESETS: readonly LoudnessPreset[] = [
  { label: 'Web / YouTube (-14 LUFS)', targetLufs: -14 },
  { label: 'Streaming / General (-16 LUFS)', targetLufs: -16 },
  { label: 'EBU R128 Broadcast (-23 LUFS)', targetLufs: -23 },
  { label: 'ATSC A/85 Cinema / TV (-24 LUFS)', targetLufs: -24 },
];

export interface LoudnessMeasurement {
  /** Integrated loudness in LUFS (-Infinity for silence). */
  integratedLufs: number;
  /** Loudness range (LRA) in LU, when reported. */
  lra?: number;
  /** Sample / true peak in dBFS, when reported. */
  peakDbfs?: number;
  /** True when the audio contains no measurable signal (-inf LUFS). */
  silent?: boolean;
}

export interface LoudnessMeasureRequest {
  mediaId: ID;
  path: string;
  /** Optional display name for the Jobs tab. */
  name?: string;
  /** Absolute ffprobe audio stream index (default: first audio stream). */
  streamIndex?: number;
  /** Optional clip slice start in media seconds. */
  startSec?: number;
  /** Optional clip slice duration in media seconds. */
  durationSec?: number;
}

export interface LoudnessMeasureResult extends LoudnessMeasurement {
  cached: boolean;
}

export interface LoudnormPass1Stats {
  input_i: number;
  input_tp: number;
  input_lra: number;
  input_thresh: number;
  target_offset: number;
}

export function clampLoudnessTarget(lufs: number): number {
  if (!Number.isFinite(lufs)) return DEFAULT_LOUDNESS_TARGET_LUFS;
  return Math.max(LOUDNESS_TARGET_MIN, Math.min(LOUDNESS_TARGET_MAX, Math.round(lufs * 10) / 10));
}

/**
 * Compute the clip `audio.gain` (dB) needed so a clip whose un-gained source measures `measuredLufs`
 * plays at `targetLufs`. Returns `null` when `measuredLufs` is non-finite (silence).
 */
export function clipGainForLoudness(
  measuredLufs: number,
  targetLufs: number,
  minDb = CLIP_GAIN_MIN_DB,
  maxDb = CLIP_GAIN_MAX_DB,
): number | null {
  if (!Number.isFinite(measuredLufs) || !Number.isFinite(targetLufs)) return null;
  const raw = targetLufs - measuredLufs;
  const clamped = Math.max(minDb, Math.min(maxDb, raw));
  return Math.round(clamped * 10) / 10;
}

/**
 * Parse FFmpeg `ebur128=peak=true` summary lines from stderr.
 *
 * FFmpeg prints a summary block at the end:
 * ```
 *   Integrated loudness:
 *     I:         -23.4 LUFS
 *     Threshold: -33.5 LUFS
 *   Loudness range:
 *     LRA:         6.2 LU
 *   True peak:
 *     Peak:       -2.1 dBFS
 * ```
 */
export function parseEbur128Summary(stderr: string): LoudnessMeasurement | null {
  const summaryIdx = stderr.lastIndexOf('Summary:');
  const block = summaryIdx >= 0 ? stderr.slice(summaryIdx) : stderr;

  const iMatch = /^\s*I:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*LUFS/im.exec(block);
  if (!iMatch) return null;
  const rawI = iMatch[1].toLowerCase();
  if (rawI === '-inf' || rawI === 'inf') {
    return { integratedLufs: -Infinity, silent: true };
  }
  const integratedLufs = Number(rawI);
  if (!Number.isFinite(integratedLufs)) return null;

  const lraMatch = /^\s*LRA:\s*(-?\d+(?:\.\d+)?)\s*LU/im.exec(block);
  const peakMatch = /^\s*Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/im.exec(block);
  const lra = lraMatch ? Number(lraMatch[1]) : undefined;
  const peakDbfs = peakMatch ? Number(peakMatch[1]) : undefined;

  return {
    integratedLufs,
    ...(lra !== undefined && Number.isFinite(lra) ? { lra } : {}),
    ...(peakDbfs !== undefined && Number.isFinite(peakDbfs) ? { peakDbfs } : {}),
    silent: integratedLufs <= -70,
  };
}

/**
 * Parse the JSON measurements printed by FFmpeg `loudnorm=...:print_format=json` on pass 1.
 * Returns null if the JSON block is missing or the audio is pure silence (`input_i` is `-inf`).
 */
export function parseLoudnormJson(stderr: string): LoudnormPass1Stats | null {
  // Find the last JSON object containing "input_i"
  const re = /\{[^{}]*"input_i"[^{}]*\}/g;
  let last: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr)) !== null) last = m[0];
  if (!last) return null;
  try {
    const obj = JSON.parse(last) as Record<string, unknown>;
    const num = (k: string): number => Number(obj[k]);
    const stats: LoudnormPass1Stats = {
      input_i: num('input_i'),
      input_tp: num('input_tp'),
      input_lra: num('input_lra'),
      input_thresh: num('input_thresh'),
      target_offset: num('target_offset'),
    };
    if (!Number.isFinite(stats.input_i) || stats.input_i <= -70) return null;
    if (!Number.isFinite(stats.input_tp) || !Number.isFinite(stats.input_lra) || !Number.isFinite(stats.input_thresh) || !Number.isFinite(stats.target_offset)) {
      return null;
    }
    return stats;
  } catch {
    return null;
  }
}

/** Build the FFmpeg pass-1 measurement filter string for two-pass `loudnorm`. */
export function buildLoudnormMeasureFilter(
  targetLufs: number,
  tp = DEFAULT_LOUDNESS_TRUE_PEAK_DB,
  lra = DEFAULT_LOUDNESS_LRA,
): string {
  const I = clampLoudnessTarget(targetLufs);
  return `loudnorm=I=${I}:TP=${tp}:LRA=${lra}:print_format=json`;
}

/** Build the FFmpeg pass-2 linear apply filter string for two-pass `loudnorm`. */
export function buildLoudnormApplyFilter(
  targetLufs: number,
  stats: LoudnormPass1Stats,
  tp = DEFAULT_LOUDNESS_TRUE_PEAK_DB,
  lra = DEFAULT_LOUDNESS_LRA,
): string {
  const I = clampLoudnessTarget(targetLufs);
  return (
    `loudnorm=I=${I}:TP=${tp}:LRA=${lra}`
    + `:measured_I=${stats.input_i.toFixed(2)}`
    + `:measured_LRA=${stats.input_lra.toFixed(2)}`
    + `:measured_TP=${stats.input_tp.toFixed(2)}`
    + `:measured_thresh=${stats.input_thresh.toFixed(2)}`
    + `:offset=${stats.target_offset.toFixed(2)}`
    + `:linear=true:print_format=summary`
  );
}
