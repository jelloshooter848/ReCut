/**
 * Electron main process entry: app lifecycle, the single editor window, menu, protocol, IPC.
 *
 * Env (read through electron/env.ts, so each is also accepted under every prefix in productIdentity ENV_PREFIXES):
 *  RECUT_DEV_URL   — load the Vite dev server instead of dist/renderer/index.html
 *  RECUT_USER_DATA — override the userData directory (tests; skips the user-data migration)
 *  RECUT_SMOKE=1   — headless smoke test: probe the media protocol, log, quit after 2s
 *  RECUT_DISABLE_GPU=1 — software rendering (xvfb)
 *  RECUT_UPDATE_CHECK=0 / RECUT_UPDATE_URL — update notice (see electron/updateIpc.ts)
 * Test-only user-data switches: electron/userDataStartup.ts.
 */
import { app, BrowserWindow, crashReporter, dialog, nativeTheme, net, protocol, screen, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { IPC, MEDIA_SCHEME } from '../shared/ipc';
import type { JobInfo } from '../shared/model';
import { registerIpc, registerMediaIpc, resolveCacheDir, resolveFfmpeg } from './ipc';
import { installMenu } from './menu';
import { registerMediaProtocol } from './media/protocol';
import { jobQueue, mediaHandlers } from './media/index';
import * as io from './project/io';
import { projectPathFromArgv } from './project/argv';
import os from 'node:os';
import { getFfmpegPath, getFfprobePath, getFfmpegVersion, runFfmpeg } from './media/ffmpeg';
import { probeMedia } from './media/probe';
import { LICENCE_FILES, licenceDirs, listLicenceFiles } from './licences';
import { ocrWorkerPath, probeOcrCore } from './ocr/engine';
import { getWhisperCliPath, whisperCliVersion } from './whisper/engine';
import { manualRedirectFetch, type NetClientRequest } from './net/electronFetch';
import { registerUpdateIpc } from './updateIpc';
import { createQuitFlow } from './quitFlow';
import { blockingQuitJobs, blockingQuitMessage, nextShutdown, type ShutdownPhase } from './shutdownFlow';
import { createWindowLifecycleState, nextWindowLifecycle, type WindowLifecycleEffect } from './windowLifecycle';
import { removeStaleChromiumCache } from './chromiumCache';
import { createLogger, type LocalLogger } from './logger';
import type { UpdateChecker } from './updateCheck';
import { PRODUCT_NAME } from '../shared/productIdentity';
import { envVar } from './env';
import { askLegacyInUse, prepareUserData, showMigrationNotice } from './userDataStartup';

const devUrl = envVar('DEV_URL');
const isDev = Boolean(devUrl) || !app.isPackaged;
const smoke = envVar('SMOKE') === '1';
const QUIT_FALLBACK_MS = 3000;

// ------------------------------------------------------------------
// Pre-ready configuration
// ------------------------------------------------------------------

// The app name (dev and packaged share one user-data folder), the RECUT_USER_DATA override and the one-time move of a
// legacy user-data folder: before anything calls getPath('userData') or takes the single-instance lock.
const userDataStartup = prepareUserData();
if (process.argv.includes('--no-sandbox')) app.commandLine.appendSwitch('no-sandbox');
// HTMLMediaElement.audioTracks, so the preview plays each clip's selected audio stream (the one export renders).
app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks');
// No Chromium HTTP cache. Its folder, <userData>/Cache, is the app's default cache folder <userData>/cache on Windows and
// macOS (case-insensitive), and with the HTTP cache on Chromium empties that folder at every start except its own
// Cache_Data (bugs/closed/2026-10-09-default-cache-dir-is-chromium-http-cache.md @ 59eafc6; electron/chromiumCache.ts). The app
// loads only local files and recut-media://, and its downloads and the update check do not use the HTTP cache.
// Before ready, so no network context is ever created with it.
app.commandLine.appendSwitch('disable-http-cache');
if (envVar('DISABLE_GPU') === '1' || smoke) app.disableHardwareAcceleration();

protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true },
  },
]);

export { projectPathFromArgv };

// ------------------------------------------------------------------
// State
// ------------------------------------------------------------------

let win: BrowserWindow | null = null;
let winLifecycle = createWindowLifecycleState(projectPathFromArgv(process.argv.slice(1)));
let shutdownPhase: ShutdownPhase = 'running';
let menu: { refresh(): void } | null = null;
let updates: UpdateChecker | null = null;
let logger: LocalLogger | null = null;

