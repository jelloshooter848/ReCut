import { useSyncExternalStore } from 'react';
import { INITIAL_TRANSPORT_OWNER, nextTransportOwner, type TransportOwnerState } from './transportOwner';

/**
 * Transport registry: whichever monitor (Source or Program) was used last becomes the target of the
 * global playback shortcuts (Space, J/K/L, arrows, Home/End, I/O ...).
 */
export interface Transport {
  id: 'source' | 'program' | string;
  toggle(): void;
  play(): void;
  pause(): void;
  stop(): void;
  /** JKL shuttle rate; 0 = pause. */
  setRate(rate: number): void;
  getRate(): number;
  stepFrames(n: number): void;
  seekFrame(frame: number): void;
  currentFrame(): number;
  durationFrames(): number;
  goToStart(): void;
  goToEnd(): void;
  markIn(): void;
  markOut(): void;
  clearInOut(): void;
  goToIn(): void;
  goToOut(): void;
  /** Loop playback between in/out when set. */
  playInToOut?(): void;
  isPlaying(): boolean;
}

let owner: TransportOwnerState = INITIAL_TRANSPORT_OWNER;
let active: Transport | null = null;
const transports = new Map<string, Transport>();
const listeners = new Set<(t: Transport | null) => void>();

function syncActive(): void {
  const next = owner.active ? transports.get(owner.active) ?? null : null;
  if (next === active) return;
  active = next;
  listeners.forEach((l) => l(active));
}

export function registerTransport(t: Transport): () => void {
  transports.set(t.id, t);
  const step = nextTransportOwner(owner, { type: 'register', id: t.id });
  owner = step.state;
  if (owner.active === t.id && active !== t) {
    active = t;
    listeners.forEach((l) => l(active));
  } else {
    syncActive();
  }
  return () => {
    if (transports.get(t.id) !== t) return; // already replaced by a newer registration of the same id
    transports.delete(t.id);
    const fallbackId = transports.keys().next().value ?? null;
    const ustep = nextTransportOwner(owner, { type: 'unregister', id: t.id, fallbackId });
    owner = ustep.state;
    syncActive();
    if (owner.restore === t.id) {
      // React re-runs effects as cleanup -> setup: if the same monitor re-registers in this tick, it keeps the keys.
      queueMicrotask(() => { owner = nextTransportOwner(owner, { type: 'clearRestore', id: t.id }).state; });
    }
  };
}

export function setActiveTransport(id: string | null): void {
  owner = nextTransportOwner(owner, { type: 'activate', id }).state;
  syncActive();
}

/** Notify that monitor `id` started playing: pauses any other running monitor so audio never doubles (#179 section 12). */
export function notifyTransportStarted(id: string): void {
  const step = nextTransportOwner(owner, { type: 'started', id });
  owner = step.state;
  syncActive();
  if (step.pauseId) {
    const other = transports.get(step.pauseId);
    if (other?.isPlaying()) other.pause();
  }
}

/** Notify that monitor `id` stopped playing. */
export function notifyTransportStopped(id: string): void {
  owner = nextTransportOwner(owner, { type: 'stopped', id }).state;
}

export function getActiveTransport(): Transport | null { return active; }
export function getTransport(id: string): Transport | undefined { return transports.get(id); }
export function onActiveTransportChange(cb: (t: Transport | null) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function getActiveTransportId(): string | null { return active?.id ?? null; }

/** React hook: id of the monitor that currently owns the transport keys ('source' | 'program' | …). */
export function useActiveTransportId(): string | null {
  return useSyncExternalStore(onActiveTransportChange, getActiveTransportId, getActiveTransportId);
}

/** Standard JKL behaviour: repeated presses double the shuttle speed up to 8x. */
export function shuttle(t: Transport, direction: -1 | 1): void {
  const r = t.getRate();
  const sameDir = Math.sign(r) === direction && r !== 0;
  const next = sameDir ? Math.min(8, Math.abs(r) * 2) * direction : direction;
  t.setRate(next);
}
