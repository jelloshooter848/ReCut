/**
 * Dated project backups stored outside the project folder (`<userData>/backups/<projectId>/`) (#189).
 *
 * Keeps a capped, age-thinned set of timestamped snapshots on every save so two bad saves or a lost
 * project folder do not wipe out prior versions. Pure Node so thinning/rotation is unit-tested.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ensureDirSafe } from '../safeMkdir';
import { PROJECT_EXTENSION } from '../../shared/productIdentity';

export interface BackupEntry {
  readonly path: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly savedAt: number;
  readonly sizeBytes: number;
}

export interface BackupRetentionOptions {
  /** Maximum backups kept per project (default 30). */
  readonly maxPerProject?: number;
  /** Minimum ms between consecutive dated backups of the same project (default 60_000 ms). */
  readonly minSpacingMs?: number;
}

const DEFAULT_MAX_PER_PROJECT = 30;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

function safeSegment(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 64);
  return cleaned || fallback;
}

export function backupsRootDir(userData: string): string {
  return path.join(userData, 'backups');
}

export function projectBackupsDir(userData: string, projectId: string): string {
  return path.join(backupsRootDir(userData), safeSegment(projectId, 'project'));
}

function formatStamp(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

function parseStampFromName(fileName: string): { savedAt: number; projectName: string } | null {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-\d+)?(?:-(.+))?\.[a-z0-9]+$/i.exec(fileName);
  if (!m) return null;
  const savedAt = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  if (!Number.isFinite(savedAt)) return null;
  return { savedAt, projectName: (m[7] || 'Project').replace(/_/g, ' ') };
}

/**
 * Pure age-based thinning + cap:
 *  - Last hour: keep up to 6 newest
 *  - Last 24 hours: keep newest per UTC hour bucket
 *  - Last 7 days: keep newest per UTC day bucket
 *  - Older than 7 days: keep newest per UTC week bucket
 *  - Always enforce `maxPerProject` newest total.
 * Returns `{ keep, remove }` sorted newest-first.
 */
export function selectBackupsToKeep<T extends { readonly savedAt: number }>(
  entries: readonly T[],
  now: number,
  opts: BackupRetentionOptions = {},
): { readonly keep: T[]; readonly remove: T[] } {
  const maxPerProject = Math.max(1, opts.maxPerProject ?? DEFAULT_MAX_PER_PROJECT);
  const sorted = [...entries].sort((a, b) => b.savedAt - a.savedAt);
  const keep: T[] = [];
  const remove: T[] = [];
  let recentHourCount = 0;
  const seenBuckets = new Set<string>();

  for (const item of sorted) {
    if (keep.length >= maxPerProject) {
      remove.push(item);
      continue;
    }
    const age = Math.max(0, now - item.savedAt);
    if (age < HOUR_MS) {
      if (recentHourCount < 6) {
        recentHourCount++;
        keep.push(item);
      } else {
        remove.push(item);
      }
      continue;
    }
    let bucket: string;
    if (age < DAY_MS) bucket = `h:${Math.floor(item.savedAt / HOUR_MS)}`;
    else if (age < WEEK_MS) bucket = `d:${Math.floor(item.savedAt / DAY_MS)}`;
    else bucket = `w:${Math.floor(item.savedAt / WEEK_MS)}`;

    if (seenBuckets.has(bucket)) {
      remove.push(item);
    } else {
      seenBuckets.add(bucket);
      keep.push(item);
    }
  }
  return { keep, remove };
}

/** Copy a saved project file into `<userData>/backups/<projectId>/` and thin older backups (best effort). */
export async function writeDatedBackup(
  userData: string,
  projectId: string,
  projectName: string,
  sourcePath: string,
  opts: BackupRetentionOptions & { now?: number } = {},
): Promise<string | null> {
  const now = opts.now ?? Date.now();
  const dir = projectBackupsDir(userData, projectId);
  try {
    await ensureDirSafe(dir);
    const existing = await listProjectBackupsInDir(dir, projectId);
    const minSpacing = opts.minSpacingMs ?? 0;
    if (minSpacing > 0 && existing.length > 0 && now - existing[0].savedAt < minSpacing) {
      return null;
    }
    const base = `${formatStamp(now)}-${safeSegment(projectName, 'Project')}.${PROJECT_EXTENSION}`;
    let dest = path.join(dir, base);
    // Avoid collision when two saves happen in the same second.
    if (existing.some((e) => e.path === dest)) {
      dest = path.join(dir, `${formatStamp(now)}-${now % 1000}-${safeSegment(projectName, 'Project')}.${PROJECT_EXTENSION}`);
    }
    const tmp = `${dest}.tmp`;
    await fsp.copyFile(sourcePath, tmp);
    await fsp.rename(tmp, dest);
    const updated = await listProjectBackupsInDir(dir, projectId);
    const { remove } = selectBackupsToKeep(updated, now, opts);
    await Promise.all(remove.map((r) => fsp.rm(r.path, { force: true }).catch(() => undefined)));
    return dest;
  } catch {
    return null;
  }
}

async function listProjectBackupsInDir(dir: string, projectId: string): Promise<BackupEntry[]> {
  let names: string[];
  try { names = await fsp.readdir(dir); } catch { return []; }
  const out: BackupEntry[] = [];
  for (const name of names) {
    if (name.endsWith('.tmp')) continue;
    const parsed = parseStampFromName(name);
    if (!parsed) continue;
    const full = path.join(dir, name);
    try {
      const st = await fsp.stat(full);
      if (!st.isFile()) continue;
      out.push({
        path: full,
        projectId,
        projectName: parsed.projectName,
        savedAt: parsed.savedAt,
        sizeBytes: st.size,
      });
    } catch { /* ignore */ }
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

/** List dated backups newest-first (for a single projectId, or across all projects when omitted). */
export async function listDatedBackups(userData: string, projectId?: string): Promise<BackupEntry[]> {
  if (projectId) {
    return listProjectBackupsInDir(projectBackupsDir(userData, projectId), projectId);
  }
  const root = backupsRootDir(userData);
  let dirs: string[];
  try { dirs = await fsp.readdir(root); } catch { return []; }
  const all = await Promise.all(dirs.map((d) => listProjectBackupsInDir(path.join(root, d), d)));
  return all.flat().sort((a, b) => b.savedAt - a.savedAt);
}