const userData = () => app.getPath('userData');

function broadcast(channel: string, ...args: unknown[]): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, ...args);
  }
}

function sendMenu(command: string): void {
  if (win && !win.isDestroyed() && winLifecycle.phase === 'ready') win.webContents.send(IPC.evMenu, command);
}

function applyWindowEffects(effects: readonly WindowLifecycleEffect[]): void {
  for (const eff of effects) {
    switch (eff.kind) {
      case 'createWindow':
        void createWindow();
        break;
      case 'focusWindow':
        if (win && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore();
          win.focus();
        }
        break;
      case 'sendOpenPath':
        if (win && !win.isDestroyed()) win.webContents.send(IPC.evOpenProjectPath, eff.path);
        break;
      case 'reloadWindow':
        if (win && !win.isDestroyed()) win.webContents.reload();
        break;
      case 'showCrashDialog': {
        const opts: Electron.MessageBoxOptions = {
          type: 'error',
          title: `${PRODUCT_NAME} stopped unexpectedly`,
          message: `${PRODUCT_NAME} crashed repeatedly and could not reload.`,
          detail: 'Any autosaved edits will be offered for recovery the next time you open the app.',
          buttons: ['Reload', 'Quit'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        };
        const p = win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
        void p.then((r) => {
          if (r.response === 0 && win && !win.isDestroyed()) {
            winLifecycle = { ...winLifecycle, phase: 'loading', crashReloads: 0 };
            win.webContents.reload();
          } else {
            quitFlow.request(true);
          }
        }).catch(() => {});
        break;
      }
    }
  }
}

function ensureWindow(): void {
  const step = nextWindowLifecycle(winLifecycle, { type: 'ensureWindow' });
  winLifecycle = step.state;
  applyWindowEffects(step.effects);
}

function openProjectPath(p: string): void {
  const step = nextWindowLifecycle(winLifecycle, { type: 'openProjectPath', path: p });
  winLifecycle = step.state;
  applyWindowEffects(step.effects);
}

// ------------------------------------------------------------------
// Quit flow: ask the renderer first (it may prompt to save); electron/quitFlow.ts.
// The renderer acks ev:beforeQuit immediately (quitAck), which cancels the 3 s fallback; the
// fallback only covers a renderer that never got the request. It then confirms with quit(true) or
// stands down with quitCancel() (user chose Cancel, or the save failed). A renderer that dies after
// the ack finishes the quit; one that hangs makes main ask the user whether to quit now.
// ------------------------------------------------------------------

const quitFlow = createQuitFlow({
  canAsk: () => !!win && !win.isDestroyed(),
  ask: () => { if (win && !win.isDestroyed()) win.webContents.send(IPC.evBeforeQuit); },
  quit: () => app.quit(),
  focus: () => { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); } },
  confirmUnresponsive: async (signal) => {
    const options: Electron.MessageBoxOptions = {
      type: 'warning', title: `${PRODUCT_NAME} is not responding`,
      message: `${PRODUCT_NAME} is not responding. Quit anyway?`,
      detail: `Changes since the last save are lost if you quit now (an autosave, if any, is offered when ${PRODUCT_NAME} starts again). Wait to give it more time.`,
      buttons: ['Wait', 'Quit'], defaultId: 0, cancelId: 0, noLink: true, signal,
    };
    const r = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    return r.response === 1;
  },
  fallbackMs: QUIT_FALLBACK_MS,
});

