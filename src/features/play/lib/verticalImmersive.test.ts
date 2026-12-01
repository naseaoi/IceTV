import {
  canReenterVerticalImmersive,
  getVerticalImmersiveWorkKey,
  isMobilePortraitViewport,
  isPortraitVideo,
  resolveVerticalSwipeAction,
  resolveVerticalSwipeLock,
  shouldEnterVerticalImmersive,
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

  describe('isMobilePortraitViewport', () => {
    it('requires coarse portrait media match and width < 768', () => {
      expect(isMobilePortraitViewport(true, 390)).toBe(true);
      expect(isMobilePortraitViewport(true, 767)).toBe(true);
      expect(isMobilePortraitViewport(true, 768)).toBe(false);
      expect(isMobilePortraitViewport(true, 1024)).toBe(false);
      expect(isMobilePortraitViewport(false, 390)).toBe(false);
      expect(isMobilePortraitViewport(true, 0)).toBe(false);
    });
  });

  describe('shouldEnterVerticalImmersive & canReenterVerticalImmersive', () => {
    const baseInput = {
      coarsePortraitMatches: true,
      viewportWidth: 390,
      videoWidth: 720,
      videoHeight: 1280,
      workKey: getVerticalImmersiveWorkKey('changzhang', '150135'),
      dismissedWorkKeys: new Set<string>(),
    };

    it('enters when all conditions match and work is not dismissed', () => {
      expect(shouldEnterVerticalImmersive(baseInput)).toBe(true);
      expect(canReenterVerticalImmersive(baseInput)).toBe(false);
    });

    it('does not enter when current work was manually dismissed, but allows reenter', () => {
      const input = {
        ...baseInput,
        dismissedWorkKeys: new Set(['changzhang+150135']),
      };
      expect(shouldEnterVerticalImmersive(input)).toBe(false);
      expect(canReenterVerticalImmersive(input)).toBe(true);
    });

    it('does not block other works when a different work was dismissed', () => {
      const input = {
        ...baseInput,
        dismissedWorkKeys: new Set(['other+999']),
      };
      expect(shouldEnterVerticalImmersive(input)).toBe(true);
      expect(canReenterVerticalImmersive(input)).toBe(false);
    });

    it('exits automatically on landscape viewport or landscape video', () => {
      expect(
        shouldEnterVerticalImmersive({
          ...baseInput,
          coarsePortraitMatches: false,
        }),
      ).toBe(false);
      expect(
        shouldEnterVerticalImmersive({
          ...baseInput,
          viewportWidth: 844,
        }),
      ).toBe(false);
      expect(
        shouldEnterVerticalImmersive({
          ...baseInput,
          videoWidth: 1920,
          videoHeight: 1080,
        }),
      ).toBe(false);
      expect(
        canReenterVerticalImmersive({
          ...baseInput,
          videoWidth: 1920,
          videoHeight: 1080,
          dismissedWorkKeys: new Set(['changzhang+150135']),
        }),
      ).toBe(false);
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
