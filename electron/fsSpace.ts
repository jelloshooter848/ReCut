/**
 * Disk free-space inspection and plain-language disk-full error mapping (#186).
 *
 * Shared by Collect Project, Export preflight checks, Export runner, and Proxy builder.
 * Pure Node (no Electron) so it can be unit-tested.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface ExportFreeSpaceInfo {
  outputDir: string;
  outputFreeBytes: number | null;
  tempDir: string;
  tempFreeBytes: number | null;
  sameVolume: boolean;
}

/** Find the deepest existing ancestor directory for `targetPath` (so statfs works before the folder exists). */
async function existingAncestor(targetPath: string): Promise<string | null> {
  if (!targetPath || !targetPath.trim()) return null;
  let cur = path.resolve(targetPath);
  for (let i = 0; i < 64; i++) {
    try {
      const st = await fsp.stat(cur);
      return st.isDirectory() ? cur : path.dirname(cur);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return null;
      cur = parent;
    }
  }
  return null;
}

/** Free bytes available to the current user at `targetPath` (or its nearest existing ancestor), or null if unavailable. */
export async function freeBytesForPath(targetPath: string): Promise<number | null> {
  const dir = await existingAncestor(targetPath);
  if (!dir) return null;
  try {
    const s = await fsp.statfs(dir);
    const bytes = Number(s.bavail) * Number(s.bsize);
    return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
  } catch {
    return null;
  }
}

/** Inspect available space on both the chosen export output drive and the system temp folder. */
export async function exportSpaceInfo(outputDir: string, tempDir = os.tmpdir()): Promise<ExportFreeSpaceInfo> {
  const outAnc = await existingAncestor(outputDir);
  const tmpAnc = await existingAncestor(tempDir);
  const [outputFreeBytes, tempFreeBytes, outDev, tmpDev] = await Promise.all([
    outAnc ? freeBytesForPath(outAnc) : Promise.resolve(null),
    tmpAnc ? freeBytesForPath(tmpAnc) : Promise.resolve(null),
    outAnc ? fsp.stat(outAnc).then((s) => s.dev).catch(() => null) : Promise.resolve(null),
    tmpAnc ? fsp.stat(tmpAnc).then((s) => s.dev).catch(() => null) : Promise.resolve(null),
  ]);
  const sameVolume = outDev !== null && tmpDev !== null && outDev === tmpDev;
  return { outputDir, outputFreeBytes, tempDir, tempFreeBytes, sameVolume };
}

const DISK_FULL_RE = /\bENOSPC\b|no space left on device|there is not enough space on the disk|not enough (?:free )?(?:disk )?space|disk(?: is)? full/i;

/** True when an error or FFmpeg stderr message indicates the destination volume ran out of space. */
export function isDiskFullError(err: unknown): boolean {
  if (err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'ENOSPC') return true;
  const text = err instanceof Error ? err.message : String(err ?? '');
  return DISK_FULL_RE.test(text);
}

/** Turn a raw ENOSPC / FFmpeg stderr failure into a plain-language message for the user (#186). */
export function formatDiskSpaceError(err: unknown, context: 'export' | 'proxy' = 'export'): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (!isDiskFullError(err)) return raw;
  if (context === 'proxy') {
    return 'Not enough free disk space to build the proxy. Free up space on the cache drive, clear the cache, or move the cache folder in Preferences.';
  }
  return 'Not enough free disk space to finish the export. Free up space on the output drive or choose a different output folder.';
}
