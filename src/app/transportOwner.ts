/**
 * Pure state machines for monitor transport ownership and sequence PlayMode (#179 section 12).
 *
 * - Only one monitor plays at a time: starting playback in one pauses any other running monitor.
 * - PlayMode lives on the player itself (`free | once | loop`), eliminating external one-shot
 *   frame watchers and normalizing negative JKL rates on Play In→Out.
 */

export type PlayMode =
  | { readonly kind: 'free' }
  | { readonly kind: 'once'; readonly inF: number; readonly outF: number }
  | { readonly kind: 'loop'; readonly inF: number; readonly outF: number };

export const FREE_PLAY_MODE: PlayMode = { kind: 'free' };

/** If the user seeks outside an active `once` range, drop back to `free` instead of snapping back. */
export function playModeAfterSeek(mode: PlayMode, frame: number): PlayMode {
  if (mode.kind !== 'once') return mode;
  if (frame < mode.inF || frame >= mode.outF) return FREE_PLAY_MODE;
  return mode;
}

export interface TransportOwnerState {
  readonly active: string | null;
  readonly running: string | null;
  readonly restore: string | null;
}

export const INITIAL_TRANSPORT_OWNER: TransportOwnerState = {
  active: null,
  running: null,
  restore: null,
};

export type TransportOwnerEvent =
  | { readonly type: 'register'; readonly id: string }
  | { readonly type: 'unregister'; readonly id: string; readonly fallbackId: string | null }
  | { readonly type: 'activate'; readonly id: string | null }
  | { readonly type: 'started'; readonly id: string }
  | { readonly type: 'stopped'; readonly id: string }
  | { readonly type: 'clearRestore'; readonly id: string };

export interface TransportOwnerStep {
  readonly state: TransportOwnerState;
  /** Transport id that must be paused so two monitors never play simultaneously. */
  readonly pauseId: string | null;
}

export function nextTransportOwner(
  state: TransportOwnerState,
  event: TransportOwnerEvent,
): TransportOwnerStep {
  switch (event.type) {
    case 'register': {
      if (state.active === null || state.restore === event.id) {
        return { state: { ...state, active: event.id, restore: null }, pauseId: null };
      }
      return { state, pauseId: null };
    }

    case 'unregister': {
      const running = state.running === event.id ? null : state.running;
      if (state.active === event.id) {
        return {
          state: { active: event.fallbackId, running, restore: event.id },
          pauseId: null,
        };
      }
      return { state: { ...state, running }, pauseId: null };
    }

    case 'activate': {
      return { state: { ...state, active: event.id, restore: null }, pauseId: null };
    }

    case 'started': {
      const pauseId = state.running && state.running !== event.id ? state.running : null;
      return {
        state: { active: event.id, running: event.id, restore: null },
        pauseId,
      };
    }

    case 'stopped': {
      if (state.running !== event.id) return { state, pauseId: null };
      return { state: { ...state, running: null }, pauseId: null };
    }

    case 'clearRestore': {
      if (state.restore !== event.id) return { state, pauseId: null };
      return { state: { ...state, restore: null }, pauseId: null };
    }
  }
}
