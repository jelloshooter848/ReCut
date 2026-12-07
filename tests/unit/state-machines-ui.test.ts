/**
 * Table-driven and store-integration tests for #179 Part 1 state machines:
 *  - Section 1: projectSession + queued save bound to projectId/loadedRevision
 *  - Section 2: editSession + store commit/cancel/undo invariants
 *  - Section 3: transcriptSelection by cue id
 *  - Section 9: fieldStep
 *  - Section 13: pointerGesture
 *  - Section 14: reconcileEdit + deriveKeyboardContext
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  INITIAL_PROJECT_SESSION, nextProjectSession, saveJobMatchesProject, type SaveJob,
} from '../../src/app/projectSession';
import {
  DEFAULT_EDIT_OWNER, IDLE_EDIT_SESSION, nextEditSession,
} from '../../src/state/editSession';
import {
  EMPTY_TRANSCRIPT_SELECTION, nextTranscriptSelection, resolveAnchorIndex, resolveSpan,
} from '../../src/panels/transcript/transcriptSelection';
import { DISPLAY_FIELD, fieldStep } from '../../src/components/ui/fieldStep';
import { IDLE_GESTURE, nextGesture } from '../../src/components/ui/pointerGesture';
import { deriveKeyboardContext, reconcileEdit } from '../../src/components/ui/reconcileEdit';
import { useStore } from '../../src/state/store';
import { saveProject } from '../../src/state/mediaActions';
import { createMediaItem } from '../../shared/project';
import type { Project, SubtitleCue } from '../../shared/model';

const cue = (id: string, start: number, end: number): SubtitleCue => ({ id, start, end, text: id });

describe('#179 section 1: projectSession & queued save binding', () => {
  it('queues OS open during startup and replays it once startup finishes', () => {
    let st = INITIAL_PROJECT_SESSION;
    const s1 = nextProjectSession(st, { type: 'osOpen', path: '/tmp/b.recut' });
    expect(s1.state).toEqual({ kind: 'starting', pendingOpenPath: '/tmp/b.recut' });
    expect(s1.effects).toEqual([]);
    const s2 = nextProjectSession(s1.state, { type: 'startupDone' });
    expect(s2.state).toEqual({ kind: 'ready' });
    expect(s2.effects).toEqual([{ kind: 'openPath', path: '/tmp/b.recut' }]);
  });

  it('drops queued saves whose project/loadedRevision changed when a replace happens or save finishes', () => {
    const job1: SaveJob = { id: 1, path: '/a.recut', projectId: 'p1', loadedRevision: 1 };
    const job2: SaveJob = { id: 2, path: '/a.recut', projectId: 'p1', loadedRevision: 1 };
    let r = nextProjectSession({ kind: 'ready' }, { type: 'requestSave', job: job1 });
    expect(r.effects).toEqual([{ kind: 'runSave', job: job1 }]);
    r = nextProjectSession(r.state, { type: 'requestSave', job: job2 });
    expect(r.state.kind).toBe('saving');
    // Project was replaced before job1 finished: job2 is dropped instead of running against p2.
    const fin = nextProjectSession(r.state, {
      type: 'saveFinished', jobId: 1, currentProjectId: 'p2', currentLoadedRevision: 5,
    });
    expect(fin.state).toEqual({ kind: 'ready' });
    expect(fin.effects).toEqual([{ kind: 'dropSave', job: job2, reason: 'projectChanged' }]);
    expect(saveJobMatchesProject(job2, 'p2', 5)).toBe(false);
    expect(saveJobMatchesProject(job2, 'p1', 1)).toBe(true);
  });

  it('rejects overlapping replace requests while replacing', () => {
    const r1 = nextProjectSession({ kind: 'ready' }, { type: 'requestReplace', cause: 'open', path: '/a.recut' });
    expect(r1.state.kind).toBe('replacing');
    const r2 = nextProjectSession(r1.state, { type: 'requestReplace', cause: 'new' });
    expect(r2.state).toBe(r1.state);
    expect(r2.effects).toEqual([{ kind: 'rejectReplace', cause: 'new', reason: 'busy' }]);
    const r3 = nextProjectSession(r1.state, { type: 'replaceFinished' });
    expect(r3.state).toEqual({ kind: 'ready' });
  });

  it('queued saveProject drops instead of writing a newly created project into the old file', async () => {
    const saved: Array<{ path: string; projectName: string }> = [];
    let releaseFirst!: () => void;
    let calls = 0;
    const prevWin = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      recut: {
        saveProjectJson: async (p: string, json: string) => {
          calls++;
          const parsed = JSON.parse(json) as Project;
          saved.push({ path: p, projectName: parsed.name });
          if (calls === 1) await new Promise<void>((r) => { releaseFirst = r; });
          return { ok: true as const, path: p };
        },
      },
    };
    try {
      useStore.getState().newProject('Project A');
      useStore.setState({ projectPath: '/tmp/a.recut', dirty: true });
      const p1 = saveProject('/tmp/a.recut');
      const p2 = saveProject('/tmp/a.recut');
      // Yield so p1 starts writing, then switch to a brand-new Project B before p1 completes.
      await new Promise((r) => setTimeout(r, 10));
      useStore.getState().newProject('Project B');
      releaseFirst();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(false);
      expect(saved).toEqual([{ path: '/tmp/a.recut', projectName: 'Project A' }]);
      expect(useStore.getState().project.name).toBe('Project B');
      expect(useStore.getState().projectPath).toBeNull();
    } finally {
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  });
});

describe('#179 section 2: editSession & store transaction invariants', () => {
  beforeEach(() => { useStore.getState().newProject('TxTest'); });

  it('tracks explicit owner tokens and ignores mismatched commit/cancel', () => {
    const base = useStore.getState().project;
    const ownerA = Symbol('A');
    const ownerB = Symbol('B');
    const s1 = nextEditSession(IDLE_EDIT_SESSION, { type: 'touch', owner: ownerA, base });
    expect(s1.session.kind).toBe('open');
    const ignored = nextEditSession(s1.session, { type: 'cancel', owner: ownerB });
    expect(ignored.session).toBe(s1.session);
    expect(ignored.action).toEqual({ kind: 'none' });
    const cancelled = nextEditSession(s1.session, { type: 'cancel', owner: ownerA });
    expect(cancelled.session).toEqual(IDLE_EDIT_SESSION);
    expect(cancelled.action).toEqual({ kind: 'restoreBase', base });
    expect(DEFAULT_EDIT_OWNER).toBeTypeOf('symbol');
  });

  it('flushes an open transaction before an external commit so undo history stays in order', () => {
    const st = useStore.getState();
    st.updateTransient((d) => { d.name = 'TransientName'; });
    st.renameProject('CommittedName');
    expect(useStore.getState().transaction).toBeNull();
    expect(useStore.getState().project.name).toBe('CommittedName');
    // First undo returns to TransientName; second undo returns to TxTest (never out of order!).
    expect(useStore.getState().undo()).toBe(true);
    expect(useStore.getState().project.name).toBe('TransientName');
    expect(useStore.getState().undo()).toBe(true);
    expect(useStore.getState().project.name).toBe('TxTest');
  });

  it('cancelTransaction preserves background job mirrors (proxy ready) arrived mid-drag', () => {
    const st = useStore.getState();
    const m = createMediaItem('/tmp/a.mp4', 'a.mp4');
    st.addMedia([m]);
    st.beginTransaction();
    st.updateTransient((d) => { d.name = 'Dragged'; });
    // Proxy finishes during the drag:
    st.setProxy(m.id, { status: 'ready', path: '/cache/a.mp4', height: 540 });
    st.cancelTransaction();
    expect(useStore.getState().project.name).toBe('TxTest');
    expect(useStore.getState().project.media[m.id].proxy.status).toBe('ready');
  });
});

describe('#179 section 3: transcriptSelection by cue id', () => {
  const cues = [cue('c1', 0, 2), cue('c2', 2, 4), cue('c3', 4, 6)];

  it('resolves spans by cue id and returns null safely when an endpoint cue is deleted', () => {
    let sel = nextTranscriptSelection(EMPTY_TRANSCRIPT_SELECTION, cues, { type: 'click', cueId: 'c1', shift: false });
    sel = nextTranscriptSelection(sel, cues, { type: 'click', cueId: 'c3', shift: true });
    expect(resolveSpan(cues, sel)).toEqual({ startIndex: 0, endIndex: 2, start: 0, end: 6, count: 3 });
    expect(resolveAnchorIndex(cues, sel)).toBe(0);
    // Delete c3 from another panel:
    const shrunk = cues.slice(0, 2);
    expect(resolveSpan(shrunk, sel)).toBeNull();
    expect(resolveAnchorIndex(shrunk, sel)).toBe(0);
  });
});

describe('#179 section 9: fieldStep', () => {
  it('Escape transitions to closing/cancel so subsequent blur does not commit', () => {
    const s1 = fieldStep(DISPLAY_FIELD, { type: 'startEdit', initialText: 'old' });
    const s2 = fieldStep(s1.state, { type: 'input', text: 'typed' });
    const s3 = fieldStep(s2.state, { type: 'escape' });
    expect(s3.state).toEqual({ kind: 'closing', outcome: 'cancel' });
    expect(s3.effects).toEqual([{ kind: 'cancel' }, { kind: 'preventDefault' }]);
    const s4 = fieldStep(s3.state, { type: 'blur', valid: true });
    expect(s4.state).toEqual(DISPLAY_FIELD);
    expect(s4.effects).toEqual([]);
  });

  it('invalid Enter prevents default and stays editing; blur from invalid cancels cleanly', () => {
    const s1 = fieldStep(DISPLAY_FIELD, { type: 'startEdit', initialText: '00:00:01:00' });
    const s2 = fieldStep(s1.state, { type: 'input', text: 'abc' });
    const s3 = fieldStep(s2.state, { type: 'enter', valid: false, error: 'Bad timecode' });
    expect(s3.state.kind).toBe('editing');
    expect(s3.effects).toEqual([{ kind: 'preventDefault' }]);
    const s4 = fieldStep(s3.state, { type: 'blur', valid: false });
    expect(s4.state).toEqual(DISPLAY_FIELD);
    expect(s4.effects).toEqual([{ kind: 'cancel' }]);
  });
});

describe('#179 section 13: pointerGesture', () => {
  it('aborts on pointercancel, lostCapture, buttons===0, escape, and unmount', () => {
    const armed = nextGesture(IDLE_GESTURE, { type: 'down', pointerId: 1, x: 10, y: 10 });
    expect(armed.state.kind).toBe('armed');
    const dragging = nextGesture(armed.state, { type: 'move', pointerId: 1, x: 20, y: 10, buttons: 1 });
    expect(dragging.state.kind).toBe('dragging');
    expect(dragging.effect).toBe('startDrag');

    for (const ev of [
      { type: 'cancel' as const },
      { type: 'lostCapture' as const },
      { type: 'escape' as const },
      { type: 'unmount' as const },
      { type: 'move' as const, pointerId: 1, x: 25, y: 10, buttons: 0 },
    ]) {
      const res = nextGesture(dragging.state, ev);
      expect(res.state).toEqual({ kind: 'ended', outcome: 'abort' });
      expect(res.effect).toBe('abort');
    }
    const up = nextGesture(dragging.state, { type: 'up', pointerId: 1 });
    expect(up.state).toEqual({ kind: 'ended', outcome: 'commit' });
    expect(up.effect).toBe('commit');
  });
});

describe('#179 section 14: reconcileEdit & deriveKeyboardContext', () => {
  it('clears editing id when row disappears and derives keyboard context', () => {
    expect(reconcileEdit('a', ['a', 'b'])).toBe('a');
    expect(reconcileEdit('c', ['a', 'b'])).toBeNull();
    expect(reconcileEdit(null, ['a'])).toBeNull();
    expect(deriveKeyboardContext({ timelineFocus: false, activeTransportId: 'source' })).toBe('source');
    expect(deriveKeyboardContext({ timelineFocus: true, activeTransportId: 'source' })).toBe('program');
  });
});
