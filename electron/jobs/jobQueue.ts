/**
 * Background job queue for the main process.
 *
 * - Five lanes: 'export' and 'collect' jobs (the heavy writers) run one at a time; 'sceneDetect' and 'ocr' (long,
 *   CPU-heavy full-file work) run one at a time in their own 'background' lane; 'transcribe' (speech-to-text, which
 *   uses every core but one for up to hours) runs one at a time in the 'transcribe' lane, so it never holds up scene
 *   detection or OCR; 'download' (OCR language and Whisper model installs, network-bound) runs two at a time in the
 *   'network' lane; every other kind (proxies, waveforms, subtitle extraction...) shares the 'media' lane with
 *   concurrency 2, so a long scene detection, OCR or transcription run never starves a proxy (P-07).
 * - Jobs expose a run context with progress reporting, cancellation callbacks and an AbortSignal.
 * - Subscribers receive JobInfo[] snapshots, throttled to at most 10 updates/sec.
 *
 * Pure Node (no Electron) so it can be unit-tested.
 */
import type { ID, JobInfo, JobKind, JobStatus } from '@shared/model';
import { uid } from '@shared/ids';

export interface JobRunContext {
  readonly jobId: ID;
  readonly signal: AbortSignal;
  setProgress(progress: number, message?: string): void;
  /** Register a callback invoked when the job is canceled while running. */
  onCancel(fn: () => void): void;
  /** Mark the job past its point of no return (e.g. output committed on disk): later cancels are ignored (#179 section 16). */
  commit?(): void;
  /** True once cancel() has been requested (false after commit()). */
  readonly canceled: boolean;
}

export interface JobSpec<T = unknown> {
  kind: JobKind;
  title: string;
  mediaId?: ID;
  meta?: Record<string, string>;
  run: (ctx: JobRunContext) => Promise<T>;
}

interface InternalJob {
  info: JobInfo;
  spec: JobSpec;
  controller: AbortController;
  cancelFns: (() => void)[];
  lane: Lane;
  waiters: { resolve: (j: JobInfo) => void }[];
  committed: boolean;
  /** True once a terminal snapshot has delivered `info.result` to subscribers (#187). */
  resultDelivered: boolean;
  promise?: Promise<void>;
}

export type JobsListener = (jobs: JobInfo[]) => void;

export type Lane = 'export' | 'media' | 'background' | 'network' | 'transcribe';

/** Lane a job kind runs in. */
export function laneFor(kind: JobKind): Lane {
  if (kind === 'export' || kind === 'collect') return 'export'; // the heavy writers: one at a time
  if (kind === 'sceneDetect' || kind === 'ocr') return 'background';
  if (kind === 'download') return 'network';
  if (kind === 'transcribe') return 'transcribe';
  return 'media';
}

export class JobCanceledError extends Error {
  constructor(message = 'job canceled') { super(message); this.name = 'JobCanceledError'; }
}

export interface JobQueueOptions {
  mediaConcurrency?: number;
  exportConcurrency?: number;
  /** Concurrency of the background lane (scene detection, OCR), default 1. */
  backgroundConcurrency?: number;
  /** Concurrency of the network lane (OCR language and Whisper model downloads), default 2. */
  networkConcurrency?: number;
  /** Concurrency of the transcribe lane (speech-to-text), default 1. */
  transcribeConcurrency?: number;
  /** Minimum ms between snapshot emissions (default 100 → ≤10/sec). */
  throttleMs?: number;
  /** Maximum finished jobs retained in memory (default 100; oldest evicted on finish, #187). */
  maxFinishedJobs?: number;
}

export class JobQueue {
  private jobs = new Map<ID, InternalJob>();
  private order: ID[] = [];
  private listeners = new Set<JobsListener>();
  private running: Record<Lane, number> = { media: 0, export: 0, background: 0, network: 0, transcribe: 0 };
  private readonly limits: Record<Lane, number>;
  private readonly throttleMs: number;
  private readonly maxFinishedJobs: number;
  private emitTimer: NodeJS.Timeout | null = null;
  private lastEmit = 0;
  private dirty = false;
  private idleWaiters: (() => void)[] = [];

  constructor(opts: JobQueueOptions = {}) {
    this.limits = {
      media: opts.mediaConcurrency ?? 2, export: opts.exportConcurrency ?? 1, background: opts.backgroundConcurrency ?? 1,
      network: opts.networkConcurrency ?? 2, transcribe: opts.transcribeConcurrency ?? 1,
    };
    this.throttleMs = opts.throttleMs ?? 100;
    this.maxFinishedJobs = Math.max(1, opts.maxFinishedJobs ?? 100);
  }

