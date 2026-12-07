/**
 * Pure state machines for SourcePlayer transport & media load (#179 section 7).
 *
 * Splits the two independent axes:
 *  - `SourceLoad`: empty | unresolved | loading | ready | failed
 *  - `SourceTransport`: paused | native | stepped (with pending seek stall tracking)
 */

export const MAX_NATIVE_SOURCE_RATE = 4;
export const STEPPED_SEEK_STALL_MS = 500;

export type SourceLoad =
  | { readonly kind: 'empty' }
  | { readonly kind: 'unresolved'; readonly reason: string }
  | { readonly kind: 'loading'; readonly url: string }
  | { readonly kind: 'ready'; readonly url: string }
  | { readonly kind: 'failed'; readonly url: string; readonly reason: string };

export type SourceTransport =
  | { readonly kind: 'paused' }
  | { readonly kind: 'native'; readonly rate: number }
  | { readonly kind: 'stepped'; readonly rate: number; readonly pendingSince: number | null; readonly lastFrame: number };

export function isNativeSourceRate(rate: number): boolean {
  return rate > 0 && rate <= MAX_NATIVE_SOURCE_RATE;
}

export function transportForPlay(rate: number): SourceTransport {
  const effective = rate === 0 ? 1 : Math.max(-8, Math.min(8, rate));
  if (isNativeSourceRate(effective)) return { kind: 'native', rate: effective };
  return { kind: 'stepped', rate: effective, pendingSince: null, lastFrame: -1 };
}

export type SourceLoadEvent =
  | { readonly type: 'clear' }
  | { readonly type: 'unresolved'; readonly reason: string }
  | { readonly type: 'requestUrl'; readonly url: string; readonly forceReload?: boolean; readonly elementReady?: boolean }
  | { readonly type: 'loadedMetadata' }
  | { readonly type: 'error'; readonly reason: string };

export function nextSourceLoad(
  cur: SourceLoad,
  event: SourceLoadEvent,
): { readonly load: SourceLoad; readonly shouldReload: boolean } {
  switch (event.type) {
    case 'clear':
      return { load: { kind: 'empty' }, shouldReload: false };

    case 'unresolved':
      return { load: { kind: 'unresolved', reason: event.reason }, shouldReload: false };

    case 'requestUrl': {
      // Keep an existing failure for the same URL unless explicitly forced to retry (#179 section 7).
      if (cur.kind === 'failed' && cur.url === event.url && !event.forceReload) {
        return { load: cur, shouldReload: false };
      }
      const sameUrl = (cur.kind === 'loading' || cur.kind === 'ready') && cur.url === event.url;
      if (!sameUrl || event.forceReload) {
        return { load: { kind: 'loading', url: event.url }, shouldReload: true };
      }
      return {
        load: event.elementReady ? { kind: 'ready', url: event.url } : { kind: 'loading', url: event.url },
        shouldReload: false,
      };
    }

    case 'loadedMetadata': {
      if (cur.kind === 'loading') return { load: { kind: 'ready', url: cur.url }, shouldReload: false };
      return { load: cur, shouldReload: false };
    }

    case 'error': {
      const url = 'url' in cur ? cur.url : '';
      return { load: { kind: 'failed', url, reason: event.reason }, shouldReload: false };
    }
  }
}

/** True when a stepped-mode seek has stalled past STEPPED_SEEK_STALL_MS and should be retried. */
export function isSteppedSeekStalled(transport: SourceTransport, now: number, stallMs = STEPPED_SEEK_STALL_MS): boolean {
  return transport.kind === 'stepped' && transport.pendingSince !== null && now - transport.pendingSince >= stallMs;
}
