/**
 * Pure state machine for the main BrowserWindow & renderer lifecycle (#179 section 15, #181).
 *
 * Prevents duplicate windows on macOS `activate`, queues OS open-project requests until the
 * renderer is `ready`, and performs bounded auto-reload on `render-process-gone` outside quit.
 */

export type WindowPhase = 'none' | 'creating' | 'loading' | 'ready' | 'crashed' | 'closing';

export interface WindowLifecycleState {
  readonly phase: WindowPhase;
  readonly pendingOpenPath: string | null;
  readonly crashReloads: number;
  readonly maxCrashReloads: number;
}

export type WindowLifecycleEvent =
  | { readonly type: 'ensureWindow' }
  | { readonly type: 'windowCreated' }
  | { readonly type: 'didFinishLoad' }
  | { readonly type: 'openProjectPath'; readonly path: string }
  | { readonly type: 'rendererGone'; readonly quitting: boolean }
  | { readonly type: 'closing' }
  | { readonly type: 'closed' };

export type WindowLifecycleEffect =
  | { readonly kind: 'createWindow' }
  | { readonly kind: 'focusWindow' }
  | { readonly kind: 'sendOpenPath'; readonly path: string }
  | { readonly kind: 'reloadWindow' }
  | { readonly kind: 'showCrashDialog' };

export interface WindowLifecycleStep {
  readonly state: WindowLifecycleState;
  readonly effects: readonly WindowLifecycleEffect[];
}

export function createWindowLifecycleState(
  initialPendingPath: string | null = null,
  maxCrashReloads = 2,
): WindowLifecycleState {
  return {
    phase: 'none',
    pendingOpenPath: initialPendingPath,
    crashReloads: 0,
    maxCrashReloads,
  };
}

export function nextWindowLifecycle(
  state: WindowLifecycleState,
  event: WindowLifecycleEvent,
): WindowLifecycleStep {
  switch (event.type) {
    case 'ensureWindow': {
      if (state.phase === 'none') {
        return { state: { ...state, phase: 'creating' }, effects: [{ kind: 'createWindow' }] };
      }
      if (state.phase === 'ready' || state.phase === 'loading') {
        return { state, effects: [{ kind: 'focusWindow' }] };
      }
      // Already creating, closing, or crashed: never spawn a second window.
      return { state, effects: [] };
    }

    case 'windowCreated': {
      if (state.phase !== 'creating' && state.phase !== 'none') return { state, effects: [] };
      return { state: { ...state, phase: 'loading' }, effects: [] };
    }

    case 'didFinishLoad': {
      if (state.phase === 'closing' || state.phase === 'none') return { state, effects: [] };
      const pending = state.pendingOpenPath;
      return {
        state: { ...state, phase: 'ready', pendingOpenPath: null },
        effects: pending ? [{ kind: 'sendOpenPath', path: pending }] : [],
      };
    }

    case 'openProjectPath': {
      if (state.phase === 'ready') {
        return {
          state,
          effects: [{ kind: 'focusWindow' }, { kind: 'sendOpenPath', path: event.path }],
        };
      }
      if (state.phase === 'none') {
        return {
          state: { ...state, phase: 'creating', pendingOpenPath: event.path },
          effects: [{ kind: 'createWindow' }],
        };
      }
      // Queue until didFinishLoad (including during creating, loading, or crash reload).
      return { state: { ...state, pendingOpenPath: event.path }, effects: [] };
    }

    case 'rendererGone': {
      if (event.quitting || state.phase === 'closing' || state.phase === 'none') {
        return { state: { ...state, phase: 'crashed' }, effects: [] };
      }
      if (state.crashReloads < state.maxCrashReloads) {
        return {
          state: { ...state, phase: 'loading', crashReloads: state.crashReloads + 1 },
          effects: [{ kind: 'reloadWindow' }],
        };
      }
      return {
        state: { ...state, phase: 'crashed' },
        effects: [{ kind: 'showCrashDialog' }],
      };
    }

    case 'closing': {
      if (state.phase === 'none') return { state, effects: [] };
      return { state: { ...state, phase: 'closing' }, effects: [] };
    }

    case 'closed': {
      return {
        state: { ...state, phase: 'none', crashReloads: 0 },
        effects: [],
      };
    }
  }
}
