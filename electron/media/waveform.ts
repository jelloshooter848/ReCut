/**
 * Waveform peaks: decode one audio stream (the first, or `streamIndex`) to mono u8 PCM at a low sample rate and keep
 * the peak absolute amplitude per bucket (50 buckets/sec). Cached as `waves/<key>.pk` (+ `<key>.json`) for the first
 * stream and `waves/<key>_s<index>.pk` for another one.
 *
 * The decode is streamed; memory stays O(peaks) even for multi-hour movies.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { WaveformData } from '@shared/ipc';
import { adoptLegacyEntry, cacheSubdir, fileExists, removeQuietly } from './cache';
import { ffmpegFileArg, runFfmpeg, runFfprobeJson } from './ffmpeg';
import type { FfprobeOutput } from './probe';
import { peakOfU8 } from './peaks';

export const WAVEFORM_RATE = 50;        // buckets per second
export const WAVEFORM_SAMPLE_RATE = 4000; // Hz of the decoded PCM
const SAMPLES_PER_BUCKET = WAVEFORM_SAMPLE_RATE / WAVEFORM_RATE; // 80

/** v2: peaks start at the container start (late audio padded with silence). v1 caches are recomputed. */
const WAVE_VERSION = 2;
interface WaveHeader { rate: number; duration: number; version: number }

const inFlight = new Map<string, Promise<WaveformData>>();

/**
 * Bounded, cancellable concurrency limit for FFmpeg waveform decodes (#188).
 * Matches the media lane concurrency (2) so opening a bin of long files never spawns unbounded FFmpeg processes.
 */
export const WAVEFORM_CONCURRENCY = 2;
interface WaveQueueItem {
  run: (signal: AbortSignal) => Promise<void>;
  cancel: () => void;
  externalSignal?: AbortSignal;
}
let waveRunning = 0;
const wavePending: WaveQueueItem[] = [];
const waveActiveControllers = new Set<AbortController>();

