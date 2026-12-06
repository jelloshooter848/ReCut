/** Preferences dialog (ui.dialogs.preferences): project settings + read-only app info. */
import { SHOT_SENSITIVITY, shotSensitivityOf, type ShotSensitivity } from '@shared/shotDetect';
import React, { useEffect, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Toggle } from '@/components/ui/Toggle';
import { Select } from '@/components/ui/Select';
import { NumberField } from '@/components/ui/NumberField';
import { useStore } from '@/state/store';
import { recutApi, verifyMediaOnline } from '@/state/mediaActions';
import { thumbs, waves } from '@/app/media';
import { useActiveJobs } from '@/app/jobsStore';
import { confirm } from '@/app/dialogs/ConfirmDialog';
import { formatBytes } from '@/panels/export/settings';
import { resetAllLayouts } from '@/components/layout/layoutStore';
import { runCommand } from '@/keyboard/shortcuts';
import { COMMAND_IDS } from '@/keyboard/commandIds';
import type { AppInfo, CacheStats } from '@shared/ipc';
import type { ProjectSettings } from '@shared/model';
import { toast } from '@/components/ui/toastStore';
import { installedSummary, useOcrStatus } from '@/state/ocrStatus';
import { openOcrLanguages } from '@/ocr/ocrUi';
import { installedModelsSummary, useWhisperStatus } from '@/state/whisperStatus';
import { openWhisperModels } from '@/whisper/whisperUi';
import { checkForUpdatesNow, refreshUpdateStatus, setUpdateCheckSetting, useUpdateStore } from '@/app/updates';
import type { UpdateCheckSetting, UpdateStatus } from '@shared/update';
import { PRODUCT_NAME } from '@shared/productIdentity';
import {
  AUTOSAVE_INTERVAL_MAX_SEC, AUTOSAVE_INTERVAL_MIN_SEC, DEFAULT_TRANSITION_FRAMES_MAX, DEFAULT_TRANSITION_FRAMES_MIN, PROXY_HEIGHTS,
} from '@shared/limits';

// Ranges come from shared/limits.ts (the same bounds normalizeProject enforces on load).
const PROXY_HEIGHT_OPTIONS = PROXY_HEIGHTS.map((h) => ({ value: String(h), label: `${h}p` }));
const PLAYBACK_RES = [{ value: 'full', label: 'Full' }, { value: '1/2', label: '1/2' }, { value: '1/4', label: '1/4' }];

const clampInt = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)));

const UPDATE_CHECK_OPTIONS: { value: UpdateCheckSetting; label: string }[] = [
  { value: 'ask', label: 'Ask me' }, { value: 'on', label: 'Once a day' }, { value: 'off', label: 'Off' },
];

/** "Last checked …" line of Preferences › Updates. */
export function lastCheckText(s: UpdateStatus | null): string {
  if (!s) return '…';
  if (s.lastCheckAt === null) return 'Never checked';
  const when = new Date(s.lastCheckAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  if (s.lastCheckOk === false) return `Last checked ${when} (GitHub could not be reached)`;
  return `Last checked ${when}${s.available ? ` — ${PRODUCT_NAME} ${s.available.version} is available` : ' — up to date'}`;
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="row" style={{ gap: 8, alignItems: 'center', minHeight: 26 }}>
      <label className="text-dim" style={{ width: 170, flexShrink: 0 }} title={hint}>{label}</label>
      <div className="grow row" style={{ gap: 8, alignItems: 'center', minWidth: 0 }}>{children}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="text-faint text-xs uppercase" style={{ letterSpacing: '0.06em' }}>{title}</div>
      {children}
    </div>
  );
}

