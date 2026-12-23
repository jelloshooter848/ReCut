/**
 * Sidecar subtitle auto-pickup from `subs/` and `Subs/` beside imported videos (#98).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g.window) g.window = globalThis;
  (g.window as Record<string, unknown>).recut = undefined;
});

import type { MediaProbe } from '../../shared/model';
import { resetStore, useStore } from '../../src/state/store';
import { importMedia } from '../../src/state/mediaActions';

type DirEntry = { name: string; path: string; isDirectory: boolean; size: number };

const SAMPLE_SRT = '1\n00:00:00,000 --> 00:00:01,500\nHello world\n';
const w = window as unknown as { recut: unknown };

function fakeProbe(): MediaProbe {
  return {
    container: 'mp4', duration: 10, size: 1000, startTime: 0, browserPlayable: true,
    video: { index: 0, codec: 'h264', width: 1920, height: 1080, fps: { num: 24, den: 1 }, avgFps: { num: 24, den: 1 }, isVfr: false },
    audio: [{ index: 1, codec: 'aac', channels: 2, layout: 'stereo', sampleRate: 48000 }],
    subtitles: [],
  };
}

function installFs(dirs: Record<string, DirEntry[]>, files: Record<string, string>) {
  const listDirCalls: string[] = [];
  w.recut = {
    probe: vi.fn(async () => fakeProbe()),
    stat: vi.fn(async (p: string) => ({ exists: p in files, isFile: p in files, size: files[p]?.length ?? 0 })),
    listDir: vi.fn(async (dir: string) => {
      listDirCalls.push(dir);
      if (!(dir in dirs)) throw Object.assign(new Error(`ENOENT: ${dir}`), { code: 'ENOENT' });
      return dirs[dir];
    }),
    readText: vi.fn(async (p: string) => {
      if (!(p in files)) throw new Error(`ENOENT: ${p}`);
      return files[p];
    }),
  };
  return { listDirCalls };
}

beforeEach(() => { resetStore(); });
afterEach(() => { w.recut = undefined; });

describe('sidecar subtitle pickup from subs/ and Subs/ (#98)', () => {
  it('picks up matching sidecars from both the video folder and subs/', async () => {
    const dir = '/videos/show';
    const subDir = '/videos/show/subs';
    const video = `${dir}/Episode 01.mp4`;
    const rootSrt = `${dir}/Episode 01.srt`;
    const subFr = `${subDir}/Episode 01.fr.srt`;
    const subEs = `${subDir}/Episode 01.es.vtt`;
    const unrelated = `${subDir}/Episode 02.srt`;

    const { listDirCalls } = installFs(
      {
        [dir]: [
          { name: 'subs', path: subDir, isDirectory: true, size: 0 },
          { name: 'Episode 01.mp4', path: video, isDirectory: false, size: 1000 },
          { name: 'Episode 01.srt', path: rootSrt, isDirectory: false, size: 40 },
        ],
        [subDir]: [
          { name: 'Episode 01.fr.srt', path: subFr, isDirectory: false, size: 40 },
          { name: 'Episode 01.es.vtt', path: subEs, isDirectory: false, size: 40 },
          { name: 'Episode 02.srt', path: unrelated, isDirectory: false, size: 40 },
        ],
      },
      {
        [rootSrt]: SAMPLE_SRT,
        [subFr]: SAMPLE_SRT,
        [subEs]: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHola\n',
        [unrelated]: SAMPLE_SRT,
      },
    );

    const report = await importMedia([video]);
    expect(report.added).toHaveLength(1);
    expect(report.sidecarsUsed.sort()).toEqual([subEs, subFr, rootSrt].sort());
    // Only queries the on-disk `subs` folder (never double-lists `Subs` on case-insensitive volumes).
    expect(listDirCalls).toEqual([dir, subDir]);

    const st = useStore.getState();
    const m = st.project.media[report.added[0]];
    const langs = m.subtitleTrackIds.map((id) => st.project.subtitleTracks[id]?.language).sort();
    expect(langs).toEqual(['es', 'fr', 'und']);
  });

  it('uses Windows backslashes when joining Subs/ on Windows paths', async () => {
    const dir = 'C:\\Videos\\Show';
    const subDir = 'C:\\Videos\\Show\\Subs';
    const video = `${dir}\\Film (2020).mkv`;
    const subSrt = `${subDir}\\Film (2020).en.srt`;

    const { listDirCalls } = installFs(
      {
        [dir]: [
          { name: 'Subs', path: subDir, isDirectory: true, size: 0 },
          { name: 'Film (2020).mkv', path: video, isDirectory: false, size: 1000 },
        ],
        [subDir]: [
          { name: 'Film (2020).en.srt', path: subSrt, isDirectory: false, size: 40 },
        ],
      },
      { [subSrt]: SAMPLE_SRT },
    );

    const report = await importMedia([video]);
    expect(listDirCalls).toEqual([dir, subDir]);
    expect(report.sidecarsUsed).toEqual([subSrt]);
  });

  it('searches both subs/ and Subs/ on case-sensitive file systems without duplicating files', async () => {
    const dir = '/mnt/linux/show';
    const subsLower = '/mnt/linux/show/subs';
    const subsUpper = '/mnt/linux/show/Subs';
    const video = `${dir}/Movie.mp4`;
    const enSrt = `${subsLower}/Movie.en.srt`;
    const deSrt = `${subsUpper}/Movie.de.srt`;

    installFs(
      {
        [dir]: [
          { name: 'subs', path: subsLower, isDirectory: true, size: 0 },
          { name: 'Subs', path: subsUpper, isDirectory: true, size: 0 },
          { name: 'Movie.mp4', path: video, isDirectory: false, size: 1000 },
        ],
        [subsLower]: [{ name: 'Movie.en.srt', path: enSrt, isDirectory: false, size: 40 }],
        [subsUpper]: [{ name: 'Movie.de.srt', path: deSrt, isDirectory: false, size: 40 }],
      },
      { [enSrt]: SAMPLE_SRT, [deSrt]: SAMPLE_SRT },
    );

    const report = await importMedia([video, enSrt]);
    expect(report.sidecarsUsed.sort()).toEqual([deSrt, enSrt].sort());
    const m = useStore.getState().project.media[report.added[0]];
    expect(m.subtitleTrackIds).toHaveLength(2);
  });

  it('handles a missing or unreadable subs/ folder without failing the import', async () => {
    const dir = '/videos/plain';
    const video = `${dir}/Clip.mp4`;

    installFs(
      {
        [dir]: [
          { name: 'subs', path: `${dir}/subs`, isDirectory: true, size: 0 },
          { name: 'Clip.mp4', path: video, isDirectory: false, size: 1000 },
        ],
        // `/videos/plain/subs` intentionally missing so listDir throws ENOENT
      },
      {},
    );

    const report = await importMedia([video]);
    expect(report.added).toHaveLength(1);
    expect(report.sidecarsUsed).toEqual([]);
  });
});
