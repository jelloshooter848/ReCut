/**
 * Pure state machine for Compare SyncGroup transport (#179 section 8).
 *
 * The primary cut owns the shared clock's position and frame rate; the secondary is a follower
 * that clamps its own display frame without ever mutating the shared clock.
 */

export type SyncState =
  | { readonly kind: 'paused'; readonly pos: number }
  | { readonly kind: 'playing'; readonly rate: number };

export type SyncEvent =
  | { readonly type: 'play'; readonly pos: number; readonly primaryDuration: number; readonly rate: number }
  | { readonly type: 'pause'; readonly pos: number }
  | { readonly type: 'seek'; readonly frame: number; readonly primaryDuration: number }
  | { readonly type: 'setRate'; readonly rate: number; readonly pos: number }
  | { readonly type: 'primaryEnded'; readonly primaryDuration: number };

export function clampPrimaryFrame(frame: number, primaryDuration: number): number {
  const max = Math.max(0, Math.round(primaryDuration));
  return Math.max(0, Math.min(max, Math.round(frame)));
}

export function clampSecondaryFrame(primaryFrame: number, offset: number, secondaryDuration: number): number {
  const max = Math.max(0, Math.round(secondaryDuration));
  return Math.max(0, Math.min(max, Math.round(primaryFrame + offset)));
}

export function nextSyncState(
  cur: SyncState,
  event: SyncEvent,
): { readonly state: SyncState; readonly seekTo?: number } {
  switch (event.type) {
    case 'play': {
      const rate = event.rate === 0 ? 1 : Math.max(-8, Math.min(8, event.rate));
      let seekTo: number | undefined;
      if (rate > 0 && event.primaryDuration > 0 && event.pos >= event.primaryDuration) seekTo = 0;
      else if (rate < 0 && event.pos <= 0) seekTo = Math.max(0, event.primaryDuration - 1);
      return { state: { kind: 'playing', rate }, seekTo };
    }

    case 'pause':
      return { state: { kind: 'paused', pos: Math.max(0, Math.round(event.pos)) } };

    case 'seek': {
      const pos = clampPrimaryFrame(event.frame, event.primaryDuration);
      if (cur.kind === 'playing') return { state: cur, seekTo: pos };
      return { state: { kind: 'paused', pos }, seekTo: pos };
    }

    case 'setRate': {
      const rate = Math.max(-8, Math.min(8, event.rate));
      if (rate === 0) return { state: { kind: 'paused', pos: Math.max(0, Math.round(event.pos)) } };
      return { state: { kind: 'playing', rate } };
    }

    case 'primaryEnded':
      return { state: { kind: 'paused', pos: Math.max(0, Math.round(event.primaryDuration)) } };
  }
}
