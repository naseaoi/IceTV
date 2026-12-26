import type { VideoOrientation } from '@/features/play/lib/videoOrientationMemory';

// 触屏竖持即可（手机与平板），横持留在普通播放页
export const VERTICAL_IMMERSIVE_MEDIA_QUERY =
  '(pointer: coarse) and (orientation: portrait)';

export function isVerticalImmersiveViewport(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(VERTICAL_IMMERSIVE_MEDIA_QUERY).matches
  );
}

// 纵向拖动接管、切集位移与松手速度阈值
export const VERTICAL_SWIPE_LOCK_THRESHOLD_PX = 10;
export const VERTICAL_SWIPE_COMMIT_HEIGHT_RATIO = 0.18;
export const VERTICAL_SWIPE_COMMIT_VELOCITY_PX_PER_MS = 0.45;

export function isPortraitVideo(
  videoWidth: number,
  videoHeight: number,
): boolean {
  return (
    Number.isFinite(videoWidth) &&
    Number.isFinite(videoHeight) &&
    videoWidth > 0 &&
    videoHeight > 0 &&
    videoHeight > videoWidth
  );
}

export function getVerticalImmersiveWorkKey(
  source: string,
  id: string,
): string {
  return source && id ? `${source}+${id}` : '';
}

export interface VideoOrientationSignals {
  /** 当前视频元数据实测 */
  measured: VideoOrientation | null;
  /** 本地记住的该作品实测方向 */
  remembered: VideoOrientation | null;
  /** 同一作品换源前的实测方向，新源元数据到达前沿用 */
  carriedOver: VideoOrientation | null;
  /** URL 入口提示或详情 / 快照分类为短剧、漫剧，同属弱信号 */
  portraitHinted: boolean;
}

// 元数据到达前按可靠程度依次取信号，实测到达后以实测为准
export function resolveVideoOrientation(
  signals: VideoOrientationSignals,
): VideoOrientation | null {
  return (
    signals.measured ??
    signals.remembered ??
    signals.carriedOver ??
    (signals.portraitHinted ? 'portrait' : null)
  );
}

export interface VerticalImmersiveConditionInput {
  viewportMatches: boolean;
  orientation: VideoOrientation | null;
  dismissed: boolean;
  fullscreenIntent?: boolean;
}

export function isAutoVerticalImmersive(
  input: Omit<VerticalImmersiveConditionInput, 'fullscreenIntent'>,
): boolean {
  return (
    input.viewportMatches &&
    input.orientation === 'portrait' &&
    !input.dismissed
  );
}

export function shouldEnterVerticalImmersive(
  input: VerticalImmersiveConditionInput,
): boolean {
  return (
    (input.viewportMatches && Boolean(input.fullscreenIntent)) ||
    isAutoVerticalImmersive(input)
  );
}

export function canReenterVerticalImmersive(
  input: VerticalImmersiveConditionInput,
): boolean {
  return (
    input.viewportMatches &&
    !input.fullscreenIntent &&
    input.orientation === 'portrait' &&
    input.dismissed
  );
}

export function shouldUseWebFullscreen(input: {
  viewportMatches: boolean;
  fullscreenIntent: boolean;
  /** 转屏带入的全屏，只在横持时生效 */
  rotationFullscreen?: boolean;
}): boolean {
  return (
    !input.viewportMatches &&
    (input.fullscreenIntent || Boolean(input.rotationFullscreen))
  );
}

export interface ImmersiveExitAction {
  clearFullscreenIntent: boolean;
  dismissAutoImmersive: boolean;
}

export function resolveImmersiveExitAction(
  input: VerticalImmersiveConditionInput,
): ImmersiveExitAction {
  return {
    clearFullscreenIntent: Boolean(input.fullscreenIntent),
    dismissAutoImmersive: isAutoVerticalImmersive(input),
  };
}

export type VerticalSwipeLock = 'vertical' | 'horizontal' | null;

export function resolveVerticalSwipeLock(
  dx: number,
  dy: number,
): VerticalSwipeLock {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (
    absX <= VERTICAL_SWIPE_LOCK_THRESHOLD_PX &&
    absY <= VERTICAL_SWIPE_LOCK_THRESHOLD_PX
  ) {
    return null;
  }
  if (absY > VERTICAL_SWIPE_LOCK_THRESHOLD_PX && absY > absX) {
    return 'vertical';
  }
  if (absX > VERTICAL_SWIPE_LOCK_THRESHOLD_PX) {
    return 'horizontal';
  }
  return null;
}

export type VerticalSwipeAction = 'next' | 'prev' | null;

export function resolveVerticalSwipeAction(
  deltaY: number,
  velocityY: number,
  viewportHeight: number,
): VerticalSwipeAction {
  if (!Number.isFinite(deltaY) || !Number.isFinite(viewportHeight)) {
    return null;
  }
  const absDelta = Math.abs(deltaY);
  if (absDelta <= VERTICAL_SWIPE_LOCK_THRESHOLD_PX) {
    return null;
  }

  const distanceMet =
    viewportHeight > 0 &&
    absDelta >= viewportHeight * VERTICAL_SWIPE_COMMIT_HEIGHT_RATIO;
  const sameDirectionVelocity =
    Number.isFinite(velocityY) &&
    ((deltaY < 0 && velocityY < 0) || (deltaY > 0 && velocityY > 0)) &&
    Math.abs(velocityY) >= VERTICAL_SWIPE_COMMIT_VELOCITY_PX_PER_MS;

  if (!distanceMet && !sameDirectionVelocity) {
    return null;
  }

  return deltaY < 0 ? 'next' : 'prev';
}
