/**
 * Pure state machine and React hook for pointer drag gestures (#179 section 13).
 *
 * Unifies pointerdown / pointermove / pointerup / pointercancel / lostpointercapture /
 * Escape / unmount so:
 *  - pointercancel, lostpointercapture, buttons === 0, Escape, and unmount ALWAYS abort.
 *  - A cancelled or unmounted gesture never commits or leaks body classes / transactions.
 */
import { useEffect, useRef } from 'react';

export type GestureState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'armed'; readonly pointerId: number; readonly startX: number; readonly startY: number }
  | { readonly kind: 'dragging'; readonly pointerId: number; readonly startX: number; readonly startY: number }
  | { readonly kind: 'ended'; readonly outcome: 'click' | 'commit' | 'abort' };

export type GestureEvent =
  | { readonly type: 'down'; readonly pointerId: number; readonly x: number; readonly y: number; readonly threshold?: number }
  | { readonly type: 'move'; readonly pointerId: number; readonly x: number; readonly y: number; readonly buttons: number; readonly threshold?: number }
  | { readonly type: 'up'; readonly pointerId: number }
  | { readonly type: 'cancel' }
  | { readonly type: 'lostCapture' }
  | { readonly type: 'escape' }
  | { readonly type: 'unmount' };

export type GestureEffect = 'startDrag' | 'move' | 'commit' | 'abort' | 'click';

export interface GestureStep {
  readonly state: GestureState;
  readonly effect: GestureEffect | null;
}

export const IDLE_GESTURE: GestureState = { kind: 'idle' };

export function nextGesture(state: GestureState, event: GestureEvent): GestureStep {
  switch (event.type) {
    case 'down': {
      if (state.kind === 'armed' || state.kind === 'dragging') return { state, effect: null };
      if ((event.threshold ?? 3) <= 0) {
        return {
          state: { kind: 'dragging', pointerId: event.pointerId, startX: event.x, startY: event.y },
          effect: 'startDrag',
        };
      }
      return {
        state: { kind: 'armed', pointerId: event.pointerId, startX: event.x, startY: event.y },
        effect: null,
      };
    }

    case 'move': {
      if (state.kind !== 'armed' && state.kind !== 'dragging') return { state, effect: null };
      if (event.pointerId !== state.pointerId) return { state, effect: null };
      if (event.buttons === 0) {
        return {
          state: { kind: 'ended', outcome: 'abort' },
          effect: state.kind === 'dragging' ? 'abort' : null,
        };
      }
      if (state.kind === 'armed') {
        const threshold = event.threshold ?? 3;
        const dist = Math.hypot(event.x - state.startX, event.y - state.startY);
        if (dist < threshold) return { state, effect: null };
        return {
          state: { kind: 'dragging', pointerId: state.pointerId, startX: state.startX, startY: state.startY },
          effect: 'startDrag',
        };
      }
      return { state, effect: 'move' };
    }

    case 'up': {
      if (state.kind === 'armed' && event.pointerId === state.pointerId) {
        return { state: { kind: 'ended', outcome: 'click' }, effect: 'click' };
      }
      if (state.kind === 'dragging' && event.pointerId === state.pointerId) {
        return { state: { kind: 'ended', outcome: 'commit' }, effect: 'commit' };
      }
      return { state, effect: null };
    }

    case 'cancel':
    case 'lostCapture':
    case 'escape':
    case 'unmount': {
      if (state.kind === 'armed') {
        return { state: { kind: 'ended', outcome: 'abort' }, effect: null };
      }
      if (state.kind === 'dragging') {
        return { state: { kind: 'ended', outcome: 'abort' }, effect: 'abort' };
      }
      return { state, effect: null };
    }
  }
}

export interface PointerGestureOptions<T> {
  threshold?: number;
  onStart?: (e: React.PointerEvent) => T | false;
  onMove?: (e: React.PointerEvent, ctx: T) => void;
  onCommit?: (e: React.PointerEvent, ctx: T) => void;
  onAbort?: (ctx: T | null) => void;
  onClick?: (e: React.PointerEvent) => void;
}

/** Thin React wrapper around `nextGesture` that handles capture release, Escape, and unmount cleanup. */
export function usePointerGesture<T>(opts: PointerGestureOptions<T>) {
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const stateRef = useRef<GestureState>(IDLE_GESTURE);
  const ctxRef = useRef<T | null>(null);
  const elRef = useRef<HTMLElement | null>(null);

  const releaseCapture = () => {
    const s = stateRef.current;
    if ((s.kind === 'armed' || s.kind === 'dragging') && elRef.current) {
      try { elRef.current.releasePointerCapture(s.pointerId); } catch { /* ignore */ }
    }
    elRef.current = null;
  };

  const abort = () => {
    const prev = stateRef.current;
    const step = nextGesture(prev, { type: 'cancel' });
    releaseCapture();
    stateRef.current = IDLE_GESTURE;
    const ctx = ctxRef.current;
    ctxRef.current = null;
    if (step.effect === 'abort') optsRef.current.onAbort?.(ctx);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (stateRef.current.kind !== 'dragging' && stateRef.current.kind !== 'armed') return;
      e.preventDefault();
      e.stopPropagation();
      abort();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      const step = nextGesture(stateRef.current, { type: 'unmount' });
      stateRef.current = IDLE_GESTURE;
      const ctx = ctxRef.current;
      ctxRef.current = null;
      if (step.effect === 'abort') optsRef.current.onAbort?.(ctx);
    };
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const threshold = optsRef.current.threshold ?? 3;
    const step = nextGesture(stateRef.current, { type: 'down', pointerId: e.pointerId, x: e.clientX, y: e.clientY, threshold });
    if (step.state === stateRef.current) return;
    if (step.effect === 'startDrag') {
      const started = optsRef.current.onStart?.(e);
      if (started === false) return;
      ctxRef.current = (started ?? null) as T | null;
    }
    stateRef.current = step.state;
    elRef.current = e.currentTarget as HTMLElement;
    try { elRef.current.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const threshold = optsRef.current.threshold ?? 3;
    const step = nextGesture(stateRef.current, { type: 'move', pointerId: e.pointerId, x: e.clientX, y: e.clientY, buttons: e.buttons, threshold });
    if (step.effect === 'abort') {
      releaseCapture();
      stateRef.current = IDLE_GESTURE;
      const ctx = ctxRef.current; ctxRef.current = null;
      optsRef.current.onAbort?.(ctx);
      return;
    }
    if (step.effect === 'startDrag') {
      const started = optsRef.current.onStart?.(e);
      if (started === false) { releaseCapture(); stateRef.current = IDLE_GESTURE; return; }
      ctxRef.current = (started ?? null) as T | null;
      stateRef.current = step.state;
      optsRef.current.onMove?.(e, ctxRef.current as T);
      return;
    }
    stateRef.current = step.state.kind === 'ended' ? IDLE_GESTURE : step.state;
    if (step.effect === 'move') optsRef.current.onMove?.(e, ctxRef.current as T);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const step = nextGesture(stateRef.current, { type: 'up', pointerId: e.pointerId });
    releaseCapture();
    stateRef.current = IDLE_GESTURE;
    const ctx = ctxRef.current; ctxRef.current = null;
    if (step.effect === 'commit') optsRef.current.onCommit?.(e, ctx as T);
    else if (step.effect === 'click') optsRef.current.onClick?.(e);
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: abort,
    onLostPointerCapture: abort,
    abort,
  };
}
