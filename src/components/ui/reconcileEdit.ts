/**
 * Pure helpers for inline row edit reconciliation and keyboard context derivation (#179 section 14).
 */

/**
 * Keep an inline row edit active only while its target id is still in the visible list.
 * Prevents dead panel keyboards when a filter, search, or delete hides the row being edited.
 */
export function reconcileEdit<T extends string>(editingId: T | null, visibleIds: readonly T[]): T | null {
  if (editingId === null) return null;
  return visibleIds.includes(editingId) ? editingId : null;
}

export interface KeyboardContextInput {
  readonly timelineFocus: boolean;
  readonly activeTransportId: string | null;
}

/**
 * Derive whether global transport/edit commands target the program/timeline side or the source monitor.
 */
export function deriveKeyboardContext(input: KeyboardContextInput): 'program' | 'source' {
  if (input.timelineFocus) return 'program';
  return input.activeTransportId === 'source' ? 'source' : 'program';
}
