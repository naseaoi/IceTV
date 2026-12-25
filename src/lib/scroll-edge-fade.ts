import type { CSSProperties } from 'react';

const TOP_FADE =
  'linear-gradient(to bottom, transparent 0, #000 2rem, #000 100%)';
const BOTTOM_FADE =
  'linear-gradient(to bottom, #000 0, #000 calc(100% - 2rem), transparent 100%)';
const BOTH_FADE =
  'linear-gradient(to bottom, transparent 0, #000 2rem, #000 calc(100% - 2rem), transparent 100%)';

export function getVerticalScrollMaskStyle(
  hasTopFade: boolean,
  hasBottomFade: boolean,
): CSSProperties | undefined {
  const maskImage = hasTopFade
    ? hasBottomFade
      ? BOTH_FADE
      : TOP_FADE
    : hasBottomFade
      ? BOTTOM_FADE
      : undefined;

  if (!maskImage) return undefined;

  return {
    WebkitMaskImage: maskImage,
    maskImage,
  };
}

export function getHorizontalScrollMaskStyle(
  hasLeftFade: boolean,
  hasRightFade: boolean,
): CSSProperties | undefined {
  if (!hasLeftFade && !hasRightFade) return undefined;

  const start = hasLeftFade ? 'transparent 0, #000 1.5rem' : '#000 0';
  const end = hasRightFade
    ? '#000 calc(100% - 1.5rem), transparent 100%'
    : '#000 100%';
  const maskImage = `linear-gradient(to right, ${start}, ${end})`;

  return {
    WebkitMaskImage: maskImage,
    maskImage,
  };
}
