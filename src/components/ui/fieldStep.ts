/**
 * Pure state machine shared by inline editable fields: TextField, CueText, NumberField,
 * TimecodeField (#179 section 9).
 *
 * Key invariants:
 *  - Escape transitions to closing/cancel BEFORE blur so blur never commits cancelled text.
 *  - Enter with an invalid value keeps editing with `error` and marks `preventDefault: true`
 *    so a surrounding Dialog does not submit and close.
 *  - Blur from an invalid editing state cancels cleanly back to display instead of stranding
 *    an unfocused editing input.
 */

export type FieldState =
  | { readonly kind: 'display' }
  | { readonly kind: 'pressed'; readonly startX: number }
  | { readonly kind: 'scrubbing' }
  | { readonly kind: 'editing'; readonly text: string; readonly error?: string; readonly dirty: boolean }
  | { readonly kind: 'closing'; readonly outcome: 'commit' | 'cancel' };

export type FieldEvent =
  | { readonly type: 'pointerDown'; readonly x: number }
  | { readonly type: 'pointerMove'; readonly x: number; readonly buttons: number; readonly threshold?: number }
  | { readonly type: 'pointerUp'; readonly initialText: string }
  | { readonly type: 'pointerCancel' }
  | { readonly type: 'startEdit'; readonly initialText: string }
  | { readonly type: 'input'; readonly text: string }
  | { readonly type: 'enter'; readonly valid: boolean; readonly error?: string }
  | { readonly type: 'escape' }
  | { readonly type: 'blur'; readonly valid: boolean };

export type FieldEffect =
  | { readonly kind: 'commit'; readonly text: string }
  | { readonly kind: 'commitScrub' }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'preventDefault' };

export interface FieldStepResult {
  readonly state: FieldState;
  readonly effects: readonly FieldEffect[];
}

export const DISPLAY_FIELD: FieldState = { kind: 'display' };

export function fieldStep(state: FieldState, event: FieldEvent): FieldStepResult {
  switch (event.type) {
    case 'pointerDown': {
      if (state.kind !== 'display') return { state, effects: [] };
      return { state: { kind: 'pressed', startX: event.x }, effects: [] };
    }

    case 'pointerMove': {
      if (state.kind === 'pressed') {
        if (event.buttons === 0) return { state: DISPLAY_FIELD, effects: [{ kind: 'cancel' }] };
        const threshold = event.threshold ?? 3;
        if (Math.abs(event.x - state.startX) >= threshold) {
          return { state: { kind: 'scrubbing' }, effects: [] };
        }
        return { state, effects: [] };
      }
      if (state.kind === 'scrubbing') {
        if (event.buttons === 0) return { state: DISPLAY_FIELD, effects: [{ kind: 'cancel' }] };
        return { state, effects: [] };
      }
      return { state, effects: [] };
    }

    case 'pointerUp': {
      if (state.kind === 'pressed') {
        return { state: { kind: 'editing', text: event.initialText, dirty: false }, effects: [] };
      }
      if (state.kind === 'scrubbing') {
        return { state: DISPLAY_FIELD, effects: [{ kind: 'commitScrub' }] };
      }
      return { state, effects: [] };
    }

    case 'pointerCancel': {
      if (state.kind === 'pressed') return { state: DISPLAY_FIELD, effects: [] };
      if (state.kind === 'scrubbing') return { state: DISPLAY_FIELD, effects: [{ kind: 'cancel' }] };
      return { state, effects: [] };
    }

    case 'startEdit': {
      if (state.kind === 'editing') return { state, effects: [] };
      return { state: { kind: 'editing', text: event.initialText, dirty: false }, effects: [] };
    }

    case 'input': {
      if (state.kind !== 'editing') return { state, effects: [] };
      return { state: { kind: 'editing', text: event.text, error: undefined, dirty: true }, effects: [] };
    }

    case 'enter': {
      if (state.kind !== 'editing') return { state, effects: [] };
      if (!event.valid) {
        return {
          state: { ...state, error: event.error ?? 'Invalid value' },
          effects: [{ kind: 'preventDefault' }],
        };
      }
      return {
        state: { kind: 'closing', outcome: 'commit' },
        effects: [{ kind: 'commit', text: state.text }],
      };
    }

    case 'escape': {
      if (state.kind === 'editing') {
        return {
          state: { kind: 'closing', outcome: 'cancel' },
          effects: [{ kind: 'cancel' }, { kind: 'preventDefault' }],
        };
      }
      if (state.kind === 'scrubbing') {
        return {
          state: DISPLAY_FIELD,
          effects: [{ kind: 'cancel' }, { kind: 'preventDefault' }],
        };
      }
      return { state, effects: [] };
    }

    case 'blur': {
      if (state.kind === 'closing') {
        // Already committed or cancelled on Enter/Escape; settle back to display with no duplicate action.
        return { state: DISPLAY_FIELD, effects: [] };
      }
      if (state.kind !== 'editing') return { state, effects: [] };
      if (!event.valid) {
        return { state: DISPLAY_FIELD, effects: [{ kind: 'cancel' }] };
      }
      return {
        state: DISPLAY_FIELD,
        effects: [{ kind: 'commit', text: state.text }],
      };
    }
  }
}