  /** Enqueue a job. Returns its initial JobInfo snapshot (status 'queued'). */
  add<T>(spec: JobSpec<T>): JobInfo {
    const id = uid('job_');
    const info: JobInfo = {
      id,
      kind: spec.kind,
      title: spec.title,
      status: 'queued',
      progress: 0,
      mediaId: spec.mediaId,
      ...(spec.mediaId ? { mediaIds: [spec.mediaId] } : {}),
      ...(spec.meta ? { meta: { ...spec.meta } } : {}),
    };
    const job: InternalJob = {
      info,
      spec: spec as JobSpec,
      controller: new AbortController(),
      cancelFns: [],
      lane: laneFor(spec.kind),
      waiters: [],
      committed: false,
      resultDelivered: false,
    };
    this.jobs.set(id, job);
    this.order.push(id);
    this.scheduleEmit();
    this.pump();
    return { ...info };
  }

  get(id: ID): JobInfo | undefined {
    const j = this.jobs.get(id);
    return j ? { ...j.info } : undefined;
  }

  list(): JobInfo[] {
    return this.order.map((id) => ({ ...this.jobs.get(id)!.info }));
  }

  /**
   * Slim snapshot for IPC broadcasts (#187): each finished job's `result` is included only on the
   * first snapshot after completion; subsequent snapshots omit `result` and set `resultOmitted: true`.
   * Call `getResult(id)` to fetch a finished job's result later on demand.
   */
  broadcastSnapshot(): JobInfo[] {
    return this.order.map((id) => {
      const j = this.jobs.get(id)!;
      if (isTerminal(j.info.status) && j.info.result !== undefined) {
        if (j.resultDelivered) {
          const { result: _omitted, ...rest } = j.info;
          void _omitted;
          return { ...rest, resultOmitted: true };
        }
        j.resultDelivered = true;
      }
      return { ...j.info };
    });
  }

  /**
   * Non-mutating slim list for `jobs:list` (#187): omits `result` for jobs already delivered in an
   * earlier broadcast without flipping `resultDelivered` on undelivered jobs.
   */
  listSlim(): JobInfo[] {
    return this.order.map((id) => {
      const j = this.jobs.get(id)!;
      if (isTerminal(j.info.status) && j.info.result !== undefined && j.resultDelivered) {
        const { result: _omitted, ...rest } = j.info;
        void _omitted;
        return { ...rest, resultOmitted: true };
      }
      return { ...j.info };
    });
  }

  /** Fetch a retained finished job's full result on demand (#187). */
  getResult(id: ID): unknown {
    return this.jobs.get(id)?.info.result;
  }

  /** Resolves when the job reaches a terminal status (done / failed / canceled). */
  waitFor(id: ID): Promise<JobInfo> {
    const j = this.jobs.get(id);
    if (!j) return Promise.reject(new Error(`unknown job ${id}`));
    if (isTerminal(j.info.status)) return Promise.resolve({ ...j.info });
    return new Promise((resolve) => j.waiters.push({ resolve }));
  }

  /** Attach another mediaId to an in-flight de-duplicated job so every copy receives its updates (#179 section 6). */
  attachMedia(jobId: ID, mediaId: ID): JobInfo | undefined {
    const j = this.jobs.get(jobId);
    if (!j) return undefined;
    const list = j.info.mediaIds ?? (j.info.mediaId ? [j.info.mediaId] : []);
    if (!list.includes(mediaId)) {
      j.info.mediaIds = [...list, mediaId];
      this.scheduleEmit();
    }
    return { ...j.info };
  }

