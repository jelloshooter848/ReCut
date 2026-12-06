/**
 * Pure state machine for shot/scene detection status (#179 section 10).
 *
 * Ensures "has shots" (`done` vs `none`) is always consistent with `detectedScenes.length`,
 * cancels never clobber existing shots to `none`, and stale jobs from before a relink are ignored.
 */
import type { MediaItem } from './model';

export type SceneDetectStatus = NonNullable<MediaItem['sceneDetectStatus']>;

export type SceneDetectEvent =
  | { readonly type: 'started' }
  | { readonly type: 'succeeded'; readonly sourcePath?: string; readonly currentSourcePath?: string }
  | { readonly type: 'failed'; readonly sourcePath?: string; readonly currentSourcePath?: string }
  | { readonly type: 'canceled' }
  | { readonly type: 'relinked' };

export function idleSceneDetectStatus(hasShots: boolean): 'done' | 'none' {
  return hasShots ? 'done' : 'none';
}

export function nextSceneDetectStatus(
  cur: SceneDetectStatus | undefined,
  hasShots: boolean,
  event: SceneDetectEvent,
): { readonly status: SceneDetectStatus; readonly applyShots: boolean } {
  const current: SceneDetectStatus = cur ?? idleSceneDetectStatus(hasShots);

  switch (event.type) {
    case 'started':
      return { status: 'running', applyShots: false };

    case 'succeeded': {
      if (event.sourcePath && event.currentSourcePath && event.sourcePath !== event.currentSourcePath) {
        return { status: current === 'running' ? idleSceneDetectStatus(hasShots) : current, applyShots: false };
      }
      return { status: 'done', applyShots: true };
    }

    case 'failed': {
      if (event.sourcePath && event.currentSourcePath && event.sourcePath !== event.currentSourcePath) {
        return { status: current === 'running' ? idleSceneDetectStatus(hasShots) : current, applyShots: false };
      }
      return { status: 'failed', applyShots: false };
    }

    case 'canceled': {
      if (current !== 'running') return { status: current, applyShots: false };
      return { status: idleSceneDetectStatus(hasShots), applyShots: false };
    }

    case 'relinked':
      return { status: idleSceneDetectStatus(hasShots), applyShots: false };
  }
}