function requestQuit(force: boolean): void {
  if (force) { quitFlow.request(true); return; }
  const blocking = blockingQuitJobs(jobQueue.list());
  const step = nextShutdown(shutdownPhase, { type: 'quitRequested', hasBlockingJobs: blocking.length > 0 });
  shutdownPhase = step.phase;
  if (step.effect === 'askConfirmJobs') {
    const copy = blockingQuitMessage(blocking);
    const opts: Electron.MessageBoxOptions = {
      type: 'warning',
      title: copy.title,
      message: copy.message,
      detail: copy.detail,
      buttons: ['Keep Running', 'Cancel Jobs and Quit'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const p = win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
    void p.then((r) => {
      const next = nextShutdown(shutdownPhase, { type: r.response === 1 ? 'jobsConfirmed' : 'jobsCanceled' });
      shutdownPhase = next.phase;
      if (next.effect === 'proceedToRendererQuit') quitFlow.request(false);
    }).catch(() => {
      shutdownPhase = nextShutdown(shutdownPhase, { type: 'jobsCanceled' }).phase;
    });
    return;
  }
  if (step.effect === 'proceedToRendererQuit') quitFlow.request(false);
}
/** The renderer received ev:beforeQuit and is handling it: no more force-quit fallback. */
function ackQuit(): void { quitFlow.ack(); }
/** The renderer decided to stay open. */
function cancelQuit(): void { quitFlow.cancel(); }

// ------------------------------------------------------------------
// Window
// ------------------------------------------------------------------

const MIN_W = 1200;
const MIN_H = 700;

interface SavedBounds { width: number; height: number; x?: number; y?: number }
function savedBounds(prefs: { layout?: Record<string, number> }): SavedBounds | null {
  const l = prefs.layout;
  if (!l || typeof l['window.width'] !== 'number' || typeof l['window.height'] !== 'number') return null;
  const out: SavedBounds = {
    width: Math.max(MIN_W, Math.round(l['window.width'])),
    height: Math.max(MIN_H, Math.round(l['window.height'])),
  };
  if (typeof l['window.x'] === 'number' && typeof l['window.y'] === 'number') {
    const r = { x: Math.round(l['window.x']), y: Math.round(l['window.y']), width: out.width, height: out.height };
    // Only trust the position if it lands on a current display.
    const onScreen = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return r.x < a.x + a.width && r.x + r.width > a.x && r.y < a.y + a.height && r.y + r.height > a.y;
    });
    if (onScreen) { out.x = r.x; out.y = r.y; }
  }
  return out;
}

/**
 * Window bounds: kept in memory and written to prefs.json through the prefs queue (io.LayoutPrefsWriter), debounced
 * while the window moves and at once when it closes; will-quit waits for that last write (BOUNDS_FLUSH_MS at most).
 */
const BOUNDS_FLUSH_MS = 1000;
let windowPrefs: io.LayoutPrefsWriter | null = null;
const boundsWriter = () => (windowPrefs ??= new io.LayoutPrefsWriter(userData()));

function rememberBounds(w: BrowserWindow, now = false): void {
  if (w.isDestroyed()) return;
  const maximized = w.isMaximized();
  const b = maximized ? w.getNormalBounds() : w.getBounds();
  boundsWriter().set({ 'window.x': b.x, 'window.y': b.y, 'window.width': b.width, 'window.height': b.height, 'window.maximized': maximized ? 1 : 0 });
  if (now) void boundsWriter().flush();
}

