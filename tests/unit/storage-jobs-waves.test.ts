import { describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cacheStats, clearCacheDir, setCacheDir } from '../../electron/media/cache';
import { formatDiskSpaceError, isDiskFullError, freeBytesForPath } from '../../electron/fsSpace';
import { freeSpaceChecks } from '../../src/panels/export/settings';
import { JobQueue } from '../../electron/jobs/jobQueue';
import { WaveformCache } from '../../src/playback/thumbnails';
import { useStore } from '../../src/state/store';
import { useJobsStore } from '../../src/app/jobsStore';

describe('storage, export space, slim job snapshots, waveforms (#182, #186, #187, #188)', () => {
  describe('cache stats and clear (#182)', () => {
    it('reports per-subfolder sizes, refuses clearing while jobs run, and clears when idle', async () => {
      const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'recut-cache-test-'));
      try {
        setCacheDir(root);
        await fsp.mkdir(path.join(root, 'proxies'), { recursive: true });
        await fsp.mkdir(path.join(root, 'thumbs'), { recursive: true });
        await fsp.writeFile(path.join(root, 'proxies', 'a.mp4'), Buffer.alloc(4096));
        await fsp.writeFile(path.join(root, 'thumbs', 'b.jpg'), Buffer.alloc(1024));

        const stats = await cacheStats();
        expect(stats.totalBytes).toBe(5120);
        expect(stats.subdirs.find((s) => s.subdir === 'proxies')?.bytes).toBe(4096);
        expect(stats.subdirs.find((s) => s.subdir === 'thumbs')?.bytes).toBe(1024);

        const refused = await clearCacheDir(() => true);
        expect(refused.ok).toBe(false);

        const cleared = await clearCacheDir(() => false);
        expect(cleared.ok).toBe(true);
        if (cleared.ok) expect(cleared.freedBytes).toBe(5120);

        const after = await cacheStats();
        expect(after.totalBytes).toBe(0);
      } finally {
        await fsp.rm(root, { recursive: true, force: true });
      }
    });
  });

  describe('export free space checks and disk-full message mapping (#186)', () => {
    it('warns when output drive or separate temp drive lacks space', () => {
      const lowOut = freeSpaceChecks(2_000_000_000, {
        outputDir: '/out',
        outputFreeBytes: 500_000_000,
        tempDir: '/tmp',
        tempFreeBytes: 5_000_000_000,
        sameVolume: false,
      });
      expect(lowOut).toHaveLength(1);
      expect(lowOut[0].level).toBe('warning');
      expect(lowOut[0].text).toContain('Low disk space on the output drive');

      const lowTmp = freeSpaceChecks(100_000_000, {
        outputDir: '/out',
        outputFreeBytes: 10_000_000_000,
        tempDir: '/tmp',
        tempFreeBytes: 32_000_000,
        sameVolume: false,
      });
      expect(lowTmp).toHaveLength(1);
      expect(lowTmp[0].text).toContain('system temp folder');

      const ok = freeSpaceChecks(100_000_000, {
        outputDir: '/out',
        outputFreeBytes: 10_000_000_000,
        tempDir: '/tmp',
        tempFreeBytes: 10_000_000_000,
        sameVolume: true,
      });
      expect(ok).toHaveLength(0);
    });

    it('maps ENOSPC and FFmpeg disk-full stderr into plain messages and reads real free bytes', async () => {
      expect(isDiskFullError(new Error('av_interleaved_write_frame(): No space left on device'))).toBe(true);
      expect(isDiskFullError(Object.assign(new Error('write'), { code: 'ENOSPC' }))).toBe(true);
      expect(isDiskFullError(new Error('Invalid data found when processing input'))).toBe(false);

      const expMsg = formatDiskSpaceError('ffmpeg exited with code 1:\nav_interleaved_write_frame(): No space left on device', 'export');
      expect(expMsg).toContain('Not enough free disk space to finish the export');
      const proxyMsg = formatDiskSpaceError('ENOSPC: no space left on device', 'proxy');
      expect(proxyMsg).toContain('Not enough free disk space to build the proxy');

      const free = await freeBytesForPath(os.tmpdir());
      expect(free === null || free >= 0).toBe(true);
    });
  });

  describe('slim job snapshots and finished-job cap (#187)', () => {
    it('delivers large results once and keeps subsequent snapshots small, capping finished jobs', async () => {
      const q = new JobQueue({ throttleMs: 0, maxFinishedJobs: 5 });
      const bigTranscript = {
        cues: Array.from({ length: 1200 }, (_, i) => ({
          start: i * 1.5,
          end: i * 1.5 + 1.2,
          text: `Word sequence number ${i} with dialogue text`,
          words: [{ start: i * 1.5, end: i * 1.5 + 0.5, text: 'Word' }],
        })),
      };
      const snapshots: unknown[][] = [];
      q.subscribe((jobs) => snapshots.push(jobs));

      const job = q.add({
        kind: 'transcribe',
        title: 'Transcribe Movie',
        run: async () => bigTranscript,
      });
      await q.waitFor(job.id);
      q.flush();

      // Measure first terminal snapshot vs subsequent broadcast snapshot while another job runs
      const firstTerminal = snapshots.find((s) => (s as { id: string; status: string }[]).some((j) => j.id === job.id && j.status === 'done'));
      expect(firstTerminal).toBeTruthy();
      const firstBytes = Buffer.byteLength(JSON.stringify(firstTerminal), 'utf8');

      // Trigger another snapshot
      const job2 = q.add({ kind: 'export', title: 'Export', run: async () => ({ outputPath: '/tmp/out.mp4' }) });
      await q.waitFor(job2.id);
      q.flush();

      const laterSnapshot = q.broadcastSnapshot();
      const laterBytes = Buffer.byteLength(JSON.stringify(laterSnapshot), 'utf8');
      // Subsequent snapshot drops the huge transcript payload (>95% smaller)
      expect(firstBytes).toBeGreaterThan(100_000);
      expect(laterBytes).toBeLessThan(2_000);
      expect(laterSnapshot.find((j) => j.id === job.id)?.result).toBeUndefined();
      expect(laterSnapshot.find((j) => j.id === job.id)?.resultOmitted).toBe(true);
      // Full result still retrievable on demand via getResult(id)
      expect(q.getResult(job.id)).toEqual(bigTranscript);

      // Cap finished jobs at maxFinishedJobs = 5
      for (let i = 0; i < 8; i++) {
        const j = q.add({ kind: 'probe', title: `Probe ${i}`, run: async () => ({ ok: true }) });
        await q.waitFor(j.id);
      }
      expect(q.list().length).toBeLessThanOrEqual(5);
    });

    it('listSlim is non-mutating and jobsStore preserves export/collect display summaries across slim snapshots', async () => {
      const q = new JobQueue({ throttleMs: 0 });
      const exp = q.add({
        kind: 'export',
        title: 'Export Movie',
        run: async () => ({ outputPath: '/out/a.mp4', outputPaths: ['/out/a.mp4'], sidecarPath: '/out/a.srt', warnings: ['short handle'] }),
      });
      await q.waitFor(exp.id);
      // listSlim before first broadcast must NOT flip resultDelivered
      expect(q.listSlim().find((j) => j.id === exp.id)?.result).toBeDefined();
      expect(q.broadcastSnapshot().find((j) => j.id === exp.id)?.result).toBeDefined();
      // Subsequent listSlim and broadcastSnapshot omit the payload
      expect(q.listSlim().find((j) => j.id === exp.id)?.resultOmitted).toBe(true);

      const collectRes = { folder: '/dest/Proj', projectFile: '/dest/Proj/Proj.recut', files: 3, bytes: 1024, missing: [] };
      useJobsStore.getState().setJobs([
        { id: 'e1', kind: 'export', title: 'Export', status: 'done', progress: 1, result: { outputPath: '/out/a.mp4', outputPaths: ['/out/a.mp4'], sidecarPath: '/out/a.srt', warnings: ['w1'] } },
        { id: 'c1', kind: 'collect', title: 'Collect', status: 'done', progress: 1, result: collectRes },
      ]);
      // Next slim snapshot omits result on both
      useJobsStore.getState().setJobs([
        { id: 'e1', kind: 'export', title: 'Export', status: 'done', progress: 1, resultOmitted: true },
        { id: 'c1', kind: 'collect', title: 'Collect', status: 'done', progress: 1, resultOmitted: true },
      ]);
      const storedExport = useJobsStore.getState().jobs.find((j) => j.id === 'e1')?.result as { sidecarPath?: string; warnings?: string[] };
      const storedCollect = useJobsStore.getState().jobs.find((j) => j.id === 'c1')?.result;
      expect(storedExport).toMatchObject({ outputPath: '/out/a.mp4', sidecarPath: '/out/a.srt', warnings: ['w1'] });
      expect(storedCollect).toEqual(collectRes);
    });
  });

  describe('waveform failure memory and status tracking (#188)', () => {
    it('caches failed waveform decodes for the session and updates waveformStatus', async () => {
      useStore.getState().newProject();
      const mediaId = 'med-bad';
      useStore.getState().addMedia([{
        id: mediaId, name: 'bad.mkv', path: '/tmp/bad.mkv', kind: 'video', category: 'Other',
        identity: {}, binId: null, offline: false,
        proxy: { status: 'none' }, detectedScenes: [], subtitleTrackIds: [], tags: [], notes: '', addedAt: Date.now(),
      }]);
      const waveformSpy = vi.fn().mockRejectedValue(new Error('unreadable audio'));
      const prevWindow = (globalThis as unknown as { window?: unknown }).window;
      (globalThis as unknown as { window: unknown }).window = { recut: { waveform: waveformSpy } };
      try {
        const cache = new WaveformCache();
        const r1 = await cache.get('/tmp/bad.mkv', mediaId);
        const r2 = await cache.get('/tmp/bad.mkv', mediaId);
        expect(r1).toBeNull();
        expect(r2).toBeNull();
        // Decoded only once per session
        expect(waveformSpy).toHaveBeenCalledTimes(1);
        expect(useStore.getState().project.media[mediaId].waveformStatus).toBe('failed');
      } finally {
        if (prevWindow === undefined) delete (globalThis as unknown as { window?: unknown }).window;
        else (globalThis as unknown as { window: unknown }).window = prevWindow;
      }
    });
  });
});
