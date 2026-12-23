import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AUTOSAVE_BACKOFF_MS,
  HEALTHY_AUTOSAVE,
  canRetryAutosave,
  onAutosaveFailure,
  onAutosaveSuccess,
} from '../../src/app/autosaveHealth';
import { createLogger, formatDiagnostics } from '../../electron/logger';
import {
  listDatedBackups,
  selectBackupsToKeep,
  writeDatedBackup,
} from '../../electron/project/backups';

describe('reliability (#180, #183, #189)', () => {
  describe('autosave health and backoff (#180)', () => {
    it('warns only on the first failure of a streak and backs off exponentially', () => {
      let state = HEALTHY_AUTOSAVE;
      expect(canRetryAutosave(state, 1000)).toBe(true);

      const f1 = onAutosaveFailure(state, 'ENOSPC', 1000);
      expect(f1.shouldWarn).toBe(true);
      expect(f1.retryDelayMs).toBe(AUTOSAVE_BACKOFF_MS[0]);
      state = f1.state;
      expect(canRetryAutosave(state, 1000 + AUTOSAVE_BACKOFF_MS[0] - 1)).toBe(false);
      expect(canRetryAutosave(state, 1000 + AUTOSAVE_BACKOFF_MS[0])).toBe(true);

      const f2 = onAutosaveFailure(state, 'ENOSPC', 20_000);
      expect(f2.shouldWarn).toBe(false);
      expect(f2.retryDelayMs).toBe(AUTOSAVE_BACKOFF_MS[1]);
      state = f2.state;

      // Subsequent failures cap at the maximum backoff
      for (let i = 0; i < 6; i++) {
        const fi = onAutosaveFailure(state, 'ENOSPC', 100_000 + i * 1000);
        expect(fi.shouldWarn).toBe(false);
        state = fi.state;
      }
      expect(state.nextRetryAt - (100_000 + 5000)).toBe(AUTOSAVE_BACKOFF_MS[AUTOSAVE_BACKOFF_MS.length - 1]);

      const ok = onAutosaveSuccess(state);
      expect(ok.recovered).toBe(true);
      expect(ok.state).toEqual(HEALTHY_AUTOSAVE);

      const ok2 = onAutosaveSuccess(ok.state);
      expect(ok2.recovered).toBe(false);
    });
  });

  describe('rotating local logger and diagnostics (#183)', () => {
    it('writes, rotates within maxFiles, and formats diagnostics', async () => {
      const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'recut-log-'));
      try {
        const logger = createLogger(dir, { maxBytes: 220, maxFiles: 2, ringSize: 5 });
        for (let i = 0; i < 12; i++) {
          logger.log('warn', 'test', `entry-${i} ${'x'.repeat(40)}`);
        }
        expect(fs.existsSync(path.join(dir, 'recut.log'))).toBe(true);
        expect(fs.existsSync(path.join(dir, 'recut.1.log'))).toBe(true);
        expect(fs.existsSync(path.join(dir, 'recut.2.log'))).toBe(true);
        expect(fs.existsSync(path.join(dir, 'recut.3.log'))).toBe(false);

        const recent = logger.recent(10);
        expect(recent).toHaveLength(5);
        expect(recent[4]).toContain('entry-11');

        const diag = formatDiagnostics({
          appName: 'ReCut',
          appVersion: '0.9.0',
          platform: 'darwin',
          arch: 'arm64',
          osRelease: '24.0.0',
          electronVersion: '33.0.0',
          nodeVersion: '20.0.0',
          ffmpegVersion: '8.1.3',
          logFile: logger.file,
          recentLines: recent,
        });
        expect(diag).toContain('ReCut 0.9.0');
        expect(diag).toContain('FFmpeg: 8.1.3');
        expect(diag).toContain('entry-11');
      } finally {
        await fsp.rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('dated project backups (#189)', () => {
    it('keeps recent saves and thins older saves by hour/day/week with a cap', () => {
      const now = Date.UTC(2026, 6, 20, 12, 0, 0);
      const min = 60_000;
      const hr = 60 * min;
      const day = 24 * hr;
      const entries = [
        // 8 saves inside the last hour -> keep 6 newest
        ...Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, savedAt: now - (i + 1) * 5 * min })),
        // 3 saves in the same older hour -> keep 1 newest
        { id: 'h1a', savedAt: now - 3 * hr - 10 * min },
        { id: 'h1b', savedAt: now - 3 * hr - 20 * min },
        { id: 'h1c', savedAt: now - 3 * hr - 30 * min },
        // 2 saves in the same day 2 days ago -> keep 1 newest
        { id: 'd2a', savedAt: now - 2 * day - hr },
        { id: 'd2b', savedAt: now - 2 * day - 2 * hr },
        // 2 saves in the same week 14 days ago -> keep 1 newest
        { id: 'w2a', savedAt: now - 14 * day - hr },
        { id: 'w2b', savedAt: now - 14 * day - 2 * hr },
      ];
      const { keep, remove } = selectBackupsToKeep(entries, now, { maxPerProject: 20 });
      const keptIds = new Set(keep.map((e) => e.id));
      expect(keptIds.has('m0')).toBe(true);
      expect(keptIds.has('m5')).toBe(true);
      expect(keptIds.has('m6')).toBe(false);
      expect(keptIds.has('m7')).toBe(false);
      expect(keptIds.has('h1a')).toBe(true);
      expect(keptIds.has('h1b')).toBe(false);
      expect(keptIds.has('d2a')).toBe(true);
      expect(keptIds.has('d2b')).toBe(false);
      expect(keptIds.has('w2a')).toBe(true);
      expect(keptIds.has('w2b')).toBe(false);
      expect(keep.length + remove.length).toBe(entries.length);

      // Cap eviction: when more backups survive age-thinning than maxPerProject, the oldest are evicted.
      const manyDays = Array.from({ length: 12 }, (_, i) => ({ id: `day-${i}`, savedAt: now - (i + 2) * day }));
      const capped = selectBackupsToKeep(manyDays, now, { maxPerProject: 5 });
      expect(capped.keep).toHaveLength(5);
      expect(capped.remove).toHaveLength(7);
      expect(capped.keep.map((e) => e.id)).toEqual(['day-0', 'day-1', 'day-2', 'day-3', 'day-4']);
    });

    it('writes dated backups outside the project folder and lists newest first', async () => {
      const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'recut-bak-'));
      try {
        const userData = path.join(root, 'userData');
        const src = path.join(root, 'MyEdit.recut');
        await fsp.writeFile(src, '{"version":1,"id":"proj-1","name":"My Edit"}', 'utf8');

        const t1 = Date.UTC(2026, 6, 20, 10, 0, 0);
        const t2 = Date.UTC(2026, 6, 20, 10, 5, 0);
        const p1 = await writeDatedBackup(userData, 'proj-1', 'My Edit', src, { now: t1 });
        const p2 = await writeDatedBackup(userData, 'proj-1', 'My Edit', src, { now: t2 });
        expect(p1).toBeTruthy();
        expect(p2).toBeTruthy();
        expect(p1).not.toBe(p2);

        const list = await listDatedBackups(userData, 'proj-1');
        expect(list).toHaveLength(2);
        expect(list[0].savedAt).toBe(t2);
        expect(list[1].savedAt).toBe(t1);
        expect(list[0].projectName).toBe('My Edit');
      } finally {
        await fsp.rm(root, { recursive: true, force: true });
      }
    });
  });
});