function scheduleWaveform<T>(fn: (signal: AbortSignal) => Promise<T>, externalSignal?: AbortSignal): Promise<T> {
  if (externalSignal?.aborted) return Promise.reject(new Error('waveform canceled'));
  return new Promise<T>((resolve, reject) => {
    const item: WaveQueueItem = {
      run: async (signal) => {
        try {
          resolve(await fn(signal));
        } catch (e) {
          reject(e);
        }
      },
      cancel: () => reject(new Error('waveform canceled')),
      externalSignal,
    };
    const onExternalAbort = () => {
      const idx = wavePending.indexOf(item);
      if (idx >= 0) {
        wavePending.splice(idx, 1);
        item.cancel();
      }
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    wavePending.push(item);
    pumpWaveforms();
  });
}

function pumpWaveforms(): void {
  while (waveRunning < WAVEFORM_CONCURRENCY && wavePending.length > 0) {
    const next = wavePending.shift()!;
    if (next.externalSignal?.aborted) {
      next.cancel();
      continue;
    }
    waveRunning++;
    const ac = new AbortController();
    waveActiveControllers.add(ac);
    const forwardAbort = () => ac.abort();
    next.externalSignal?.addEventListener('abort', forwardAbort, { once: true });
    void next.run(ac.signal).finally(() => {
      next.externalSignal?.removeEventListener('abort', forwardAbort);
      waveActiveControllers.delete(ac);
      waveRunning--;
      pumpWaveforms();
    });
  }
}

/** Cancel all queued and running waveform decodes (called on shutdown, #188). */
export function cancelAllWaveforms(): void {
  const queued = wavePending.splice(0);
  for (const item of queued) item.cancel();
  for (const ac of waveActiveControllers) ac.abort();
}

/** Current active/queued waveform decode counts (for unit tests and diagnostics). */
export function waveformQueueStats(): { running: number; pending: number } {
  return { running: waveRunning, pending: wavePending.length };
}

export function waveformCachePaths(key: string): { pk: string; json: string } {
  const dir = cacheSubdir('waves');
  return { pk: path.join(dir, `${key}.pk`), json: path.join(dir, `${key}.json`) };
}

async function readCached(key: string): Promise<WaveformData | null> {
  const { pk, json } = waveformCachePaths(key);
  if (!(await fileExists(json)) || !(await fileExists(pk))) return null;
  try {
    const header = JSON.parse(await fsp.readFile(json, 'utf8')) as WaveHeader;
    if (header.version !== WAVE_VERSION) return null;
    const buf = await fsp.readFile(pk);
    return { rate: header.rate, duration: header.duration, peaks: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
  } catch {
    return null;
  }
}

async function writeCached(key: string, data: WaveformData): Promise<void> {
  const { pk, json } = waveformCachePaths(key);
  const pkPart = `${pk}.part`, jsonPart = `${json}.part`;
  try {
    await fsp.writeFile(pkPart, data.peaks);
    const header: WaveHeader = { rate: data.rate, duration: data.duration, version: WAVE_VERSION };
    await fsp.writeFile(jsonPart, JSON.stringify(header));
    await fsp.rename(pkPart, pk);
    await fsp.rename(jsonPart, json);
  } catch {
    await removeQuietly(pkPart);
    await removeQuietly(jsonPart);
  }
}

/** Growable Uint8Array used while the final length is unknown. */
class PeakBuffer {
  private buf: Uint8Array;
  length = 0;
  constructor(initial: number) { this.buf = new Uint8Array(Math.max(1024, initial)); }
  push(v: number): void {
    if (this.length >= this.buf.length) {
      const n = new Uint8Array(this.buf.length * 2);
      n.set(this.buf);
      this.buf = n;
    }
    this.buf[this.length++] = v;
  }
  result(): Uint8Array { return this.buf.slice(0, this.length); }
}

export interface WaveformOptions {
  /** Absolute ffprobe stream index of the audio stream to analyse (default: first audio stream). */
  streamIndex?: number;
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
  /**
   * The file's legacy (pre-0.10, path + size + mtime) cache key: peaks cached under it by an older version are read
   * when none exist under `key`, and adopted under `key` (cache.ts adoptLegacyEntry).
   */
  legacyKey?: string;
}

/** Peaks cached under the legacy id, linked under the content id. Null when there are none. */
async function readLegacy(cacheId: string, legacyId: string): Promise<WaveformData | null> {
  const data = await readCached(legacyId);
  if (!data) return null;
  const from = waveformCachePaths(legacyId), to = waveformCachePaths(cacheId);
  // .pk first: readCached needs both, so a half-adopted pair is never read as complete before the .json is linked.
  if ((await adoptLegacyEntry(from.pk, to.pk)) === to.pk) await adoptLegacyEntry(from.json, to.json);
  return data;
}

/**
 * Compute (or load from cache) the waveform of `filePath`. `key` is the file's cache key (cache.ts cacheKeyForPath);
 * `opts.legacyKey` its pre-0.10 key, read as a fallback.
 * Files without audio yield `{ rate, duration, peaks: Uint8Array(0) }`.
 */
export function getWaveform(filePath: string, key: string, opts: WaveformOptions = {}): Promise<WaveformData> {
  const cacheId = opts.streamIndex !== undefined ? `${key}_s${opts.streamIndex}` : key;
  const existing = inFlight.get(cacheId);
  if (existing) return existing;
  const task = (async () => {
    const cached = await readCached(cacheId);
    if (cached) return cached;
    if (opts.legacyKey && opts.legacyKey !== key) {
      const old = await readLegacy(cacheId, opts.streamIndex !== undefined ? `${opts.legacyKey}_s${opts.streamIndex}` : opts.legacyKey);
      if (old) return old;
    }
    const data = await scheduleWaveform((sig) => computeWaveform(filePath, { ...opts, signal: sig }), opts.signal);
    await writeCached(cacheId, data);
    return data;
  })().finally(() => { inFlight.delete(cacheId); });
  inFlight.set(cacheId, task);
  return task;
}

/** Decode and bucket without touching the cache. */
export async function computeWaveform(filePath: string, opts: WaveformOptions = {}): Promise<WaveformData> {
  // Find the audio stream + duration.
  const raw = await runFfprobeJson<FfprobeOutput>(['-show_format', '-show_streams', '-select_streams', 'a', ffmpegFileArg(filePath)], { timeoutMs: 60_000 });
  const audioStreams = (raw.streams ?? []).filter((s) => s.codec_type === 'audio');
  let duration = parseFloat(raw.format?.duration ?? '') || 0;
  if (!(duration > 0)) for (const s of audioStreams) duration = Math.max(duration, parseFloat(s.duration ?? '') || 0);

  if (audioStreams.length === 0) {
    return { rate: WAVEFORM_RATE, duration, peaks: new Uint8Array(0) };
  }
  let mapSpec = '0:a:0';
  let stream = audioStreams[0];
  if (opts.streamIndex !== undefined) {
    const s = audioStreams.find((a) => a.index === opts.streamIndex);
    if (!s) throw new Error(`stream ${opts.streamIndex} is not an audio stream of ${path.basename(filePath)}`);
    mapSpec = `0:${s.index}`;
    stream = s;
  }
  // ffmpeg decodes the stream from its own first sample; <video> (and the export) place it at
  // (stream start - container start). Pad that lead with silence so peaks are in media time (M-08).
  const lead = Math.max(0, (parseFloat(stream.start_time ?? '') || 0) - (parseFloat(raw.format?.start_time ?? '') || 0));

  const expected = duration > 0 ? Math.ceil(duration * WAVEFORM_RATE) + 1 : 0;
  const peaks = new PeakBuffer(expected);
  // carry-over bucket state across chunk boundaries
  let bucketMax = 0;
  let bucketCount = 0;
  const leadSamples = lead > 1e-6 && Number.isFinite(lead) ? Math.round(lead * WAVEFORM_SAMPLE_RATE) : 0;
  for (let i = 0; i < Math.floor(leadSamples / SAMPLES_PER_BUCKET); i++) peaks.push(0);
  bucketCount = leadSamples % SAMPLES_PER_BUCKET;

  const run = runFfmpeg(
    [
      '-i', ffmpegFileArg(filePath),
      '-map', mapSpec,
      '-vn', '-sn', '-dn',
      '-ac', '1',
      '-ar', String(WAVEFORM_SAMPLE_RATE),
      '-f', 'u8',
      '-',
    ],
    {
      stdout: 'data',
      duration: duration > 0 ? duration : undefined,
      onProgress: opts.onProgress ? (p) => opts.onProgress!(p) : undefined,
      signal: opts.signal,
      onStdout: (chunk) => {
        let i = 0;
        const n = chunk.length;
        while (i < n) {
          const take = Math.min(SAMPLES_PER_BUCKET - bucketCount, n - i);
          const m = peakOfU8(chunk, i, i + take);
          if (m > bucketMax) bucketMax = m;
          bucketCount += take;
          i += take;
          if (bucketCount === SAMPLES_PER_BUCKET) {
            peaks.push(bucketMax);
            bucketMax = 0;
            bucketCount = 0;
          }
        }
      },
    },
  );
  await run.promise;
  if (bucketCount > 0) peaks.push(bucketMax);

  const result = peaks.result();
  const decodedDuration = result.length / WAVEFORM_RATE;
  return {
    rate: WAVEFORM_RATE,
    duration: duration > 0 ? duration : decodedDuration,
    peaks: result,
  };
}
