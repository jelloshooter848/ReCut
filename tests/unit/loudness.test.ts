import { describe, expect, it } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildLoudnormApplyFilter,
  clipGainForLoudness,
  parseEbur128Summary,
  parseLoudnormJson,
} from '../../shared/loudness';
import { runFfmpeg, getFfmpegPath } from '../../electron/media/ffmpeg';
import { setCacheDir } from '../../electron/media/cache';
import { measureLoudness, startLoudnessJob } from '../../electron/media/loudness';
import { JobQueue } from '../../electron/jobs/jobQueue';
import { runExport } from '../../electron/export/exporter';
import { useStore } from '../../src/state/store';
import { createSequence } from '../../shared/project';
import { makeClip } from '../../shared/timeline';
import type { MediaItem, Sequence } from '../../shared/model';
import { probeMedia } from '../../electron/media/probe';

const hasFfmpeg = Boolean(getFfmpegPath());

describe('Normalize Loudness (#190)', () => {
  describe('pure parsers and gain calculations', () => {
    it('parses FFmpeg ebur128 summary output and silent -inf output', () => {
      const sample = `
[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -23.4 LUFS
    Threshold: -33.5 LUFS

  Loudness range:
    LRA:         6.2 LU
    Threshold: -43.5 LUFS

  True peak:
    Peak:       -2.1 dBFS
`;
      const m = parseEbur128Summary(sample);
      expect(m).toEqual({ integratedLufs: -23.4, lra: 6.2, peakDbfs: -2.1, silent: false });

      const silent = parseEbur128Summary('Summary:\n  I: -inf LUFS\n');
      expect(silent?.silent).toBe(true);
      expect(silent?.integratedLufs).toBe(-Infinity);
    });

    it('computes clamped clip gain delta and rejects silence', () => {
      expect(clipGainForLoudness(-24.2, -16)).toBe(8.2);
      expect(clipGainForLoudness(-10, -16)).toBe(-6);
      expect(clipGainForLoudness(-55, -16)).toBe(24); // clamped to +24 dB
      expect(clipGainForLoudness(-Infinity, -16)).toBeNull();
    });

    it('parses loudnorm pass-1 JSON and formats linear pass-2 filter', () => {
      const stderr = `
[Parsed_loudnorm_0 @ 0x1] {
  "input_i" : "-27.61",
  "input_tp" : "-12.04",
  "input_lra" : "0.00",
  "input_thresh" : "-37.61",
  "output_i" : "-16.00",
  "output_tp" : "-1.50",
  "output_lra" : "0.00",
  "output_thresh" : "-26.00",
  "normalization_type" : "linear",
  "target_offset" : "0.00"
}`;
      const stats = parseLoudnormJson(stderr);
      expect(stats).not.toBeNull();
      const filter = buildLoudnormApplyFilter(-16, stats!);
      expect(filter).toContain('loudnorm=I=-16:TP=-1.5:LRA=11');
      expect(filter).toContain('measured_I=-27.61');
      expect(filter).toContain('linear=true');
    });
  });

  describe('store batching (single undo step)', () => {
    it('sets multiple clips gain in one undo step', () => {
      useStore.getState().newProject();
      const seqId = useStore.getState().project.activeSequenceId!;
      const mediaId = 'm-loud';
      useStore.getState().addMedia([{
        id: mediaId, name: 'clip.wav', path: '/tmp/clip.wav', kind: 'audio', category: 'Other',
        identity: {}, binId: null, offline: false,
        proxy: { status: 'none' }, detectedScenes: [], subtitleTrackIds: [], tags: [], notes: '', addedAt: Date.now(),
      }]);
      const seq = useStore.getState().project.sequences[seqId];
      const trackId = seq.audioTracks[0].id;
      const c1 = makeClip({ mediaId, kind: 'audio', name: 'c1', duration: 48, sourceIn: 0 }, 0);
      const c2 = makeClip({ mediaId, kind: 'audio', name: 'c2', duration: 48, sourceIn: 0 }, 48);
      useStore.getState().placeClipsAction(seqId, [{ trackId, clip: c1 }, { trackId, clip: c2 }], 'overwrite');

      const historyBefore = useStore.getState().history.past.length;
      useStore.getState().setClipsGain(seqId, { [c1.id]: 6.5, [c2.id]: -3.2 }, 'Normalize loudness (-16 LUFS)');
      expect(useStore.getState().history.past.length).toBe(historyBefore + 1);
      const after = useStore.getState().project.sequences[seqId].audioTracks[0].clips;
      expect(after.find((c) => c.id === c1.id)?.audio.gain).toBe(6.5);
      expect(after.find((c) => c.id === c2.id)?.audio.gain).toBe(-3.2);

      // Single undo restores both clips
      useStore.getState().undo();
      const undone = useStore.getState().project.sequences[seqId].audioTracks[0].clips;
      expect(undone.find((c) => c.id === c1.id)?.audio.gain).toBe(0);
      expect(undone.find((c) => c.id === c2.id)?.audio.gain).toBe(0);
    });
  });

  describe.skipIf(!hasFfmpeg)('FFmpeg ebur128 measurement, caching, and two-pass loudnorm export', () => {
    it('measures loudness via JobQueue, caches result, and normalizes export via two-pass loudnorm', async () => {
      const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'recut-loudness-'));
      try {
        setCacheDir(path.join(root, 'cache'));
        const quietWav = path.join(root, 'quiet.wav');
        // Generate 3s of quiet 1 kHz sine (FFmpeg sine defaults to -18 dBFS, so -8 dB -> ~ -29 LUFS)
        await runFfmpeg([
          '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=3',
          '-af', 'volume=-8dB',
          '-ac', '2', '-c:a', 'pcm_s16le', quietWav,
        ]).promise;

        const q = new JobQueue({ throttleMs: 0 });
        const job1 = await startLoudnessJob(q, { mediaId: 'm1', path: quietWav, name: 'quiet.wav' });
        const done1 = await q.waitFor(job1.id);
        expect(done1.status).toBe('done');
        const r1 = done1.result as { integratedLufs: number; cached: boolean; silent?: boolean };
        expect(r1.silent).toBe(false);
        expect(r1.cached).toBe(false);
        expect(r1.integratedLufs).toBeLessThan(-24);
        expect(r1.integratedLufs).toBeGreaterThan(-36);

        // Second measurement hits disk cache
        const r2 = await measureLoudness({ mediaId: 'm1', path: quietWav });
        expect(r2.cached).toBe(true);
        expect(r2.integratedLufs).toBeCloseTo(r1.integratedLufs, 1);

        // Two-pass loudnorm export to WAV targeting -16 LUFS
        const probe = await probeMedia(quietWav);
        const seq: Sequence = createSequence('Loudness Test', { num: 24, den: 1 }, 1280, 720);
        seq.audioTracks[0].clips.push(makeClip({
          mediaId: 'm1', kind: 'audio', name: 'quiet.wav',
          duration: 72, sourceIn: 0,
        }, 0));
        const media: Record<string, MediaItem> = {
          m1: {
            id: 'm1', name: 'quiet.wav', path: quietWav, kind: 'audio', category: 'Other',
            identity: {}, binId: null, offline: false, probe,
            proxy: { status: 'none' }, detectedScenes: [], subtitleTrackIds: [], tags: [], notes: '', addedAt: Date.now(),
          },
        };
        const outDir = path.join(root, 'out');
        await fsp.mkdir(outDir, { recursive: true });
        const exp = await runExport({
          sequence: seq,
          media,
          settings: {
            outputDir: outDir,
            fileName: 'normalized.wav',
            container: 'wav',
            width: 1280,
            height: 720,
            fps: { num: 24, den: 1 },
            videoCodec: 'libx264',
            qualityMode: 'crf',
            crf: 18,
            videoBitrateKbps: 8000,
            preset: 'fast',
            audioCodec: 'aac',
            audioBitrateKbps: 192,
            audioChannels: 2,
            sampleRate: 48000,
            rangeMode: 'entire',
            burnSubtitles: false,
            exportSubtitleSidecar: false,
            useProxies: false,
            normalizeLoudness: true,
            loudnessTargetLufs: -16,
          },
        });
        expect(exp.outputPath).toBe(path.join(outDir, 'normalized.wav'));
        const measuredOut = await measureLoudness({ mediaId: 'out', path: exp.outputPath });
        // Target -16 LUFS: should land within ~1.5 LU of -16 LUFS
        expect(measuredOut.integratedLufs).toBeGreaterThan(-17.8);
        expect(measuredOut.integratedLufs).toBeLessThan(-14.2);

        // Multi-track MKV export with two-pass loudnorm (sinks unused output pads in pass 1, #190)
        const mkvSeq: Sequence = createSequence('MKV Loudness', { num: 24, den: 1 }, 320, 180);
        const a1 = mkvSeq.audioTracks[0];
        const a2 = { ...a1, id: 'a2', name: 'A2', clips: [] as typeof a1.clips, transitions: [] };
        mkvSeq.audioTracks.push(a2);
        a1.clips.push(makeClip({ mediaId: 'm1', kind: 'audio', name: 'q1.wav', duration: 48, sourceIn: 0 }, 0));
        a2.clips.push(makeClip({ mediaId: 'm1', kind: 'audio', name: 'q2.wav', duration: 48, sourceIn: 0 }, 0));
        const mkvExp = await runExport({
          sequence: mkvSeq,
          media,
          settings: {
            outputDir: outDir,
            fileName: 'multi-track.mkv',
            container: 'mkv',
            width: 320,
            height: 180,
            fps: { num: 24, den: 1 },
            videoCodec: 'libx264',
            qualityMode: 'crf',
            crf: 28,
            videoBitrateKbps: 1000,
            preset: 'ultrafast',
            audioCodec: 'aac',
            audioBitrateKbps: 128,
            audioChannels: 2,
            sampleRate: 48000,
            rangeMode: 'entire',
            burnSubtitles: false,
            exportSubtitleSidecar: false,
            useProxies: false,
            normalizeLoudness: true,
            loudnessTargetLufs: -16,
            audioOutputs: [
              { sources: [a1.id], layout: 'stereo', codec: 'aac', bitrateKbps: 128, language: 'eng', title: 'Track 1' },
              { sources: [a2.id], layout: 'stereo', codec: 'aac', bitrateKbps: 128, language: 'fra', title: 'Track 2' },
            ],
          },
        });
        expect(mkvExp.outputPath).toBe(path.join(outDir, 'multi-track.mkv'));
        const mkvProbe = await probeMedia(mkvExp.outputPath);
        expect(mkvProbe.audio).toHaveLength(2);
      } finally {
        await fsp.rm(root, { recursive: true, force: true });
      }
    }, 60_000);
  });
});
