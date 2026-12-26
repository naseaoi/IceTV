import { act, renderHook } from '@testing-library/react';
import type Artplayer from 'artplayer';

import {
  type PlayerFullscreenMode,
  useRotationFullscreen,
} from './useRotationFullscreen';

jest.mock('@/lib/player-utils', () => ({
  supportsContainerFullscreen: jest.fn(() => false),
}));

const { supportsContainerFullscreen } = jest.requireMock(
  '@/lib/player-utils',
) as { supportsContainerFullscreen: jest.Mock };

describe('useRotationFullscreen', () => {
  const originalMatchMedia = window.matchMedia;
  let landscape = false;
  let listeners: Set<() => void>;

  beforeEach(() => {
    landscape = false;
    listeners = new Set();
    supportsContainerFullscreen.mockReturnValue(false);
    window.matchMedia = jest.fn(
      () =>
        ({
          get matches() {
            return landscape;
          },
          addEventListener: (_: string, fn: () => void) => listeners.add(fn),
          removeEventListener: (_: string, fn: () => void) =>
            listeners.delete(fn),
        }) as unknown as MediaQueryList,
    );
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    document.body.innerHTML = '';
  });

  const rotate = (next: boolean) =>
    act(() => {
      landscape = next;
      listeners.forEach((fn) => fn());
    });

  function setup({
    mode = 'none' as PlayerFullscreenMode,
    loading = false,
    paused = false,
    width = 1920,
    height = 1080,
  } = {}) {
    const video = document.createElement('video');
    const state = { paused, width, height };
    Object.defineProperties(video, {
      paused: { get: () => state.paused },
      videoWidth: { get: () => state.width },
      videoHeight: { get: () => state.height },
    });
    document.body.appendChild(video);
    const onEnter = jest.fn();
    const onExit = jest.fn();
    renderHook(() =>
      useRotationFullscreen({
        artPlayerRef: { current: { video } as unknown as Artplayer },
        mode,
        loading,
        onEnter,
        onExit,
      }),
    );
    return { video, state, onEnter, onExit };
  }

  it('播放横版视频时转横进入全屏', () => {
    const { onEnter } = setup();
    rotate(true);
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['用户已暂停', { paused: true }],
    ['竖版视频', { width: 720, height: 1280 }],
    ['已手动全屏', { mode: 'manual' as const }],
  ])('%s时转横不进入全屏', (_, options) => {
    const { onEnter } = setup(options);
    rotate(true);
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('弹窗打开或正在输入时转横不打断', () => {
    const { onEnter } = setup();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    rotate(true);
    dialog.remove();
    rotate(false);

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    rotate(true);
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('加载中转横，开始播放后才进入；期间转回竖屏则取消', () => {
    const { video, state, onEnter } = setup({
      loading: true,
      paused: true,
      width: 0,
      height: 0,
    });
    rotate(true);
    expect(onEnter).not.toHaveBeenCalled();
    rotate(false);
    Object.assign(state, { paused: false, width: 1920, height: 1080 });
    act(() => void video.dispatchEvent(new Event('playing')));
    expect(onEnter).not.toHaveBeenCalled();

    Object.assign(state, { paused: true });
    rotate(true);
    Object.assign(state, { paused: false });
    act(() => void video.dispatchEvent(new Event('playing')));
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  it('转回竖屏只退出转屏带入的全屏', () => {
    landscape = true;
    const auto = setup({ mode: 'auto' });
    const manual = setup({ mode: 'manual' });
    rotate(false);
    expect(auto.onExit).toHaveBeenCalledTimes(1);
    expect(manual.onExit).not.toHaveBeenCalled();
  });

  it('支持容器全屏时不介入', () => {
    supportsContainerFullscreen.mockReturnValue(true);
    const { onEnter } = setup();
    rotate(true);
    expect(onEnter).not.toHaveBeenCalled();
  });
});
