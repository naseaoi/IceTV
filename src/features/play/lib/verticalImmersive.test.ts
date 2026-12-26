import {
  canReenterVerticalImmersive,
  getVerticalImmersiveWorkKey,
  isPortraitVideo,
  resolveImmersiveExitAction,
  resolveVerticalSwipeAction,
  resolveVerticalSwipeLock,
  resolveVideoOrientation,
  shouldEnterVerticalImmersive,
  shouldUseWebFullscreen,
} from './verticalImmersive';

describe('verticalImmersive', () => {
  describe('isPortraitVideo', () => {
    it('returns true only when both dimensions are positive and height > width', () => {
      expect(isPortraitVideo(720, 1280)).toBe(true);
      expect(isPortraitVideo(1080, 1920)).toBe(true);
      expect(isPortraitVideo(1280, 720)).toBe(false);
      expect(isPortraitVideo(1080, 1080)).toBe(false);
      expect(isPortraitVideo(0, 1280)).toBe(false);
      expect(isPortraitVideo(720, 0)).toBe(false);
      expect(isPortraitVideo(-720, 1280)).toBe(false);
      expect(isPortraitVideo(Number.NaN, 1280)).toBe(false);
    });
  });

  describe('getVerticalImmersiveWorkKey', () => {
    it('joins source and id, empty when either is missing', () => {
      expect(getVerticalImmersiveWorkKey('changzhang', '150135')).toBe(
        'changzhang+150135',
      );
      expect(getVerticalImmersiveWorkKey('', '150135')).toBe('');
    });
  });

  describe('resolveVideoOrientation', () => {
    const none = {
      measured: null,
      remembered: null,
      carriedOver: null,
      portraitHinted: false,
    };

    it('prefers measurement, then measured memory, then carry-over, then weak hints', () => {
      expect(
        resolveVideoOrientation({
          measured: 'landscape',
          remembered: 'portrait',
          carriedOver: 'portrait',
          portraitHinted: true,
        }),
      ).toBe('landscape');
      expect(
        resolveVideoOrientation({
          ...none,
          remembered: 'landscape',
          carriedOver: 'portrait',
          portraitHinted: true,
        }),
      ).toBe('landscape');
      expect(
        resolveVideoOrientation({
          ...none,
          carriedOver: 'landscape',
          portraitHinted: true,
        }),
      ).toBe('landscape');
      expect(resolveVideoOrientation({ ...none, portraitHinted: true })).toBe(
        'portrait',
      );
      expect(resolveVideoOrientation(none)).toBeNull();
    });
  });

  describe('shouldEnterVerticalImmersive & canReenterVerticalImmersive', () => {
    const base = {
      viewportMatches: true,
      orientation: 'portrait' as const,
      dismissed: false,
    };

    it('enters only on a matching viewport with a portrait orientation', () => {
      expect(shouldEnterVerticalImmersive(base)).toBe(true);
      expect(canReenterVerticalImmersive(base)).toBe(false);
      expect(
        shouldEnterVerticalImmersive({ ...base, viewportMatches: false }),
      ).toBe(false);
      expect(
        shouldEnterVerticalImmersive({ ...base, orientation: 'landscape' }),
      ).toBe(false);
      expect(shouldEnterVerticalImmersive({ ...base, orientation: null })).toBe(
        false,
      );
    });

    it('offers reentry only for a manually dismissed portrait video', () => {
      const dismissed = { ...base, dismissed: true };
      expect(shouldEnterVerticalImmersive(dismissed)).toBe(false);
      expect(canReenterVerticalImmersive(dismissed)).toBe(true);
      expect(
        canReenterVerticalImmersive({ ...dismissed, viewportMatches: false }),
      ).toBe(false);
      expect(
        canReenterVerticalImmersive({ ...dismissed, orientation: 'landscape' }),
      ).toBe(false);
    });

    it('enters immersive on matching viewport when fullscreenIntent is true regardless of orientation or dismissal', () => {
      expect(
        shouldEnterVerticalImmersive({
          viewportMatches: true,
          orientation: 'landscape',
          dismissed: false,
          fullscreenIntent: true,
        }),
      ).toBe(true);
      expect(
        shouldEnterVerticalImmersive({
          viewportMatches: true,
          orientation: null,
          dismissed: false,
          fullscreenIntent: true,
        }),
      ).toBe(true);
      expect(
        shouldEnterVerticalImmersive({
          viewportMatches: true,
          orientation: 'portrait',
          dismissed: true,
          fullscreenIntent: true,
        }),
      ).toBe(true);
      expect(
        canReenterVerticalImmersive({
          viewportMatches: true,
          orientation: 'portrait',
          dismissed: true,
          fullscreenIntent: true,
        }),
      ).toBe(false);
      expect(
        shouldEnterVerticalImmersive({
          viewportMatches: false,
          orientation: 'landscape',
          dismissed: false,
          fullscreenIntent: true,
        }),
      ).toBe(false);
    });
  });

  describe('shouldUseWebFullscreen & resolveImmersiveExitAction', () => {
    it('uses web fullscreen only when fullscreenIntent is active on a non-portrait viewport', () => {
      expect(
        shouldUseWebFullscreen({
          viewportMatches: false,
          fullscreenIntent: true,
        }),
      ).toBe(true);
      expect(
        shouldUseWebFullscreen({
          viewportMatches: true,
          fullscreenIntent: true,
        }),
      ).toBe(false);
      expect(
        shouldUseWebFullscreen({
          viewportMatches: false,
          fullscreenIntent: false,
        }),
      ).toBe(false);
    });

    it('applies rotation fullscreen only while the viewport is not portrait', () => {
      const input = { fullscreenIntent: false, rotationFullscreen: true };
      expect(shouldUseWebFullscreen({ ...input, viewportMatches: false })).toBe(
        true,
      );
      expect(shouldUseWebFullscreen({ ...input, viewportMatches: true })).toBe(
        false,
      );
    });

    it('clears only fullscreenIntent for intent-driven immersive and keeps manual dismissal for auto-immersive', () => {
      expect(
        resolveImmersiveExitAction({
          viewportMatches: true,
          orientation: 'landscape',
          dismissed: false,
          fullscreenIntent: true,
        }),
      ).toEqual({
        clearFullscreenIntent: true,
        dismissAutoImmersive: false,
      });
      expect(
        resolveImmersiveExitAction({
          viewportMatches: true,
          orientation: 'portrait',
          dismissed: true,
          fullscreenIntent: true,
        }),
      ).toEqual({
        clearFullscreenIntent: true,
        dismissAutoImmersive: false,
      });
      expect(
        resolveImmersiveExitAction({
          viewportMatches: true,
          orientation: 'portrait',
          dismissed: false,
          fullscreenIntent: false,
        }),
      ).toEqual({
        clearFullscreenIntent: false,
        dismissAutoImmersive: true,
      });
      expect(
        resolveImmersiveExitAction({
          viewportMatches: true,
          orientation: 'portrait',
          dismissed: false,
          fullscreenIntent: true,
        }),
      ).toEqual({
        clearFullscreenIntent: true,
        dismissAutoImmersive: true,
      });
    });
  });

  describe('resolveVerticalSwipeLock', () => {
    it('stays unlocked within 10px threshold', () => {
      expect(resolveVerticalSwipeLock(0, 0)).toBeNull();
      expect(resolveVerticalSwipeLock(5, 10)).toBeNull();
      expect(resolveVerticalSwipeLock(10, 5)).toBeNull();
    });

    it('locks vertical only when |dy| > 10 and |dy| > |dx|', () => {
      expect(resolveVerticalSwipeLock(3, -15)).toBe('vertical');
      expect(resolveVerticalSwipeLock(-8, 20)).toBe('vertical');
      expect(resolveVerticalSwipeLock(15, 15)).toBe('horizontal');
      expect(resolveVerticalSwipeLock(20, 12)).toBe('horizontal');
    });
  });

  describe('resolveVerticalSwipeAction', () => {
    it('commits next on swipe up and prev on swipe down past 18% height', () => {
      expect(resolveVerticalSwipeAction(-160, 0, 800)).toBe('next');
      expect(resolveVerticalSwipeAction(160, 0, 800)).toBe('prev');
      expect(resolveVerticalSwipeAction(-100, -0.1, 800)).toBeNull();
      expect(resolveVerticalSwipeAction(100, 0.1, 800)).toBeNull();
    });

    it('commits on fast same-direction flick but ignores opposite-direction flick', () => {
      expect(resolveVerticalSwipeAction(-40, -0.6, 800)).toBe('next');
      expect(resolveVerticalSwipeAction(40, 0.6, 800)).toBe('prev');
      expect(resolveVerticalSwipeAction(-40, 0.8, 800)).toBeNull();
      expect(resolveVerticalSwipeAction(40, -0.8, 800)).toBeNull();
    });

    it('ignores tiny displacement below lock threshold', () => {
      expect(resolveVerticalSwipeAction(-8, -1.2, 800)).toBeNull();
    });
  });
});
