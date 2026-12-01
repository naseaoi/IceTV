import { act, renderHook } from '@testing-library/react';

import { useVerticalImmersive } from './useVerticalImmersive';

function createMockMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<() => void>();
  const mql = {
    get matches() {
      return matches;
    },
    media: '(pointer: coarse) and (orientation: portrait)',
    addEventListener: (_event: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_event: string, listener: () => void) => {
      listeners.delete(listener);
    },
  };

  return {
    matchMedia: jest.fn(() => mql as unknown as MediaQueryList),
    setMatches(next: boolean) {
      matches = next;
      listeners.forEach((listener) => listener());
    },
  };
}

function setVideoDimensions(
  video: HTMLVideoElement,
  width: number,
  height: number,
) {
  Object.defineProperty(video, 'videoWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(video, 'videoHeight', {
    configurable: true,
    value: height,
  });
}

describe('useVerticalImmersive', () => {
  const originalMatchMedia = window.matchMedia;
  const originalInnerWidth = window.innerWidth;

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390,
    });
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
  });

  it('enters immersive on portrait video metadata and exits on landscape video resize', () => {
    const media = createMockMatchMedia(true);
    window.matchMedia = media.matchMedia;

    const container = document.createElement('div');
    const video = document.createElement('video');
    setVideoDimensions(video, 0, 0);
    container.appendChild(video);

    const { result } = renderHook(
      ({ source, id }) =>
        useVerticalImmersive({
          artRef: { current: container },
          source,
          id,
        }),
      { initialProps: { source: 'changzhang', id: '150135' } },
    );

    expect(result.current.immersive).toBe(false);

    act(() => {
      setVideoDimensions(video, 720, 1280);
      video.dispatchEvent(new Event('loadedmetadata'));
    });

    expect(result.current.immersive).toBe(true);
    expect(result.current.canReenter).toBe(false);

    act(() => {
      setVideoDimensions(video, 1920, 1080);
      video.dispatchEvent(new Event('resize'));
    });

    expect(result.current.immersive).toBe(false);
    expect(result.current.canReenter).toBe(false);
  });

  it('tracks manual exit per work and supports reenter', () => {
    const media = createMockMatchMedia(true);
    window.matchMedia = media.matchMedia;

    const container = document.createElement('div');
    const video = document.createElement('video');
    setVideoDimensions(video, 720, 1280);
    container.appendChild(video);

    const { result } = renderHook(() =>
      useVerticalImmersive({
        artRef: { current: container },
        source: 'changzhang',
        id: '150135',
      }),
    );

    expect(result.current.immersive).toBe(true);

    act(() => {
      result.current.exitManually();
    });

    expect(result.current.immersive).toBe(false);
    expect(result.current.canReenter).toBe(true);

    act(() => {
      result.current.reenter();
    });

    expect(result.current.immersive).toBe(true);
    expect(result.current.canReenter).toBe(false);
  });

  it('exits on orientation change without marking manual exit and reenters on portrait', () => {
    const media = createMockMatchMedia(true);
    window.matchMedia = media.matchMedia;

    const container = document.createElement('div');
    const video = document.createElement('video');
    setVideoDimensions(video, 720, 1280);
    container.appendChild(video);

    const { result } = renderHook(() =>
      useVerticalImmersive({
        artRef: { current: container },
        source: 'changzhang',
        id: '150135',
      }),
    );

    expect(result.current.immersive).toBe(true);

    act(() => {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 844,
      });
      media.setMatches(false);
      window.dispatchEvent(new Event('resize'));
    });

    expect(result.current.immersive).toBe(false);

    act(() => {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 390,
      });
      media.setMatches(true);
      window.dispatchEvent(new Event('resize'));
    });

    expect(result.current.immersive).toBe(true);
  });

  it('resets old dimensions on source switch and re-evaluates on new metadata', () => {
    const media = createMockMatchMedia(true);
    window.matchMedia = media.matchMedia;

    const container = document.createElement('div');
    const video = document.createElement('video');
    setVideoDimensions(video, 720, 1280);
    container.appendChild(video);
    const artRef = { current: container };

    const { result, rerender } = renderHook(
      ({ source, id }) =>
        useVerticalImmersive({
          artRef,
          source,
          id,
        }),
      { initialProps: { source: 'changzhang', id: '150135' } },
    );

    expect(result.current.immersive).toBe(true);

    // 换源后清空旧尺寸，等新视频元数据落定后再按新视频判断
    rerender({ source: 'other', id: '200' });
    expect(result.current.immersive).toBe(false);

    act(() => {
      setVideoDimensions(video, 720, 1280);
      video.dispatchEvent(new Event('loadedmetadata'));
    });

    expect(result.current.immersive).toBe(true);
  });
});
