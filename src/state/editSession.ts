/**
 * Pure state machine for transactional (transient) edits (#179 section 2).
 *
 * An open edit session tracks an explicit owner token and the base Project snapshot.
 * If another edit commits while a session is open, the session is closed first so undo history
 * never goes out of order. Cancelling restores through `carryViewState` so background job mirrors
 * (proxy, probe, etc.) arrived during the drag are preserved.
 */
import type { Project } from '@shared/model';

export type EditSession =
  | { readonly kind: 'idle' }
  | { readonly kind: 'open'; readonly owner: symbol; readonly base: Project; readonly dirty: boolean };

export const IDLE_EDIT_SESSION: EditSession = { kind: 'idle' };

/** Default owner used by legacy callers that do not supply a per-control owner token. */
export const DEFAULT_EDIT_OWNER = Symbol('defaultEditOwner');

export type EditSessionEvent =
  | { readonly type: 'begin'; readonly owner: symbol; readonly base: Project }
  | { readonly type: 'touch'; readonly owner: symbol; readonly base: Project }
  | { readonly type: 'commit'; readonly owner?: symbol }
  | { readonly type: 'cancel'; readonly owner?: symbol }
  | { readonly type: 'externalCommit' }
  | { readonly type: 'reset' };

export type EditSessionAction =
  | { readonly kind: 'none' }
  | { readonly kind: 'pushHistory'; readonly base: Project }
  | { readonly kind: 'restoreBase'; readonly base: Project };

export interface EditSessionStep {
  readonly session: EditSession;
  readonly action: EditSessionAction;
}

export function nextEditSession(state: EditSession, event: EditSessionEvent): EditSessionStep {
  switch (event.type) {
    case 'reset':
      return { session: IDLE_EDIT_SESSION, action: { kind: 'none' } };

    case 'begin': {
      if (state.kind === 'open') {
        // Same owner re-entering is a no-op; a new owner supersedes after committing the previous session.
        if (state.owner === event.owner) return { session: state, action: { kind: 'none' } };
        return {
          session: { kind: 'open', owner: event.owner, base: event.base, dirty: false },
          action: state.dirty ? { kind: 'pushHistory', base: state.base } : { kind: 'none' },
        };
      }
      return {
        session: { kind: 'open', owner: event.owner, base: event.base, dirty: false },
        action: { kind: 'none' },
      };
    }

    case 'touch': {
      if (state.kind === 'idle') {
        return {
          session: { kind: 'open', owner: event.owner, base: event.base, dirty: true },
          action: { kind: 'none' },
        };
      }
      if (state.owner !== event.owner) {
        // Another control started scrubbing without closing the previous session: close previous cleanly.
        return {
          session: { kind: 'open', owner: event.owner, base: event.base, dirty: true },
          action: state.dirty ? { kind: 'pushHistory', base: state.base } : { kind: 'none' },
        };
      }
      return {
        session: state.dirty ? state : { ...state, dirty: true },
        action: { kind: 'none' },
      };
    }

    case 'commit': {
      if (state.kind !== 'open') return { session: state, action: { kind: 'none' } };
      if (event.owner !== undefined && state.owner !== event.owner) {
        return { session: state, action: { kind: 'none' } };
      }
      return {
        session: IDLE_EDIT_SESSION,
        action: { kind: 'pushHistory', base: state.base },
      };
    }

    case 'cancel': {
      if (state.kind !== 'open') return { session: state, action: { kind: 'none' } };
      if (event.owner !== undefined && state.owner !== event.owner) {
        return { session: state, action: { kind: 'none' } };
      }
      return {
        session: IDLE_EDIT_SESSION,
        action: { kind: 'restoreBase', base: state.base },
      };
    }

    case 'externalCommit': {
      if (state.kind !== 'open') return { session: state, action: { kind: 'none' } };
      return {
        session: IDLE_EDIT_SESSION,
        action: state.dirty ? { kind: 'pushHistory', base: state.base } : { kind: 'none' },
      };
    }
  }
}
