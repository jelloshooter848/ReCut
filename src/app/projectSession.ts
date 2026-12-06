/**
 * Pure state machine for the project session lifecycle: startup recovery, save queue,
 * and exclusive project replacement (new / open / recover) (#179 section 1).
 *
 * No DOM, Electron, or timer dependencies: effects are returned as data so callers run them
 * and unit tests can exhaustively check every (state, event) transition.
 */
import type { ID } from '@shared/model';

export interface SaveJob {
  readonly id: number;
  readonly path: string;
  readonly projectId: ID;
  readonly loadedRevision: number;
}

export type ReplaceCause = 'new' | 'open' | 'recover';

export type ProjectSessionState =
  | { readonly kind: 'starting'; readonly pendingOpenPath: string | null }
  | { readonly kind: 'ready' }
  | { readonly kind: 'saving'; readonly job: SaveJob; readonly queued: readonly SaveJob[] }
  | { readonly kind: 'replacing'; readonly cause: ReplaceCause; readonly path?: string };

export type ProjectSessionEvent =
  | { readonly type: 'startupDone' }
  | { readonly type: 'requestSave'; readonly job: SaveJob }
  | { readonly type: 'saveFinished'; readonly jobId: number; readonly currentProjectId: ID; readonly currentLoadedRevision: number }
  | { readonly type: 'requestReplace'; readonly cause: ReplaceCause; readonly path?: string }
  | { readonly type: 'replaceFinished' }
  | { readonly type: 'osOpen'; readonly path: string };

export type ProjectSessionEffect =
  | { readonly kind: 'runSave'; readonly job: SaveJob }
  | { readonly kind: 'dropSave'; readonly job: SaveJob; readonly reason: 'projectChanged' | 'busyReplacing' }
  | { readonly kind: 'runReplace'; readonly cause: ReplaceCause; readonly path?: string }
  | { readonly kind: 'rejectReplace'; readonly cause: ReplaceCause; readonly reason: 'busy' }
  | { readonly kind: 'openPath'; readonly path: string };

export interface ProjectSessionStep {
  readonly state: ProjectSessionState;
  readonly effects: readonly ProjectSessionEffect[];
}

export const INITIAL_PROJECT_SESSION: ProjectSessionState = {
  kind: 'starting',
  pendingOpenPath: null,
};

/** True when a save job still matches the currently loaded project session. */
export function saveJobMatchesProject(job: SaveJob, projectId: ID, loadedRevision: number): boolean {
  return job.projectId === projectId && job.loadedRevision === loadedRevision;
}

export function nextProjectSession(state: ProjectSessionState, event: ProjectSessionEvent): ProjectSessionStep {
  switch (event.type) {
    case 'startupDone': {
      if (state.kind !== 'starting') return { state, effects: [] };
      const pending = state.pendingOpenPath;
      return {
        state: { kind: 'ready' },
        effects: pending ? [{ kind: 'openPath', path: pending }] : [],
      };
    }

    case 'osOpen': {
      if (state.kind === 'starting') {
        return { state: { kind: 'starting', pendingOpenPath: event.path }, effects: [] };
      }
      if (state.kind === 'replacing') {
        return { state, effects: [{ kind: 'rejectReplace', cause: 'open', reason: 'busy' }] };
      }
      return { state, effects: [{ kind: 'openPath', path: event.path }] };
    }

    case 'requestSave': {
      if (state.kind === 'replacing') {
        return { state, effects: [{ kind: 'dropSave', job: event.job, reason: 'busyReplacing' }] };
      }
      if (state.kind === 'saving') {
        return {
          state: { kind: 'saving', job: state.job, queued: [...state.queued, event.job] },
          effects: [],
        };
      }
      // Both 'ready' and 'starting' allow an explicit save if triggered directly.
      return {
        state: { kind: 'saving', job: event.job, queued: [] },
        effects: [{ kind: 'runSave', job: event.job }],
      };
    }

    case 'saveFinished': {
      if (state.kind !== 'saving' || state.job.id !== event.jobId) return { state, effects: [] };
      const effects: ProjectSessionEffect[] = [];
      let idx = 0;
      while (idx < state.queued.length) {
        const nextJob = state.queued[idx++];
        if (saveJobMatchesProject(nextJob, event.currentProjectId, event.currentLoadedRevision)) {
          return {
            state: { kind: 'saving', job: nextJob, queued: state.queued.slice(idx) },
            effects: [...effects, { kind: 'runSave', job: nextJob }],
          };
        }
        effects.push({ kind: 'dropSave', job: nextJob, reason: 'projectChanged' });
      }
      return { state: { kind: 'ready' }, effects };
    }

    case 'requestReplace': {
      if (state.kind === 'replacing') {
        return { state, effects: [{ kind: 'rejectReplace', cause: event.cause, reason: 'busy' }] };
      }
      const effects: ProjectSessionEffect[] = [];
      if (state.kind === 'saving') {
        // Any queued saves belong to the project being replaced and must not overwrite it with the new one.
        for (const q of state.queued) effects.push({ kind: 'dropSave', job: q, reason: 'projectChanged' });
      }
      return {
        state: { kind: 'replacing', cause: event.cause, path: event.path },
        effects: [...effects, { kind: 'runReplace', cause: event.cause, path: event.path }],
      };
    }

    case 'replaceFinished': {
      if (state.kind !== 'replacing') return { state, effects: [] };
      return { state: { kind: 'ready' }, effects: [] };
    }
  }
}
