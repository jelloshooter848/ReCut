/**
 * Table-driven and module-integration tests for #179 Part 2 state machines:
 *  - Section 4: shutdownFlow + JobQueue.whenIdle / canceling / commit
 *  - Section 5: ffmpegWatch finalizing timeout scaling
 *  - Section 6: proxyState + de-duplicated mediaIds + relink invalidation
 *  - Section 7: sourceTransport + SourcePlayer J-key / failed-load fixes
 *  - Section 8: syncGroupState + SyncGroup master/follower fixes
 *  - Section 10: sceneDetectState + undo across detection
 *  - Section 11: job canceling / inFlight / SuggestScenes shotKey mismatch / project-scoped claims
 *  - Section 12: transportOwner + PlayMode
 *  - Section 15: windowLifecycle
 *  - Section 16: Whisper model in-use refusal
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { blockingQuitJobs, nextShutdown } from '../../electron/shutdownFlow';
import { createFfmpegWatch, finalizingStallMs, nextFfmpegWatch } from '../../electron/export/ffmpegWatch';
import { createWindowLifecycleState, nextWindowLifecycle } from '../../electron/windowLifecycle';
import { JobQueue } from '../../electron/jobs/jobQueue';
import { inFlightJob, trackInFlight, type InFlight } from '../../electron/jobs/inFlight';
import { removeModel } from '../../electron/whisper/models';
import { nextProxy } from '../../shared/proxyState';
import { nextSceneDetectStatus } from '../../shared/sceneDetectState';
import { nextSourceLoad, isSteppedSeekStalled, transportForPlay } from '../../src/playback/sourceTransport';
import { clampPrimaryFrame, clampSecondaryFrame, nextSyncState } from '../../src/playback/syncGroupState';
import { INITIAL_TRANSPORT_OWNER, nextTransportOwner, playModeAfterSeek } from '../../src/app/transportOwner';
import { useStore } from '../../src/state/store';
import { resetJobsRouter, routeJobs } from '../../src/app/jobsRouter';
import { createMediaItem } from '../../shared/project';
import type { JobInfo } from '../../shared/model';

describe('#179 section 4: shutdownFlow & JobQueue drain/commit/canceling', () => {
  it('prompts when blocking jobs run, drains on willQuit, and allows exit once drained', () => {
    const jobs: JobInfo[] = [{ id: 'j1', kind: 'export', title: 'Export', status: 'running', progress: 0.5 }];
    expect(blockingQuitJobs(jobs)).toHaveLength(1);
    const s1 = nextShutdown('running', { type: 'quitRequested', hasBlockingJobs: true });
    expect(s1).toEqual({ phase: 'confirmingJobs', effect: 'askConfirmJobs' });
    const s2 = nextShutdown(s1.phase, { type: 'jobsConfirmed' });
    expect(s2).toEqual({ phase: 'running', effect: 'proceedToRendererQuit' });
    const s3 = nextShutdown(s2.phase, { type: 'willQuit' });
    expect(s3).toEqual({ phase: 'draining', effect: 'cancelAndDrain' });
    const s4 = nextShutdown(s3.phase, { type: 'drained' });
    expect(s4).toEqual({ phase: 'done', effect: 'allowExit' });
    const s5 = nextShutdown(s4.phase, { type: 'willQuit' });
    expect(s5).toEqual({ phase: 'done', effect: 'allowExit' });
  });

  it('sets status to canceling on abort so inFlightJob does not hand a dying job to a restart, and resolves whenIdle()', async () => {
    const q = new JobQueue({ throttleMs: 0 });
    const reg: InFlight = new WeakMap();
    let release!: () => void;
    const job = q.add({
      kind: 'proxy',
      title: 'p',
      mediaId: 'm1',
      run: () => new Promise<string>((r) => { release = () => r('ok'); }),
    });
    trackInFlight(q, reg, 'key1', job.id);
    expect(inFlightJob(q, reg, 'key1')?.id).toBe(job.id);
    q.cancel(job.id);
    expect(q.get(job.id)?.status).toBe('canceling');
    expect(inFlightJob(q, reg, 'key1')).toBeNull();
    let idle = false;
    const idleP = q.whenIdle().then(() => { idle = true; });
    await new Promise((r) => setTimeout(r, 10));
    expect(idle).toBe(false);
    release();
    await idleP;
    expect(idle).toBe(true);
    expect(q.get(job.id)?.status).toBe('canceled');
  });

  it('ignores cancel after ctx.commit() (#179 section 16 Collect commit point)', async () => {
    const q = new JobQueue({ throttleMs: 0 });
    let finish!: () => void;
    const job = q.add({
      kind: 'collect',
      title: 'Collect',
      run: async (ctx) => {
        ctx.commit?.();
        await new Promise<void>((r) => { finish = r; });
        return { folder: '/tmp/out' };
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    q.cancel(job.id);
    finish();
    const final = await q.waitFor(job.id);
    expect(final.status).toBe('done');
  });
});

describe('#179 section 5: ffmpegWatch finalizing phase', () => {
  it('switches to finalizing near duration end and scales stall limit with file size', () => {
    let w = createFfmpegWatch(0, 100);
    w = nextFfmpegWatch(w, { type: 'progress', now: 1000, outTimeSec: 50 }).state;
    expect(w.phase).toBe('encoding');
    w = nextFfmpegWatch(w, { type: 'progress', now: 2000, outTimeSec: 99 }).state;
    expect(w.phase).toBe('finalizing');
    // 5 GB file at 5 MB/s floor -> ~1024 s finalizing budget, NOT killed at 120 s!
    const fiveGb = 5 * 1024 * 1024 * 1024;
    expect(finalizingStallMs(120_000, fiveGb)).toBeGreaterThan(1_000_000);
    expect(nextFfmpegWatch(w, { type: 'tick', now: 2000 + 300_000, baseStallMs: 120_000, partBytes: fiveGb }).stalled).toBe(false);
    expect(nextFfmpegWatch(w, { type: 'tick', now: 2000 + 1_200_000, baseStallMs: 120_000, partBytes: fiveGb }).stalled).toBe(true);
  });
});

describe('#179 section 6 & 10: proxyState, de-dup mirror, relink, and sceneDetectState', () => {
  beforeEach(() => {
    useStore.getState().newProject('ProxyTest');
    resetJobsRouter();
  });

  it('restores prior ready proxy when regenerate is canceled and ignores stale post-relink results', () => {
    const ready = { status: 'ready' as const, path: '/cache/old.mp4', height: 540, sourcePath: '/a.mp4' };
    const regen = nextProxy(ready, { type: 'requested', sourcePath: '/a.mp4' });
    expect(regen.status).toBe('queued');
    expect(regen.prior?.path).toBe('/cache/old.mp4');
    const canceled = nextProxy(regen, { type: 'jobCanceled' });
    expect(canceled.status).toBe('ready');
    expect(canceled.path).toBe('/cache/old.mp4');

    const staleDone = nextProxy(
      { status: 'running', sourcePath: '/a.mp4' },
      { type: 'jobDone', path: '/cache/a.mp4', sourcePath: '/a.mp4', currentSourcePath: '/b.mp4' },
    );
    expect(staleDone.status).toBe('none');
  });

  it('mirrors a de-duplicated proxy job to every attached mediaId (even at different paths) and relink clears old proxy', () => {
    const m1 = createMediaItem('/tmp/copy1.mp4', 'copy1.mp4');
    const m2 = createMediaItem('/tmp/copy2.mp4', 'copy2.mp4');
    useStore.getState().addMedia([m1, m2]);
    routeJobs([{
      id: 'jp1', kind: 'proxy', title: 'Proxy', status: 'done', progress: 1,
      mediaId: m1.id, mediaIds: [m1.id, m2.id],
      result: { path: '/cache/shared.mp4', width: 960, height: 540, sourcePath: '/tmp/copy1.mp4', sourcePaths: { [m1.id]: '/tmp/copy1.mp4', [m2.id]: '/tmp/copy2.mp4' } },
    }]);
    expect(useStore.getState().project.media[m1.id].proxy.status).toBe('ready');
    expect(useStore.getState().project.media[m2.id].proxy.status).toBe('ready');
    // Relinking m1 to a different file invalidates its proxy:
    useStore.getState().relinkMedia(m1.id, '/tmp/different.mp4');
    expect(useStore.getState().project.media[m1.id].proxy.status).toBe('none');
  });

  it('fetches omitted job results via getJobResult only when eligible for the current project (#181/#187)', async () => {
    const m = createMediaItem('/tmp/reload.mp4', 'reload.mp4');
    useStore.getState().addMedia([m]);
    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    const calls: string[] = [];
    const getJobResult = async (id: string) => {
      calls.push(id);
      return { path: '/cache/reload.mp4', width: 960, height: 540, sourcePath: '/tmp/reload.mp4' };
    };
    (globalThis as unknown as { window: unknown }).window = { recut: { getJobResult } };
    try {
      routeJobs([
        // Belongs to another project: must NOT trigger getJobResult repeatedly
        { id: 'tr-other', kind: 'transcribe', title: 'Transcribe', status: 'done', progress: 1, mediaId: m.id, meta: { projectId: 'other-project' }, resultOmitted: true },
        // Proxy for current project's media: fetched and applied
        { id: 'jp-omitted', kind: 'proxy', title: 'Proxy', status: 'done', progress: 1, mediaId: m.id, resultOmitted: true },
      ]);
      await new Promise((r) => setTimeout(r, 10));
      expect(calls).toEqual(['jp-omitted']);
      expect(useStore.getState().project.media[m.id].proxy.status).toBe('ready');
    } finally {
      if (prevWindow === undefined) delete (globalThis as unknown as { window?: unknown }).window;
      else (globalThis as unknown as { window: unknown }).window = prevWindow;
    }
  });

  it('preserves detected shots across undo of earlier edits while keeping shot edits undoable', () => {
    const m = createMediaItem('/tmp/vid.mp4', 'vid.mp4');
    useStore.getState().addMedia([m]);
    useStore.getState().renameProject('Renamed');
    useStore.getState().setDetectedScenes(m.id, [5, 10], 20);
    expect(useStore.getState().project.media[m.id].detectedScenes).toHaveLength(3);
    // Undo the project rename: detected shots must survive with status 'done'!
    expect(useStore.getState().undo()).toBe(true);
    expect(useStore.getState().project.name).toBe('ProxyTest');
    expect(useStore.getState().project.media[m.id].detectedScenes).toHaveLength(3);
    expect(useStore.getState().project.media[m.id].sceneDetectStatus).toBe('done');
    // Cancelling a re-detect preserves 'done' when shots exist:
    expect(nextSceneDetectStatus('running', true, { type: 'canceled' }).status).toBe('done');
    expect(nextSceneDetectStatus('running', false, { type: 'canceled' }).status).toBe('none');
  });
});

describe('#179 section 7, 8, 12: sourceTransport, syncGroupState, transportOwner', () => {
  it('keeps failed load state on same-URL re-request unless forceReload is true, and detects stepped seek stalls', () => {
    const s1 = nextSourceLoad({ kind: 'empty' }, { type: 'requestUrl', url: 'recut-media://local/x' });
    expect(s1.shouldReload).toBe(true);
    const s2 = nextSourceLoad(s1.load, { type: 'error', reason: 'decode error' });
    expect(s2.load.kind).toBe('failed');
    const s3 = nextSourceLoad(s2.load, { type: 'requestUrl', url: 'recut-media://local/x' });
    expect(s3.load.kind).toBe('failed');
    expect(s3.shouldReload).toBe(false);
    const s4 = nextSourceLoad(s2.load, { type: 'requestUrl', url: 'recut-media://local/x', forceReload: true });
    expect(s4.load.kind).toBe('loading');
    expect(s4.shouldReload).toBe(true);

    const stepped = { ...transportForPlay(-1), kind: 'stepped' as const, rate: -1, pendingSince: 100, lastFrame: 5 };
    expect(isSteppedSeekStalled(stepped, 400)).toBe(false);
    expect(isSteppedSeekStalled(stepped, 700)).toBe(true);
  });

  it('clamps primary and secondary frames independently without corrupting primary seek', () => {
    expect(clampPrimaryFrame(80, 100)).toBe(80);
    expect(clampSecondaryFrame(80, 0, 50)).toBe(50);
    expect(clampSecondaryFrame(0, -10, 50)).toBe(0);
    const s = nextSyncState({ kind: 'paused', pos: 100 }, { type: 'play', pos: 100, primaryDuration: 100, rate: 1 });
    expect(s.seekTo).toBe(0);
    expect(s.state).toEqual({ kind: 'playing', rate: 1 });
  });

  it('pauses the previously running monitor when another starts, and drops PlayMode.once on out-of-range seek', () => {
    let st = INITIAL_TRANSPORT_OWNER;
    st = nextTransportOwner(st, { type: 'register', id: 'source' }).state;
    st = nextTransportOwner(st, { type: 'register', id: 'program' }).state;
    const p1 = nextTransportOwner(st, { type: 'started', id: 'source' });
    expect(p1.pauseId).toBeNull();
    const p2 = nextTransportOwner(p1.state, { type: 'started', id: 'program' });
    expect(p2.pauseId).toBe('source');
    expect(p2.state.running).toBe('program');

    const once = { kind: 'once' as const, inF: 10, outF: 50 };
    expect(playModeAfterSeek(once, 25)).toEqual(once);
    expect(playModeAfterSeek(once, 80)).toEqual({ kind: 'free' });
  });
});

describe('#179 section 15 & 16: windowLifecycle & Whisper model in-use refusal', () => {
  it('enforces single-flight window creation, queues open paths until ready, and bounds crash reloads', () => {
    let st = createWindowLifecycleState('/init.recut', 2);
    const e1 = nextWindowLifecycle(st, { type: 'ensureWindow' });
    expect(e1.effects).toEqual([{ kind: 'createWindow' }]);
    const e2 = nextWindowLifecycle(e1.state, { type: 'ensureWindow' });
    expect(e2.effects).toEqual([]); // single-flight: never creates a second window!
    st = nextWindowLifecycle(e2.state, { type: 'windowCreated' }).state;
    const ready = nextWindowLifecycle(st, { type: 'didFinishLoad' });
    expect(ready.state.phase).toBe('ready');
    expect(ready.effects).toEqual([{ kind: 'sendOpenPath', path: '/init.recut' }]);

    const c1 = nextWindowLifecycle(ready.state, { type: 'rendererGone', quitting: false });
    expect(c1.effects).toEqual([{ kind: 'reloadWindow' }]);
    const c2 = nextWindowLifecycle(c1.state, { type: 'rendererGone', quitting: false });
    expect(c2.effects).toEqual([{ kind: 'reloadWindow' }]);
    const c3 = nextWindowLifecycle(c2.state, { type: 'rendererGone', quitting: false });
    expect(c3.state.phase).toBe('crashed');
    expect(c3.effects).toEqual([{ kind: 'showCrashDialog' }]);
  });

  it('refuses removing a Whisper model while a queued/running transcribe job uses it', async () => {
    const q = new JobQueue({ throttleMs: 0 });
    let done!: () => void;
    q.add({
      kind: 'transcribe',
      title: 'Transcribe',
      meta: { model: 'tiny' },
      run: () => new Promise((r) => { done = () => r({}); }),
    });
    const res = await removeModel(q, 'tiny', { modelsDir: '/tmp/nonexistent-whisper-models' });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/in use/i);
    done();
    await q.whenIdle();
  });
});