async function createWindow(): Promise<BrowserWindow> {
  // The app is always dark: the window's title bar, native menus and system dialogs follow it rather than the
  // system's light / dark setting (#166; on macOS in light mode the title bar was white above the dark app).
  nativeTheme.themeSource = 'dark';
  const prefs = await io.readPrefs(userData());
  const bounds = savedBounds(prefs);
  const workArea = screen.getPrimaryDisplay().workAreaSize;

  const w = new BrowserWindow({
    width: bounds?.width ?? Math.min(1600, Math.max(MIN_W, workArea.width - 80)),
    height: bounds?.height ?? Math.min(1000, Math.max(MIN_H, workArea.height - 80)),
    x: bounds?.x,
    y: bounds?.y,
    minWidth: MIN_W,
    minHeight: MIN_H,
    backgroundColor: '#1e1e1e',
    title: PRODUCT_NAME,
    show: false,
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  win = w;
  winLifecycle = nextWindowLifecycle(winLifecycle, { type: 'windowCreated' }).state;

  if (prefs.layout?.['window.maximized'] === 1) w.maximize();
  w.once('ready-to-show', () => w.show());
  w.on('resize', () => rememberBounds(w));
  w.on('move', () => rememberBounds(w));
  w.on('maximize', () => rememberBounds(w));
  w.on('unmaximize', () => rememberBounds(w));

  // Closing the window is a quit on every platform except macOS; route it through the quit flow.
  w.on('close', (e) => {
    rememberBounds(w, true);
    if (quitFlow.confirmed) {
      winLifecycle = nextWindowLifecycle(winLifecycle, { type: 'closing' }).state;
      return;
    }
    e.preventDefault();
    requestQuit(false);
  });
  w.on('closed', () => {
    if (win === w) {
      win = null;
      winLifecycle = nextWindowLifecycle(winLifecycle, { type: 'closed' }).state;
      quitFlow.rendererGone();
    }
  });
  // A renderer that dies during quit finishes quit; outside quit, bounded auto-reload (#179 section 15, #181).
  w.webContents.on('render-process-gone', (_e, details) => {
    const msg = `renderer process gone (${details.reason}, exit code ${details.exitCode})`;
    console.warn(msg);
    logger?.log('error', 'main', msg);
    const quitting = quitFlow.confirmed || quitFlow.state !== 'idle';
    quitFlow.rendererGone();
    const step = nextWindowLifecycle(winLifecycle, { type: 'rendererGone', quitting });
    winLifecycle = step.state;
    applyWindowEffects(step.effects);
  });
  w.webContents.on('unresponsive', () => quitFlow.rendererUnresponsive());
  w.webContents.on('responsive', () => quitFlow.rendererResponsive());

  // Keep the renderer inside the app: no in-window navigation, external links go to the browser.
  const allowedOrigin = devUrl ? new URL(devUrl).origin : null;
  w.webContents.on('will-navigate', (e, url) => {
    if (allowedOrigin && url.startsWith(allowedOrigin)) return;
    if (url.startsWith('file:')) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  w.webContents.on('did-finish-load', () => {
    quitFlow.rendererLoaded();
    const step = nextWindowLifecycle(winLifecycle, { type: 'didFinishLoad' });
    winLifecycle = step.state;
    applyWindowEffects(step.effects);
  });

  if (devUrl) {
    await w.loadURL(devUrl);
  } else {
    await w.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
  return w;
}

// ------------------------------------------------------------------
// Smoke test (RECUT_SMOKE=1): verify the media protocol serves ranges, then quit.
// ------------------------------------------------------------------

async function runSmoke(): Promise<void> {
  // Results go to stdout and, when RECUT_SMOKE_OUT is set, to that file (Windows GUI apps have no attached console).
  const lines: string[] = [];
  const log = (line: string) => { lines.push(line); console.log(line); };
  const target = envVar('SMOKE_FILE') || (process.platform === 'win32' ? process.execPath : '/usr/bin/ffmpeg');
  const url = `${MEDIA_SCHEME}://local/${encodeURIComponent(target)}`;
  try {
    const res = await net.fetch(url, { headers: { Range: 'bytes=10-19' } });
    const body = new Uint8Array(await res.arrayBuffer());
    log(`smoke: protocol status=${res.status} content-length=${res.headers.get('content-length')} content-range=${res.headers.get('content-range')} body-bytes=${body.byteLength} type=${res.headers.get('content-type')}`);
    const head = await net.fetch(url, { method: 'HEAD' });
    log(`smoke: HEAD status=${head.status} content-length=${head.headers.get('content-length')} accept-ranges=${head.headers.get('accept-ranges')}`);
    const missing = await net.fetch(`${MEDIA_SCHEME}://local/${encodeURIComponent('/definitely/not/here.mp4')}`);
    log(`smoke: missing status=${missing.status}`);
    const bad = await net.fetch(url, { headers: { Range: 'bytes=99999999999-' } });
    log(`smoke: unsatisfiable status=${bad.status} content-range=${bad.headers.get('content-range')}`);
  } catch (e) {
    log(`smoke: protocol fetch FAILED: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
  }
  // FFmpeg: resolved paths, version, and a real encode + probe of a generated clip.
  try {
    log(`smoke: ffmpeg path=${getFfmpegPath()} ffprobe path=${getFfprobePath()} version=${await getFfmpegVersion()}`);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'recut-smoke-'));
    const clip = path.join(tmp, 'smoke clip.mp4');
    await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x180:rate=24', '-f', 'lavfi', '-i', 'sine=duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]).promise;
    const probe = await probeMedia(clip);
    log(`smoke: ffmpeg encode+probe ok duration=${probe.duration.toFixed(2)} video=${probe.video?.codec} ${probe.video?.width}x${probe.video?.height} audio=${probe.audio[0]?.codec ?? 'none'} browserPlayable=${probe.browserPlayable}`);
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (e) {
    log(`smoke: ffmpeg FAILED: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Licence files Help › About › Licences can open (informational: lists which ones this build ships).
  try {
    const dirs = licenceDirs({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath(), execPath: process.execPath, cwd: process.cwd() });
    const found = listLicenceFiles(dirs).map((f) => f.fileName);
    const missing = LICENCE_FILES.map((f) => f.fileName).filter((n) => !found.includes(n));
    log(`smoke: licences shipped=${found.join(',') || 'none'} absent=${missing.join(',') || 'none'}`);
  } catch (e) {
    log(`smoke: licences check error: ${e instanceof Error ? e.message : String(e)}`);
  }
  // OCR: start a worker thread from dist/electron/ocr (app.asar.unpacked when packaged) and load the Tesseract core.
  // No language data needed. "ocr core=FAILED" fails the CI smoke check (.github/workflows/windows.yml).
  try {
    const { core } = await probeOcrCore();
    log(`smoke: ocr core=${core} ok worker=${ocrWorkerPath()}`);
  } catch (e) {
    log(`smoke: ocr core=FAILED ${e instanceof Error ? e.message : String(e)}`);
  }
  // Speech-to-text: the bundled whisper-cli (resources/whisper) runs and reports its version; no model needed.
  // "whisper engine=FAILED" fails the CI smoke checks (.github/workflows/windows.yml, scripts/windows/install-check.ps1),
  // which require "whisper engine=<version> ok" from every package. A run from source (the Windows launcher script, npm start)
  // has no engine unless scripts/setup-dev.mjs could compile it (needs cmake and a C++ compiler); it then prints
  // "whisper engine=absent", which a double-click start of the launcher accepts. The launcher's -Smoke (CI only) does not:
  // it requires the engine and OCR, checked with scripts/check-smoke.mjs against scripts/smoke-requirements.json (#170).
  const whisperBin = getWhisperCliPath();
  if (!whisperBin && !app.isPackaged) {
    log('smoke: whisper engine=absent (not bundled in a source run)');
  } else try {
    const version = await whisperCliVersion(whisperBin);
    log(`smoke: whisper engine=${version} ok path=${whisperBin}`);
  } catch (e) {
    log(`smoke: whisper engine=FAILED ${e instanceof Error ? e.message : String(e)}`);
  }
  // Renderer: did the React app mount its layout?
  try {
    const mounted = win && !win.isDestroyed()
      ? await win.webContents.executeJavaScript(`new Promise((r) => { let n = 0; const t = setInterval(() => { if (document.querySelector('#root .layout') || ++n > 100) { clearInterval(t); r(!!document.querySelector('#root .layout')); } }, 100); })`)
      : false;
    log(`smoke: window loaded=${win && !win.isDestroyed() ? win.webContents.getURL() : 'none'} layout=${mounted ? 'mounted' : 'MISSING'}`);
  } catch (e) {
    log(`smoke: renderer check FAILED: ${e instanceof Error ? e.message : String(e)}`);
  }
  const out = envVar('SMOKE_OUT');
  if (out) { try { fs.writeFileSync(out, lines.join('\n') + '\n'); } catch { /* ignore */ } }
  setTimeout(() => requestQuit(true), 1000);
}

// ------------------------------------------------------------------
// App lifecycle
// ------------------------------------------------------------------

if (userDataStartup.outcome.result === 'busy') {
  // Another launch is moving the user-data folder right now; it opens the window.
  app.exit(0);
} else if (userDataStartup.outcome.result === 'legacy-in-use') {
  // The legacy app still runs on its folder (which this session would share): ask before taking the single-instance
  // lock, which would otherwise hand this launch over to that app without a word.
  void app.whenReady().then(async () => {
    const choice = await askLegacyInUse(userDataStartup);
    if (choice === 'continue') startApp();
    else {
      if (choice === 'restart') app.relaunch();
      app.exit(0);
    }
  });
} else {
  startApp();
}

function startApp(): void {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', (_e, argv, workingDirectory) => {
      const p = projectPathFromArgv(argv.slice(1), workingDirectory || undefined);
      if (p) openProjectPath(p);
      else if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); }
    });

    app.on('open-file', (e, p) => { e.preventDefault(); openProjectPath(p); }); // macOS

    app.on('before-quit', (e) => {
      if (quitFlow.confirmed) return;
      e.preventDefault();
      requestQuit(false);
    });

    app.on('will-quit', (e) => {
      const step = nextShutdown(shutdownPhase, { type: 'willQuit' });
      shutdownPhase = step.phase;
      if (step.effect === 'allowExit') return;
      e.preventDefault();
      if (step.effect !== 'cancelAndDrain') return;
      // Always cancel running jobs and wait (bounded to 3 s) for FFmpeg children + bounds prefs to flush (#179 section 4).
      updates?.dispose();
      const DRAIN_MS = 3000;
      const jobsDrain = Promise.resolve(mediaHandlers.shutdown?.()).catch(() => undefined);
      const prefsDrain = windowPrefs?.pending
        ? Promise.race([windowPrefs.flush(), new Promise((r) => setTimeout(r, BOUNDS_FLUSH_MS))]).catch(() => undefined)
        : Promise.resolve();
      void Promise.race([
        Promise.all([jobsDrain, prefsDrain]),
        new Promise((r) => setTimeout(r, DRAIN_MS)),
      ]).finally(() => {
        shutdownPhase = nextShutdown(shutdownPhase, { type: 'drained' }).phase;
        app.quit();
      });
    });

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') requestQuit(true);
    });

    app.on('activate', () => {
      if (app.isReady()) ensureWindow();
    });

    app.on('web-contents-created', (_e, contents) => {
      contents.on('will-attach-webview', (e) => e.preventDefault());
    });

    void app.whenReady().then(async () => {
      registerMediaProtocol();

      const ud = userData();
      // Local-only crash dumps and rotating log file (#181, #183): nothing is ever uploaded.
      try { crashReporter.start({ uploadToServer: false, submitURL: '' }); } catch { /* ignore in headless/restricted envs */ }
      try {
        logger = createLogger(app.getPath('logs'));
        logger.log('info', 'main', `Starting ${PRODUCT_NAME} ${app.getVersion()} (${process.platform} ${process.arch}, Electron ${process.versions.electron})`);
      } catch { /* logging is best effort */ }
      registerIpc({
        getWindow: () => win,
        requestQuit,
        ackQuit,
        cancelQuit,
        userData: ud,
        legacyUserData: userDataStartup.legacyDirs,
        isDev,
        onRecentChanged: () => menu?.refresh(),
        logger: logger ?? undefined,
        hasActiveJobs: () => jobQueue.activeCount > 0,
      });
      // Update notice (opt-in daily check of the latest GitHub release; nothing is downloaded): electron/updateIpc.ts.
      updates = registerUpdateIpc({ userData: ud, broadcast });

      const cacheDir = await resolveCacheDir(ud);
      // Chromium's leftovers in the default cache folder from earlier versions (electron/chromiumCache.ts). Best effort.
      // `ud` is the folder this session uses, after the user-data migration (electron/userDataStartup.ts).
      const envCacheDir = envVar('CACHE_DIR')?.trim();
      const effectiveCacheDir = envCacheDir ? path.resolve(envCacheDir) : cacheDir;
      void removeStaleChromiumCache({ userData: ud, cacheDir: effectiveCacheDir });
      const ff = resolveFfmpeg();
      try {
        // Downloads (OCR languages, Whisper models) use net.request with manual redirects (electron/net/electronFetch.ts):
      // net.fetch rejects a manual redirect instead of returning it.
      const fetch = manualRedirectFetch((o) => net.request(o as Electron.ClientRequestConstructorOptions) as unknown as NetClientRequest);
      await mediaHandlers.init?.({ userData: ud, cacheDir, ffmpegPath: ff.ffmpegPath, ffprobePath: ff.ffprobePath, broadcast, fetch, packaged: app.isPackaged });
      } catch (e) {
        console.error('media init failed:', e);
      }
      registerMediaIpc(mediaHandlers);
      mediaHandlers.onJobsUpdate((jobs: JobInfo[]) => broadcast(IPC.evJobs, jobs));

      let recentCache: string[] = (await io.readPrefs(ud)).recentProjects;
      const installed = installMenu({
        send: sendMenu,
        openProjectPath,
        getRecent: () => recentCache,
        requestQuit: () => requestQuit(false),
        isDev,
      });
      menu = {
        refresh: () => {
          void io.readPrefs(ud).then((p) => { recentCache = p.recentProjects; installed.refresh(); });
        },
      };

      if (winLifecycle.phase === 'none') {
        winLifecycle = nextWindowLifecycle(winLifecycle, { type: 'ensureWindow' }).state;
      }
      const w = win && !win.isDestroyed() ? win : await createWindow();
      void showMigrationNotice(userDataStartup, w).catch((e) => console.warn('user-data notice failed:', e));

      if (smoke) void runSmoke();
      else updates?.scheduleAutoCheck(); // a few seconds after startup, only when the user turned it on

    });
  }
}

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception in main process:', err);
  logger?.log('error', 'main:uncaughtException', err instanceof Error ? err.stack ?? err.message : String(err));
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection in main process:', reason);
  logger?.log('error', 'main:unhandledRejection', reason instanceof Error ? reason.stack ?? reason.message : String(reason));
});
