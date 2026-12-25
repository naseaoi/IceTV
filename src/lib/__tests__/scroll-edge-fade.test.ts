import {
  getHorizontalScrollMaskStyle,
  getVerticalScrollMaskStyle,
} from '@/lib/scroll-edge-fade';

describe('getVerticalScrollMaskStyle', () => {
  it.each([
    [false, false, undefined],
    [true, false, 'transparent 0, #000 2rem, #000 100%'],
    [false, true, '#000 0, #000 calc(100% - 2rem), transparent 100%'],
    [
      true,
      true,
      'transparent 0, #000 2rem, #000 calc(100% - 2rem), transparent 100%',
    ],
  ])('returns the matching vertical mask', (top, bottom, expected) => {
    const style = getVerticalScrollMaskStyle(top, bottom);

    if (!expected) {
      expect(style).toBeUndefined();
      return;
    }

    expect(style?.maskImage).toContain(expected);
    expect(style?.WebkitMaskImage).toBe(style?.maskImage);
  });
});

describe('getHorizontalScrollMaskStyle', () => {
  it('只在仍有内容的一侧淡出', () => {
    expect(getHorizontalScrollMaskStyle(false, false)).toBeUndefined();
    expect(getHorizontalScrollMaskStyle(false, true)?.maskImage).toBe(
      'linear-gradient(to right, #000 0, #000 calc(100% - 1.5rem), transparent 100%)',
    );
    expect(getHorizontalScrollMaskStyle(true, false)?.maskImage).toBe(
      'linear-gradient(to right, transparent 0, #000 1.5rem, #000 100%)',
    );
  });
});
