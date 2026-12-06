/**
 * Pure state machine for graceful main-process shutdown while background jobs run (#179 section 4).
 *
 * Ensures active exports / Collect jobs prompt before quitting, and `will-quit` waits (bounded)
 * for `cancelAll()` + `JobQueue.whenIdle()` + `windowPrefs.flush()` so FFmpeg children exit and
 * delete partial render files before the process terminates.
 */
import type { JobInfo, JobKind } from '@shared/model';

export type ShutdownPhase = 'running' | 'confirmingJobs' | 'draining' | 'done';

export const BLOCKING_QUIT_JOB_KINDS: readonly JobKind[] = ['export', 'collect'];

export function blockingQuitJobs(jobs: readonly JobInfo[]): JobInfo[] {
  return jobs.filter(
    (j) =>
      BLOCKING_QUIT_JOB_KINDS.includes(j.kind) &&
      (j.status === 'queued' || j.status === 'running' || j.status === 'canceling'),
  );
}

export function blockingQuitMessage(jobs: readonly JobInfo[]): { title: string; message: string; detail: string } {
  const hasExport = jobs.some((j) => j.kind === 'export');
  const hasCollect = jobs.some((j) => j.kind === 'collect');
  if (hasExport && hasCollect) {
    return {
      title: 'Background jobs are running',
      message: 'An export and a project collect are still running. Cancel them and quit?',
      detail: 'Quitting now stops both jobs and removes any unfinished output.',
    };
  }
  if (hasExport) {
    return {
      title: 'Export in progress',
      message: 'An export is still running. Cancel it and quit?',
      detail: 'Quitting now stops the export and removes the unfinished output file.',
    };
  }
  return {
    title: 'Collect Project in progress',
    message: 'Collect Project is still running. Cancel it and quit?',
    detail: 'Quitting now stops copying and marks the destination folder incomplete.',
  };
}

export type ShutdownEvent =
  | { readonly type: 'quitRequested'; readonly hasBlockingJobs: boolean }
  | { readonly type: 'jobsConfirmed' }
  | { readonly type: 'jobsCanceled' }
  | { readonly type: 'willQuit' }
  | { readonly type: 'drained' };

export type ShutdownEffect =
  | 'askConfirmJobs'
  | 'proceedToRendererQuit'
  | 'cancelAndDrain'
  | 'allowExit';

export interface ShutdownStep {
  readonly phase: ShutdownPhase;
  readonly effect: ShutdownEffect | null;
}

export function nextShutdown(phase: ShutdownPhase, event: ShutdownEvent): ShutdownStep {
  switch (event.type) {
    case 'quitRequested': {
      if (phase !== 'running') return { phase, effect: null };
      if (event.hasBlockingJobs) return { phase: 'confirmingJobs', effect: 'askConfirmJobs' };
      return { phase: 'running', effect: 'proceedToRendererQuit' };
    }
    case 'jobsConfirmed': {
      if (phase !== 'confirmingJobs') return { phase, effect: null };
      return { phase: 'running', effect: 'proceedToRendererQuit' };
    }
    case 'jobsCanceled': {
      if (phase !== 'confirmingJobs') return { phase, effect: null };
      return { phase: 'running', effect: null };
    }
    case 'willQuit': {
      if (phase === 'done') return { phase: 'done', effect: 'allowExit' };
      if (phase === 'draining') return { phase: 'draining', effect: null };
      return { phase: 'draining', effect: 'cancelAndDrain' };
    }
    case 'drained': {
      if (phase !== 'draining') return { phase, effect: null };
      return { phase: 'done', effect: 'allowExit' };
    }
  }
}
