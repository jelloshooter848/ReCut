/**
 * Drives two SequencePlayers (Compare mode) from a single PlaybackClock (#179 section 8).
 *
 * The primary player is the clock master; the secondary player is a follower that never calls
 * `clock.stop()`, `clock.seek()`, or `clock.setRate()` and holds its last frame if shorter.
 * `setOffset(frames)` shifts the second player relative to the first.
 */
import { PlaybackClock } from './clock';
import type { SequencePlayer } from './sequencePlayer';
import { clampPrimaryFrame, nextSyncState, type SyncState } from './syncGroupState';

export class SyncGroup {
  readonly clock: PlaybackClock;
  private offset = 0;
  private state: SyncState;

  constructor(public readonly primary: SequencePlayer, public readonly secondary: SequencePlayer, clock?: PlaybackClock) {
    this.clock = clock ?? new PlaybackClock();
    const wasPlaying = primary.isPlaying;
    const rate = primary.playbackRate || 1;
    const pos = primary.currentFrame();
    primary.setClockRole('master');
    secondary.setClockRole('follower');
    primary.useClock(this.clock);
    secondary.useClock(this.clock);
    secondary.setFrameOffset(this.offset);
    primary.seek(pos);
    if (wasPlaying) {
      this.clock.setRate(rate);
      if (!this.clock.isRunning) this.clock.start(this.clock.now());
      if (!secondary.isPlaying) secondary.play();
      this.state = { kind: 'playing', rate };
    } else {
      if (secondary.isPlaying) secondary.pause();
      this.state = { kind: 'paused', pos };
    }
  }

  get isPlaying(): boolean { return this.primary.isPlaying; }
  get syncState(): SyncState { return this.state; }

  /** Frame offset applied to the secondary player (secondary frame = primary frame + offset). */
  setOffset(frames: number): void {
    this.offset = Math.round(frames);
    this.secondary.setFrameOffset(this.offset);
    this.secondary.syncToClock();
  }
  getOffset(): number { return this.offset; }

  play(): void {
    const step = nextSyncState(this.state, {
      type: 'play',
      pos: this.primary.currentFrame(),
      primaryDuration: this.primary.sequenceDurationFrames,
      rate: this.primary.playbackRate || 1,
    });
    this.state = step.state;
    if (step.seekTo !== undefined) this.primary.seek(step.seekTo);
    this.primary.play();
    this.secondary.play();
  }

  pause(): void {
    this.primary.pause();
    this.secondary.pause();
    this.state = nextSyncState(this.state, { type: 'pause', pos: this.primary.currentFrame() }).state;
  }

  toggle(): void { this.isPlaying ? this.pause() : this.play(); }

  stop(): void {
    this.pause();
    this.seek(0);
  }

  /** Seek the shared clock once in primary terms; the secondary follows without writing back to the clock. */
  seek(frame: number): void {
    const clamped = clampPrimaryFrame(frame, this.primary.sequenceDurationFrames);
    this.state = nextSyncState(this.state, { type: 'seek', frame: clamped, primaryDuration: this.primary.sequenceDurationFrames }).state;
    this.primary.seek(clamped);
    this.secondary.syncToClock();
  }

  setRate(rate: number): void {
    this.state = nextSyncState(this.state, { type: 'setRate', rate, pos: this.primary.currentFrame() }).state;
    this.primary.setRate(rate);
    this.secondary.setRate(rate);
  }

  currentFrame(): number { return this.primary.currentFrame(); }

  /** Detach the players from the shared clock (each gets its own clock at the current position). */
  release(): void {
    const pos = this.clock.now();
    this.pause();
    this.primary.setClockRole('master');
    this.secondary.setClockRole('master');
    for (const p of [this.primary, this.secondary]) {
      const c = new PlaybackClock();
      c.seek(pos);
      p.useClock(c);
    }
    this.secondary.setFrameOffset(0);
  }
}