  /** Resolves once no jobs are running or queued (used during graceful shutdown, #179 section 4). */
  whenIdle(): Promise<void> {
    if (this.activeCount === 0 && !this.hasQueued()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private hasQueued(): boolean {
    for (const id of this.order) {
      const st = this.jobs.get(id)?.info.status;
      if (st === 'queued') return true;
    }
    return false;
  }

  private notifyIdleIfDone(): void {
    if (this.activeCount === 0 && !this.hasQueued() && this.idleWaiters.length) {
      const ws = this.idleWaiters.splice(0);
      for (const w of ws) w();
    }
  }

  /** Cancel a queued or running job. No-op for finished/unknown/committed jobs. */
  cancel(id: ID): void {
    const j = this.jobs.get(id);
    if (!j || isTerminal(j.info.status) || j.committed) return;
    if (j.info.status === 'queued') {
      this.finish(j, 'canceled');
      this.notifyIdleIfDone();
      return;
    }
    if (j.info.status === 'canceling') return;
    // running -> canceling: status is explicitly 'canceling' so inFlightJob will not hand a dying job to a restart (#179 section 11).
    j.info.status = 'canceling';
    j.controller.abort();
    const fns = j.cancelFns.splice(0);
    for (const fn of fns) {
      try { fn(); } catch { /* ignore */ }
    }
    j.info.message = 'Canceling…';
    this.scheduleEmit();
  }

  /** Cancel every non-finished job. */
  cancelAll(): void {
    for (const id of [...this.order]) this.cancel(id);
  }

  /** Remove finished (done / failed / canceled) jobs from the list. */
  clear(): void {
    const keep: ID[] = [];
    for (const id of this.order) {
      const j = this.jobs.get(id)!;
      if (isTerminal(j.info.status)) this.jobs.delete(id);
      else keep.push(id);
    }
    this.order = keep;
    this.scheduleEmit();
  }

  /** Subscribe to throttled JobInfo[] snapshots. Returns an unsubscribe function. */
  subscribe(cb: JobsListener): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  /** Number of jobs currently running (all lanes). */
  get activeCount(): number { return Object.values(this.running).reduce((a, b) => a + b, 0); }

  // ------------------------------------------------------------------

  private pump(): void {
    for (const id of this.order) {
      const j = this.jobs.get(id)!;
      if (j.info.status !== 'queued') continue;
      if (this.running[j.lane] >= this.limits[j.lane]) continue;
      this.start(j);
    }
  }

  private start(j: InternalJob): void {
    this.running[j.lane]++;
    j.info.status = 'running';
    j.info.startedAt = Date.now();
    j.info.message = undefined;
    this.scheduleEmit();

    const ctx: JobRunContext = {
      jobId: j.info.id,
      signal: j.controller.signal,
      get canceled() { return !j.committed && j.controller.signal.aborted; },
      commit: () => {
        j.committed = true;
        if (j.info.status === 'canceling') j.info.status = 'running';
      },
      setProgress: (p, message) => {
        if (j.info.status !== 'running') return;
        j.info.progress = clamp01(p);
        if (message !== undefined) j.info.message = message;
        this.scheduleEmit();
      },
      onCancel: (fn) => {
        if (j.committed) return;
        if (j.controller.signal.aborted) { try { fn(); } catch { /* ignore */ } return; }
        j.cancelFns.push(fn);
      },
    };

    j.promise = Promise.resolve()
      .then(() => j.spec.run(ctx))
      .then(
        (result) => {
          if (!j.committed && j.controller.signal.aborted) this.finish(j, 'canceled');
          else { j.info.result = result; j.info.progress = 1; this.finish(j, 'done'); }
        },
        (err: unknown) => {
          if (!j.committed && j.controller.signal.aborted) this.finish(j, 'canceled');
          else this.finish(j, 'failed', errorMessage(err));
        },
      )
      .finally(() => {
        this.running[j.lane]--;
        this.pump();
        this.notifyIdleIfDone();
      });
  }

  private finish(j: InternalJob, status: Exclude<JobStatus, 'queued' | 'running' | 'canceling'>, error?: string): void {
    if (isTerminal(j.info.status)) return;
    j.info.status = status;
    j.info.finishedAt = Date.now();
    j.info.message = undefined;
    if (error) j.info.error = error;
    if (status === 'canceled' && !j.info.error) j.info.message = undefined;
    j.cancelFns.length = 0;
    const waiters = j.waiters.splice(0);
    const snap = { ...j.info };
    this.pruneFinished();
    for (const w of waiters) w.resolve(snap);
    this.scheduleEmit();
  }

  private pruneFinished(): void {
    const finishedIds: ID[] = [];
    for (const id of this.order) {
      const j = this.jobs.get(id);
      if (j && isTerminal(j.info.status)) finishedIds.push(id);
    }
    const excess = finishedIds.length - this.maxFinishedJobs;
    if (excess <= 0) return;
    const drop = new Set(finishedIds.slice(0, excess));
    for (const id of drop) this.jobs.delete(id);
    this.order = this.order.filter((id) => !drop.has(id));
  }

  private scheduleEmit(): void {
    if (this.listeners.size === 0) return;
    this.dirty = true;
    if (this.emitTimer) return;
    const since = Date.now() - this.lastEmit;
    const delay = since >= this.throttleMs ? 0 : this.throttleMs - since;
    this.emitTimer = setTimeout(() => this.emitNow(), delay);
    this.emitTimer.unref?.();
  }

  private emitNow(): void {
    this.emitTimer = null;
    if (!this.dirty) return;
    this.dirty = false;
    this.lastEmit = Date.now();
    const snapshot = this.broadcastSnapshot();
    for (const cb of this.listeners) {
      try { cb(snapshot); } catch { /* listener errors must not break the queue */ }
    }
  }

  /** Flush any pending snapshot immediately (useful in tests / before quit). */
  flush(): void {
    if (this.emitTimer) { clearTimeout(this.emitTimer); this.emitTimer = null; }
    this.emitNow();
  }
}

function isTerminal(s: JobStatus): boolean {
  return s === 'done' || s === 'failed' || s === 'canceled';
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try { return JSON.stringify(err); } catch { return String(err); }
}
