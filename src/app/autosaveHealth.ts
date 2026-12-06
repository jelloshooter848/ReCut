/**
 * Pure autosave health state machine: tracks failure streaks, exponential backoff,
 * single-warning-per-streak notifications, and recovery notices (#180).
 */

export const AUTOSAVE_BACKOFF_MS = [15_000, 30_000, 60_000, 120_000, 300_000] as const;

export interface AutosaveHealthState {
  readonly consecutiveFailures: number;
  readonly nextRetryAt: number;
  readonly lastError: string | null;
}

export const HEALTHY_AUTOSAVE: AutosaveHealthState = {
  consecutiveFailures: 0,
  nextRetryAt: 0,
  lastError: null,
};

export function backoffForFailureCount(failures: number): number {
  const idx = Math.max(0, Math.min(AUTOSAVE_BACKOFF_MS.length - 1, failures - 1));
  return AUTOSAVE_BACKOFF_MS[idx];
}

export function canRetryAutosave(state: AutosaveHealthState, now: number): boolean {
  return state.consecutiveFailures === 0 || now >= state.nextRetryAt;
}

export function onAutosaveFailure(
  state: AutosaveHealthState,
  error: string,
  now: number,
): { readonly state: AutosaveHealthState; readonly shouldWarn: boolean; readonly retryDelayMs: number } {
  const consecutiveFailures = state.consecutiveFailures + 1;
  const retryDelayMs = backoffForFailureCount(consecutiveFailures);
  return {
    state: {
      consecutiveFailures,
      nextRetryAt: now + retryDelayMs,
      lastError: error,
    },
    shouldWarn: state.consecutiveFailures === 0,
    retryDelayMs,
  };
}

export function onAutosaveSuccess(
  state: AutosaveHealthState,
): { readonly state: AutosaveHealthState; readonly recovered: boolean } {
  return {
    state: HEALTHY_AUTOSAVE,
    recovered: state.consecutiveFailures > 0,
  };
}