export function PreferencesDialog() {
  const open = useStore((s) => s.ui.dialogs.preferences);
  const settings = useStore((s) => s.project.settings);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [cacheInfo, setCacheInfo] = useState<CacheStats | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const activeJobs = useActiveJobs();
  const ocrLanguages = useOcrStatus((s) => s.languages);
  useEffect(() => { if (open) void useOcrStatus.getState().refresh(); }, [open]);
  const whisperModels = useWhisperStatus((s) => s.models);
  const whisperEngine = useWhisperStatus((s) => s.engine);
  useEffect(() => { if (open) void useWhisperStatus.getState().refresh(); }, [open]);
  const update = useUpdateStore((s) => s.status);
  const checkingUpdates = useUpdateStore((s) => s.checking);
  useEffect(() => { if (open) void refreshUpdateStatus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const api = recutApi();
    if (!info && api) void api.appInfo().then((v) => { if (alive) setInfo(v); }).catch(() => { if (alive) setInfo(null); });
    if (api?.cacheStats) void api.cacheStats().then((v) => { if (alive) setCacheInfo(v); }).catch(() => { if (alive) setCacheInfo(null); });
    return () => { alive = false; };
  }, [open, info]);
  if (!open) return null;
  const close = () => useStore.getState().closeDialog('preferences');
  const set = (patch: Partial<ProjectSettings>) => useStore.getState().setSettings(patch);
  const refreshCache = () => {
    const api = recutApi();
    if (api?.cacheStats) void api.cacheStats().then(setCacheInfo).catch(() => {});
  };
  const changeCacheFolder = async () => {
    const api = recutApi();
    if (!api?.setCacheDir) return;
    const picked = await api.openFolder({ title: 'Choose cache folder', defaultPath: info?.cacheDir });
    if (!picked) return;
    const res = await api.setCacheDir(picked);
    if (!res.ok) { toast('error', res.error); return; }
    setInfo((prev) => (prev ? { ...prev, cacheDir: res.dir } : prev));
    refreshCache();
    toast('ok', `Cache folder changed to ${res.dir}`);
  };
  const handleClearCache = async () => {
    const api = recutApi();
    if (!api?.clearCache || clearingCache) return;
    const choice = await confirm({
      type: 'warning',
      title: 'Clear cache?',
      message: `Delete cached proxies, thumbnails, waveforms and analysis data (${cacheInfo ? formatBytes(cacheInfo.totalBytes) : 'all'})?`,
      detail: 'Your project files and original media are untouched. Derived files will be regenerated on demand.',
      buttons: ['Clear Cache', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (choice !== 0) return;
    setClearingCache(true);
    try {
      const res = await api.clearCache();
      if (!res.ok) { toast('warn', res.error); return; }
      thumbs.clear();
      waves.clear();
      void verifyMediaOnline();
      toast('ok', `Cache cleared (freed ${formatBytes(res.freedBytes)})`);
      refreshCache();
    } finally {
      setClearingCache(false);
    }
  };

  return (
    <Dialog open title="Preferences" onClose={close} width={560} footer={<Button variant="primary" onClick={close}>Done</Button>}>
      <div className="col" style={{ gap: 16 }} data-testid="preferences-dialog">
        <Section title="Project — media">
          <Row label="Use proxies for playback" hint="Prefer the proxy file when one is ready (originals are always used for export)">
            <Toggle checked={settings.useProxies} onChange={(v) => set({ useProxies: v })} />
          </Row>
          <Row label="Proxy height">
            <Select value={String(settings.proxyHeight)} options={PROXY_HEIGHT_OPTIONS} onChange={(v) => set({ proxyHeight: Number(v) })} />
          </Row>
          <Row label="Playback resolution">
            <Select value={settings.playbackResolution} options={PLAYBACK_RES} onChange={(v) => set({ playbackResolution: v as ProjectSettings['playbackResolution'] })} />
          </Row>
          <Row label="Shot detection" hint="How many cuts Detect Shots finds, and the shortest shot it keeps">
            <Select value={shotSensitivityOf(settings.sceneThreshold)} data-testid="prefs-shot-sensitivity"
              options={[{ value: 'fewer', label: 'Fewer cuts' }, { value: 'normal', label: 'Normal' }, { value: 'more', label: 'More cuts' },
                ...(shotSensitivityOf(settings.sceneThreshold) === 'custom' ? [{ value: 'custom', label: `Custom (${settings.sceneThreshold.toFixed(2)})` }] : [])]}
              onChange={(v) => { if (v !== 'custom') set({ sceneThreshold: SHOT_SENSITIVITY[v as ShotSensitivity] }); }} />
            <Select value={String(settings.minShotSeconds)} data-testid="prefs-min-shot"
              options={[0.5, 1, 2, 3, 5].map((s) => ({ value: String(s), label: `≥ ${s} s` }))}
              onChange={(v) => set({ minShotSeconds: Number(v) })} />
          </Row>
        </Section>

        <Section title="Project — editing">
          <Row label="Autosave interval">
            <NumberField value={settings.autosaveIntervalSec} min={AUTOSAVE_INTERVAL_MIN_SEC} max={AUTOSAVE_INTERVAL_MAX_SEC} step={5} unit="s" onChange={(v) => set({ autosaveIntervalSec: clampInt(v, AUTOSAVE_INTERVAL_MIN_SEC, AUTOSAVE_INTERVAL_MAX_SEC) })} />
          </Row>
          <Row label="Default transition" hint="Length of transitions added with Ctrl+D / Ctrl+Shift+D">
            <NumberField value={settings.defaultTransitionFrames} min={DEFAULT_TRANSITION_FRAMES_MIN} max={DEFAULT_TRANSITION_FRAMES_MAX} step={1} unit="frames" onChange={(v) => set({ defaultTransitionFrames: clampInt(v, DEFAULT_TRANSITION_FRAMES_MIN, DEFAULT_TRANSITION_FRAMES_MAX) })} />
          </Row>
          <Row label="Snapping"><Toggle checked={settings.snapping} onChange={(v) => set({ snapping: v })} /></Row>
          <Row label="Carry subtitles into timeline" hint="Copy the media's subtitle cues onto new clips">
            <Toggle checked={settings.carrySubtitles} onChange={(v) => set({ carrySubtitles: v })} />
          </Row>
          <Row label="Show source timecode on clips">
            <Toggle checked={settings.showSourceTimecodeOnClips} onChange={(v) => set({ showSourceTimecodeOnClips: v })} />
          </Row>
        </Section>

        <Section title="Application">
          <Row label="Cache folder">
            <span className="mono text-sm ellipsis grow" title={info?.cacheDir}>{info?.cacheDir ?? (recutApi() ? '…' : 'unavailable outside the desktop app')}</span>
            {info?.cacheDir ? (
              <>
                <Button size="sm" disabled={activeJobs.length > 0} title={activeJobs.length > 0 ? 'Wait for running jobs to finish first' : 'Choose a different cache folder'} onClick={() => { void changeCacheFolder(); }}>Change…</Button>
                <Button size="sm" onClick={() => recutApi()?.showItemInFolder(info.cacheDir).catch(() => toast('error', 'Could not open the cache folder'))}>Reveal</Button>
              </>
            ) : null}
          </Row>
          {cacheInfo ? (
            <Row label="Cache usage" hint="Derived media on disk (proxies, thumbnails, waveforms, analysis)">
              <div className="col grow" style={{ gap: 4, minWidth: 0 }}>
                <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                  <span className="text-sm mono" data-testid="prefs-cache-total">{formatBytes(cacheInfo.totalBytes)}</span>
                  <Button
                    size="sm"
                    disabled={clearingCache || activeJobs.length > 0 || cacheInfo.totalBytes === 0}
                    title={activeJobs.length > 0 ? 'Cannot clear cache while background jobs are running' : 'Delete cached files'}
                    onClick={() => { void handleClearCache(); }}
                    data-testid="prefs-cache-clear"
                  >
                    {clearingCache ? 'Clearing…' : 'Clear cache'}
                  </Button>
                </div>
                <div className="text-xs text-dim" data-testid="prefs-cache-breakdown" style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px' }}>
                  {cacheInfo.subdirs.filter((s) => s.bytes > 0).map((s) => (
                    <span key={s.subdir}>{s.label}: <span className="mono">{formatBytes(s.bytes)}</span></span>
                  ))}
                  {cacheInfo.totalBytes === 0 ? <span>Empty</span> : null}
                </div>
              </div>
            </Row>
          ) : null}
          <Row label="FFmpeg">
            <span className="mono text-sm ellipsis grow" title={info?.ffmpegPath ?? ''}>
              {info ? (info.ffmpegPath ? `${info.ffmpegPath}${info.ffmpegVersion ? ` (${info.ffmpegVersion})` : ''}` : 'not found') : '…'}
            </span>
          </Row>
          <Row label="FFprobe"><span className="mono text-sm ellipsis grow" title={info?.ffprobePath ?? ''}>{info ? info.ffprobePath ?? 'not found' : '…'}</span></Row>
          <Row label="OCR engine" hint="Reads image subtitles (PGS / VobSub / DVB) as text, offline">
            <span className="text-sm">Tesseract (built in)</span>
          </Row>
          <Row label="OCR languages" hint="Language data for reading image subtitles; downloaded only when you install one">
            <span className="text-sm ellipsis grow" data-testid="prefs-ocr-languages" title={installedSummary(ocrLanguages)}>
              {ocrLanguages ? installedSummary(ocrLanguages) : (recutApi() ? '…' : 'unavailable outside the desktop app')}
            </span>
            <Button size="sm" onClick={() => openOcrLanguages()}>Manage…</Button>
          </Row>
          <Row label="Speech-to-text" hint="Transcribes speech into searchable subtitles on this computer, offline">
            <span className="text-sm ellipsis grow" data-testid="prefs-whisper-engine" title={whisperEngine?.path ?? whisperEngine?.error ?? ''}>
              {whisperEngine ? (whisperEngine.version ? `whisper.cpp ${whisperEngine.version} (built in)` : whisperEngine.error ?? 'not available') : (recutApi() ? '…' : 'unavailable outside the desktop app')}
            </span>
          </Row>
          <Row label="Transcription models" hint="Whisper models; downloaded only when you install one">
            <span className="text-sm ellipsis grow" data-testid="prefs-whisper-models" title={installedModelsSummary(whisperModels)}>
              {whisperModels ? installedModelsSummary(whisperModels) : (recutApi() ? '…' : 'unavailable outside the desktop app')}
            </span>
            <Button size="sm" onClick={() => openWhisperModels()} aria-label="Manage transcription models…" data-testid="prefs-whisper-manage">Manage…</Button>
          </Row>
          <Row label="Version"><span className="text-sm">{info ? `${PRODUCT_NAME} ${info.version} · ${info.platform}${info.isDev ? ' · dev' : ''}` : '…'}</span></Row>
          <Row label="Check for updates" hint={`Asks GitHub for the latest ${PRODUCT_NAME} release once a day and says when a newer one exists. Only that request is sent; nothing is downloaded or installed.`}>
            {update?.managed ? (
              <span className="text-sm text-dim" data-testid="prefs-update-check">Turned off for this installation</span>
            ) : (
              <Select value={update?.setting ?? 'ask'} options={UPDATE_CHECK_OPTIONS} disabled={!update} onChange={(v) => void setUpdateCheckSetting(v)} data-testid="prefs-update-check" />
            )}
            <span className="text-sm text-dim ellipsis grow" data-testid="prefs-update-last" title={lastCheckText(update)}>{update ? lastCheckText(update) : (recutApi() ? '…' : 'unavailable outside the desktop app')}</span>
            <Button size="sm" disabled={!update || checkingUpdates} onClick={() => void checkForUpdatesNow()}>{checkingUpdates ? 'Checking…' : 'Check now'}</Button>
          </Row>
          <Row label="Layout">
            <Button size="sm" onClick={() => { resetAllLayouts(); toast('info', 'All workspaces reset'); }}>Reset layout</Button>
            <Button size="sm" onClick={() => { close(); runCommand(COMMAND_IDS.openShortcuts); }}>Keyboard shortcuts…</Button>
          </Row>
        </Section>
      </div>
    </Dialog>
  );
}
