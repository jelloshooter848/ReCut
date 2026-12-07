/**
 * Local rotating file logger and diagnostics formatter (#183).
 *
 * Pure Node (no Electron, no npm dependencies). Logs stay strictly on the user's machine.
 */
import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LoggerOptions {
  /** Rotate `recut.log` when it reaches this many bytes (default 2 MB). */
  maxBytes?: number;
  /** Number of rotated history files to keep alongside `recut.log` (default 2 -> 3 files total). */
  maxFiles?: number;
  /** Recent entries kept in memory for Help › Copy Diagnostics. */
  ringSize?: number;
}

export interface LocalLogger {
  readonly dir: string;
  readonly file: string;
  log(level: LogLevel, source: string, message: string): void;
  recent(limit?: number): string[];
}

export interface DiagnosticsInput {
  appName: string;
  appVersion: string;
  platform: string;
  arch: string;
  osRelease: string;
  electronVersion?: string;
  nodeVersion: string;
  ffmpegVersion: string | null;
  logFile: string;
  recentLines: readonly string[];
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FILES = 2;
const DEFAULT_RING_SIZE = 80;

function sanitizeLine(text: string): string {
  return text.replace(/\r?\n/g, ' | ').trim().slice(0, 2000);
}

export function createLogger(logsDir: string, opts: LoggerOptions = {}): LocalLogger {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;
  const ringSize = opts.ringSize ?? DEFAULT_RING_SIZE;
  const file = path.join(logsDir, 'recut.log');
  const ring: string[] = [];

  const ensureDir = () => {
    try { fs.mkdirSync(logsDir, { recursive: true }); } catch { /* best effort */ }
  };

  const rotateIfNeeded = (incomingBytes: number) => {
    try {
      const st = fs.statSync(file);
      if (st.size + incomingBytes <= maxBytes) return;
    } catch {
      return; // file does not exist yet
    }
    for (let i = maxFiles; i >= 1; i--) {
      const src = i === 1 ? file : path.join(logsDir, `recut.${i - 1}.log`);
      const dst = path.join(logsDir, `recut.${i}.log`);
      try {
        if (fs.existsSync(dst)) fs.rmSync(dst, { force: true });
        if (fs.existsSync(src)) fs.renameSync(src, dst);
      } catch { /* best effort */ }
    }
  };

  return {
    dir: logsDir,
    file,
    log(level: LogLevel, source: string, message: string): void {
      const line = `${new Date().toISOString()} [${level.toUpperCase()}] [${source}] ${sanitizeLine(message)}`;
      ring.push(line);
      if (ring.length > ringSize) ring.shift();
      try {
        ensureDir();
        const payload = `${line}\n`;
        rotateIfNeeded(Buffer.byteLength(payload, 'utf8'));
        fs.appendFileSync(file, payload, 'utf8');
      } catch { /* logging must never crash the app */ }
    },
    recent(limit = 30): string[] {
      return ring.slice(-Math.max(0, limit));
    },
  };
}

export function formatDiagnostics(info: DiagnosticsInput): string {
  const lines = [
    `${info.appName} ${info.appVersion}`,
    `OS: ${info.platform} ${info.osRelease} (${info.arch})`,
    `Runtime: Electron ${info.electronVersion ?? 'n/a'} · Node ${info.nodeVersion}`,
    `FFmpeg: ${info.ffmpegVersion ?? 'not found'}`,
    `Log file: ${info.logFile}`,
  ];
  if (info.recentLines.length) {
    lines.push('', 'Recent log entries:', ...info.recentLines);
  } else {
    lines.push('', 'Recent log entries: (none this session)');
  }
  return lines.join('\n');
}
