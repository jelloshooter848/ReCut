/**
 * Pure transcript span selection state machine (#179 section 3).
 *
 * Stores cue ids instead of array indexes so deleting or editing lines elsewhere in the app
 * can never leave an out-of-range index that crashes render.
 */
import type { ID, SubtitleCue } from '@shared/model';

export interface TranscriptSelection {
  readonly anchorCueId: ID | null;
  readonly spanCueIds: readonly [ID, ID] | null;
}

export const EMPTY_TRANSCRIPT_SELECTION: TranscriptSelection = {
  anchorCueId: null,
  spanCueIds: null,
};

export interface ResolvedTranscriptSpan {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly start: number;
  readonly end: number;
  readonly count: number;
}

export type TranscriptSelectionEvent =
  | { type: 'click'; cueId: ID; shift: boolean }
  | { type: 'clearSpan' }
  | { type: 'reset' };

/** Advance selection state on user click / clear / reset. Pure, never throws. */
export function nextTranscriptSelection(
  cur: TranscriptSelection,
  cues: readonly SubtitleCue[],
  event: TranscriptSelectionEvent,
): TranscriptSelection {
  switch (event.type) {
    case 'reset':
      return EMPTY_TRANSCRIPT_SELECTION;
    case 'clearSpan':
      return cur.spanCueIds ? { anchorCueId: cur.anchorCueId, spanCueIds: null } : cur;
    case 'click': {
      const clickedIdx = cues.findIndex((c) => c.id === event.cueId);
      if (clickedIdx < 0) return cur;
      if (event.shift && cur.anchorCueId !== null) {
        const anchorIdx = cues.findIndex((c) => c.id === cur.anchorCueId);
        if (anchorIdx >= 0) {
          const lo = Math.min(anchorIdx, clickedIdx);
          const hi = Math.max(anchorIdx, clickedIdx);
          return { anchorCueId: cur.anchorCueId, spanCueIds: [cues[lo].id, cues[hi].id] };
        }
      }
      return { anchorCueId: event.cueId, spanCueIds: null };
    }
  }
}

/**
 * Resolve a cue-id span against the current cues list.
 * Returns null if either endpoint cue no longer exists (or the list is empty).
 */
export function resolveSpan(
  cues: readonly SubtitleCue[],
  selection: TranscriptSelection,
): ResolvedTranscriptSpan | null {
  if (!selection.spanCueIds || cues.length === 0) return null;
  const [aId, bId] = selection.spanCueIds;
  const iA = cues.findIndex((c) => c.id === aId);
  const iB = cues.findIndex((c) => c.id === bId);
  if (iA < 0 || iB < 0) return null;
  const startIndex = Math.min(iA, iB);
  const endIndex = Math.max(iA, iB);
  return {
    startIndex,
    endIndex,
    start: cues[startIndex].start,
    end: cues[endIndex].end,
    count: endIndex - startIndex + 1,
  };
}

/** Resolve the anchor cue index against the current cues list, or -1 if absent. */
export function resolveAnchorIndex(cues: readonly SubtitleCue[], selection: TranscriptSelection): number {
  if (selection.anchorCueId === null) return -1;
  return cues.findIndex((c) => c.id === selection.anchorCueId);
}
