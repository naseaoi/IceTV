export const VERTICAL_IMMERSIVE_MEDIA_QUERY =
  '(pointer: coarse) and (orientation: portrait)';
export const VERTICAL_IMMERSIVE_MAX_WIDTH = 768;

// 纵向拖动接管、切集位移与松手速度阈值
export const VERTICAL_SWIPE_LOCK_THRESHOLD_PX = 10;
export const VERTICAL_SWIPE_COMMIT_HEIGHT_RATIO = 0.18;
export const VERTICAL_SWIPE_COMMIT_VELOCITY_PX_PER_MS = 0.45;

export interface VerticalImmersiveConditionInput {
  coarsePortraitMatches: boolean;
  viewportWidth: number;
  videoWidth: number;
  videoHeight: number;
  workKey: string;
  dismissedWorkKeys: ReadonlySet<string>;
}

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

export function isMobilePortraitViewport(
  coarsePortraitMatches: boolean,
  viewportWidth: number,
): boolean {
  return (
    coarsePortraitMatches &&
    Number.isFinite(viewportWidth) &&
    viewportWidth > 0 &&
    viewportWidth < VERTICAL_IMMERSIVE_MAX_WIDTH
  );
}

export function getVerticalImmersiveWorkKey(
  source: string,
  id: string,
): string {
  return source && id ? `${source}+${id}` : '';
}

export function shouldEnterVerticalImmersive(
  input: VerticalImmersiveConditionInput,
): boolean {
  if (
    !isMobilePortraitViewport(input.coarsePortraitMatches, input.viewportWidth)
  ) {
    return false;
  }
  if (!isPortraitVideo(input.videoWidth, input.videoHeight)) {
    return false;
  }
  if (input.workKey && input.dismissedWorkKeys.has(input.workKey)) {
    return false;
  }
  return true;
}

export function canReenterVerticalImmersive(
  input: VerticalImmersiveConditionInput,
): boolean {
  if (
    !isMobilePortraitViewport(input.coarsePortraitMatches, input.viewportWidth)
  ) {
    return false;
  }
  if (!isPortraitVideo(input.videoWidth, input.videoHeight)) {
    return false;
  }
  return Boolean(input.workKey && input.dismissedWorkKeys.has(input.workKey));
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
