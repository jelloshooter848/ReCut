/**
 * Pure state machine for media proxy & channel proxy lifecycles (#179 section 6).
 *
 * Key invariants:
 *  - Cancelling a Regenerate restores the prior ready proxy instead of losing it.
 *  - Relinking media invalidates any proxy made for the old source path.
 *  - A jobDone whose sourcePath differs from the media's current path is ignored.
 *  - A failed start transitions cleanly out of `queued` (or restores `prior`) instead of orphaning `queued`.
 */
import type { ID, ProxyInfo } from './model';

export type ProxyEvent =
  | { readonly type: 'requested'; readonly jobId?: ID; readonly sourcePath?: string }
  | { readonly type: 'startFailed'; readonly error: string }
  | { readonly type: 'jobUpdate'; readonly status: 'queued' | 'running' | 'canceling'; readonly jobId?: ID; readonly progress?: number }
  | {
      readonly type: 'jobDone';
      readonly jobId?: ID;
      readonly path: string;
      readonly width?: number;
      readonly height?: number;
      readonly audioStreams?: number[];
      readonly sourcePath?: string;
      readonly currentSourcePath?: string;
    }
  | { readonly type: 'jobFailed'; readonly jobId?: ID; readonly error: string }
  | { readonly type: 'jobCanceled'; readonly jobId?: ID }
  | { readonly type: 'fileMissing' }
  | { readonly type: 'relinked' }
  | { readonly type: 'streamStale' }
  | { readonly type: 'unlinked' };

function stripPrior(p: ProxyInfo): ProxyInfo {
  const { prior: _prior, ...rest } = p;
  return rest;
}

function restoreOrNone(cur: ProxyInfo): ProxyInfo {
  if (cur.prior && cur.prior.status === 'ready' && cur.prior.path) {
    return { ...cur.prior };
  }
  return { status: 'none' };
}

export function nextProxy(cur: ProxyInfo, event: ProxyEvent): ProxyInfo {
  switch (event.type) {
    case 'requested': {
      const prior = cur.status === 'ready' && cur.path ? stripPrior(cur) : cur.prior;
      return {
        status: 'queued',
        progress: 0,
        ...(event.jobId ? { jobId: event.jobId } : {}),
        ...(event.sourcePath ? { sourcePath: event.sourcePath } : {}),
        ...(prior ? { prior } : {}),
      };
    }

    case 'startFailed': {
      if (cur.prior && cur.prior.status === 'ready' && cur.prior.path) {
        return { ...cur.prior };
      }
      return { status: 'failed', error: event.error };
    }

    case 'jobUpdate': {
      // Never flicker back to running after a local cancel if another job isn't active.
      if (event.status === 'canceling') {
        if (cur.status !== 'queued' && cur.status !== 'running') return cur;
        return cur;
      }
      if (event.status === 'queued') {
        if (cur.status === 'none' || cur.status === 'failed') {
          return { status: 'queued', progress: 0, ...(event.jobId ? { jobId: event.jobId } : {}) };
        }
        return cur;
      }
      // status === 'running'
      if (cur.status === 'ready' && (!event.jobId || cur.jobId !== event.jobId)) {
        // Regenerate running in background: preserve ready proxy as `prior` until done/canceled.
        return {
          status: 'running',
          progress: event.progress ?? 0,
          ...(event.jobId ? { jobId: event.jobId } : {}),
          prior: stripPrior(cur),
        };
      }
      if (cur.status === 'running' && cur.jobId === event.jobId) return cur;
      return {
        status: 'running',
        progress: event.progress ?? 0,
        ...(event.jobId ? { jobId: event.jobId } : cur.jobId ? { jobId: cur.jobId } : {}),
        ...(cur.sourcePath ? { sourcePath: cur.sourcePath } : {}),
        ...(cur.prior ? { prior: cur.prior } : {}),
      };
    }

    case 'jobDone': {
      // Ignore results built from a previous source file after a relink.
      if (event.sourcePath && event.currentSourcePath && event.sourcePath !== event.currentSourcePath) {
        return cur.status === 'queued' || cur.status === 'running' ? restoreOrNone(cur) : cur;
      }
      return {
        status: 'ready',
        path: event.path,
        progress: 1,
        ...(event.width !== undefined ? { width: event.width } : {}),
        ...(event.height !== undefined ? { height: event.height } : {}),
        ...(Array.isArray(event.audioStreams) ? { audioStreams: [...event.audioStreams] } : {}),
        ...(event.sourcePath ? { sourcePath: event.sourcePath } : {}),
      };
    }

    case 'jobFailed': {
      if (cur.prior && cur.prior.status === 'ready' && cur.prior.path) {
        return { ...cur.prior };
      }
      return { status: 'failed', error: event.error };
    }

    case 'jobCanceled': {
      if (cur.status === 'queued' || cur.status === 'running') {
        return restoreOrNone(cur);
      }
      return cur;
    }

    case 'fileMissing':
    case 'relinked':
    case 'streamStale':
    case 'unlinked':
      return { status: 'none' };
  }
}
