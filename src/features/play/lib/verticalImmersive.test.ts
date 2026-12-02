import {
  canReenterVerticalImmersive,
  getVerticalImmersiveWorkKey,
  isPortraitVideo,
  resolveVerticalSwipeAction,
  resolveVerticalSwipeLock,
  resolveVideoOrientation,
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
      portraitByContentKind: false,
    };

    it('prefers measurement, then memory, then carry-over, then content kind', () => {
      expect(
        resolveVideoOrientation({
          measured: 'landscape',
          remembered: 'portrait',
          carriedOver: 'portrait',
          portraitByContentKind: true,
        }),
      ).toBe('landscape');
      expect(
        resolveVideoOrientation({
          ...none,
          remembered: 'landscape',
          carriedOver: 'portrait',
          portraitByContentKind: true,
        }),
      ).toBe('landscape');
      expect(
        resolveVideoOrientation({
          ...none,
          carriedOver: 'landscape',
          portraitByContentKind: true,
        }),
      ).toBe('landscape');
      expect(
        resolveVideoOrientation({ ...none, portraitByContentKind: true }),
      ).toBe('portrait');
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
