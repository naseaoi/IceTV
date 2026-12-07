import { act, renderHook } from '@testing-library/react';
import type Artplayer from 'artplayer';

import { saveDetailSnapshot } from '@/features/play/lib/detailSnapshot';
import {
  readVideoOrientation,
  rememberVideoOrientation,
} from '@/features/play/lib/videoOrientationMemory';
import type { SearchResult } from '@/lib/types';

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

interface HookProps {
  source?: string;
  id?: string;
  title?: string;
  detail?: { type_name?: string } | null;
  portraitHint?: boolean;
  fullscreenIntent?: boolean;
  onClearFullscreenIntent?: () => void;
  artPlayer?: Artplayer | null;
  artPlayerRef?: { current: Artplayer | null };
}

function createMockArtPlayer() {
  let fullscreenWeb = false;
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const player = {
    isDestroy: false,
    get fullscreenWeb() {
      return fullscreenWeb;
    },
    set fullscreenWeb(value: boolean) {
      fullscreenWeb = value;
      listeners.get('fullscreenWeb')?.forEach((fn) => fn(value));
    },
    on(event: string, fn: (...args: unknown[]) => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
    },
    off(event: string, fn: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(fn);
    },
  };
  return player as unknown as Artplayer;
}

describe('useVerticalImmersive', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  function setup(
    initialProps: HookProps = {},
    { viewport = true, width = 0, height = 0 } = {},
  ) {
    const media = createMockMatchMedia(viewport);
    window.matchMedia = media.matchMedia;
    const container = document.createElement('div');
    const video = document.createElement('video');
    setVideoDimensions(video, width, height);
    container.appendChild(video);
    const artRef = { current: container };
    const hook = renderHook(
      (props: HookProps) =>
        useVerticalImmersive({
          artRef,
          artPlayerRef: props.artPlayerRef,
          artPlayer: props.artPlayer,
          source: props.source ?? 'changzhang',
          id: props.id ?? '150135',
          title: props.title ?? '',
          detail: props.detail ?? null,
          portraitHint: props.portraitHint ?? false,
          fullscreenIntent: props.fullscreenIntent,
          onClearFullscreenIntent: props.onClearFullscreenIntent,
        }),
      { initialProps },
    );
    const emitDimensions = (w: number, h: number, event = 'loadedmetadata') =>
      act(() => {
        setVideoDimensions(video, w, h);
        video.dispatchEvent(new Event(event));
      });
    return { ...hook, media, emitDimensions };
  }

  it('enters on portrait metadata, exits on landscape resize and remembers the measurement', () => {
    const { result, emitDimensions } = setup();
    expect(result.current.immersive).toBe(false);

    emitDimensions(720, 1280);
    expect(result.current.immersive).toBe(true);
    expect(readVideoOrientation('changzhang', '150135')).toBe('portrait');

    emitDimensions(1920, 1080, 'resize');
    expect(result.current.immersive).toBe(false);
    expect(result.current.canReenter).toBe(false);
    expect(readVideoOrientation('changzhang', '150135')).toBe('landscape');
  });

  it('enters before metadata from a portrait hint or a non-film detail', () => {
    expect(setup({ portraitHint: true }).result.current.immersive).toBe(true);

    expect(
      setup({ id: 'drama', detail: { type_name: '短剧' } }).result.current
        .immersive,
    ).toBe(true);
    expect(
      setup({ id: 'film', detail: { type_name: '动作片' } }).result.current
        .immersive,
    ).toBe(false);
  });

  it('uses the saved detail snapshot classification before detail arrives, and yields to memory or fresh detail', () => {
    const createSnapshot = (id: string, type_name: string): SearchResult => ({
      id,
      title: '测试',
      poster: '',
      episodes: ['https://example.com/1.m3u8'],
      episodes_titles: ['第1集'],
      source: 'changzhang',
      source_name: '厂长',
      year: '2026',
      type_name,
    });
    saveDetailSnapshot(
      'changzhang',
      'snap-drama',
      createSnapshot('snap-drama', '短剧'),
    );
    saveDetailSnapshot(
      'changzhang',
      'snap-film',
      createSnapshot('snap-film', '电影'),
    );

    const dramaHook = setup({ id: 'snap-drama', detail: null });
    expect(dramaHook.result.current.immersive).toBe(true);

    // 真实详情晚到并改判为普通影片时，立即覆盖快照判定
    dramaHook.rerender({ id: 'snap-drama', detail: { type_name: '电影' } });
    expect(dramaHook.result.current.immersive).toBe(false);

    expect(
      setup({ id: 'snap-film', detail: null }).result.current.immersive,
    ).toBe(false);

    // 实测横版记忆优先于短剧快照
    rememberVideoOrientation('changzhang', 'snap-drama', 'landscape');
    expect(
      setup({ id: 'snap-drama', detail: null }).result.current.immersive,
    ).toBe(false);
  });

  it('lets a measured landscape video override the portrait hint', () => {
    const { result, emitDimensions } = setup({ portraitHint: true });
    expect(result.current.immersive).toBe(true);

    emitDimensions(1920, 1080);
    expect(result.current.immersive).toBe(false);
    expect(readVideoOrientation('changzhang', '150135')).toBe('landscape');
  });

  it('switches to the normal page manually and back', () => {
    const { result } = setup({}, { width: 720, height: 1280 });
    expect(result.current.immersive).toBe(true);

    act(() => result.current.exitManually());
    expect(result.current.immersive).toBe(false);
    expect(result.current.canReenter).toBe(true);

    act(() => result.current.reenter());
    expect(result.current.immersive).toBe(true);
    expect(result.current.canReenter).toBe(false);
  });

  it('keeps a manual switch made before the title arrived across a later source switch', () => {
    const { result, rerender } = setup({ title: '', portraitHint: true });
    expect(result.current.immersive).toBe(true);

    act(() => result.current.exitManually());
    rerender({ title: '短剧A', portraitHint: true });
    expect(result.current.immersive).toBe(false);

    rerender({
      source: 'other',
      id: '200',
      title: '短剧A',
      portraitHint: true,
    });
    expect(result.current.immersive).toBe(false);
    expect(result.current.canReenter).toBe(true);
  });

  it('follows the touch portrait media query, leaving on landscape and returning on portrait', () => {
    const { result, media } = setup({}, { width: 720, height: 1280 });
    expect(result.current.immersive).toBe(true);

    act(() => media.setMatches(false));
    expect(result.current.immersive).toBe(false);
    expect(result.current.canReenter).toBe(false);

    act(() => media.setMatches(true));
    expect(result.current.immersive).toBe(true);
  });

  it('keeps the orientation and the manual choice across a source switch of the same work', () => {
    const { result, rerender, emitDimensions } = setup(
      { title: '短剧A' },
      { width: 720, height: 1280 },
    );
    expect(result.current.immersive).toBe(true);

    // 新源元数据到达前沿用上一源的实测；旧元素残留的宽高不记到新源名下
    rerender({ source: 'other', id: '200', title: '短剧A' });
    expect(result.current.immersive).toBe(true);
    expect(readVideoOrientation('other', '200')).toBeNull();

    emitDimensions(1920, 1080);
    expect(result.current.immersive).toBe(false);
    expect(readVideoOrientation('other', '200')).toBe('landscape');

    emitDimensions(720, 1280);
    act(() => result.current.exitManually());
    rerender({ source: 'third', id: '300', title: '短剧A' });
    emitDimensions(720, 1280);
    expect(result.current.immersive).toBe(false);
    expect(result.current.canReenter).toBe(true);
  });

  it('ignores legacy unmeasured entries and persists only measured orientation', () => {
    window.localStorage.setItem(
      'icetv-video-orientation',
      JSON.stringify({ 'changzhang+150135': { o: 'p' } }),
    );
    expect(readVideoOrientation('changzhang', '150135')).toBeNull();
    const { result, emitDimensions } = setup();
    expect(result.current.immersive).toBe(false);

    emitDimensions(720, 1280);
    expect(readVideoOrientation('changzhang', '150135')).toBe('portrait');
    expect(
      JSON.parse(window.localStorage.getItem('icetv-video-orientation')!),
    ).toEqual({ 'changzhang+150135': { o: 'p', measured: 1 } });
  });

  it.each([
    { portraitHint: true, detail: null },
    { portraitHint: false, detail: { type_name: '短剧' } },
    { portraitHint: true, detail: { type_name: '短剧' } },
  ])(
    'keeps the previous source landscape measurement ahead of weak hints: %j',
    (hints) => {
      const { result, rerender, emitDimensions } = setup({
        source: 'a',
        id: '1',
        title: '短剧A',
        ...hints,
      });
      emitDimensions(1920, 1080);
      expect(result.current.immersive).toBe(false);

      rerender({ source: 'b', id: '2', title: '短剧A', ...hints });
      expect(result.current.immersive).toBe(false);
      expect(result.current.canReenter).toBe(false);
      expect(readVideoOrientation('b', '2')).toBeNull();

      emitDimensions(720, 1280);
      expect(result.current.immersive).toBe(true);
    },
  );

  it('prefers measured landscape memory over the URL hint', () => {
    rememberVideoOrientation('changzhang', '150135', 'landscape');
    expect(setup({ portraitHint: true }).result.current.immersive).toBe(false);
  });

  it('does not carry the orientation over to a different work', () => {
    const { result, rerender } = setup(
      { title: '短剧A' },
      { width: 720, height: 1280 },
    );
    expect(result.current.immersive).toBe(true);

    rerender({ source: 'other', id: '200', title: '电影B' });
    expect(result.current.immersive).toBe(false);
  });

  describe('无容器全屏环境下的全屏意图同步', () => {
    const originalExit = Object.getOwnPropertyDescriptor(
      document,
      'exitFullscreen',
    );
    const originalEnabled = Object.getOwnPropertyDescriptor(
      document,
      'fullscreenEnabled',
    );

    const setContainerFullscreen = (enabled: boolean) => {
      Object.defineProperty(document, 'exitFullscreen', {
        configurable: true,
        value: jest.fn(),
      });
      Object.defineProperty(document, 'fullscreenEnabled', {
        configurable: true,
        value: enabled,
      });
    };

    beforeEach(() => {
      setContainerFullscreen(false);
    });

    afterEach(() => {
      if (originalExit) {
        Object.defineProperty(document, 'exitFullscreen', originalExit);
      } else {
        Reflect.deleteProperty(document, 'exitFullscreen');
      }
      if (originalEnabled) {
        Object.defineProperty(document, 'fullscreenEnabled', originalEnabled);
      } else {
        Reflect.deleteProperty(document, 'fullscreenEnabled');
      }
    });

    it('横版视频竖屏意图进沉浸，转横屏切网页全屏，转回竖屏回沉浸且不清除意图', () => {
      const player = createMockArtPlayer();
      const artPlayerRef = { current: player };
      const onClearFullscreenIntent = jest.fn();
      const { result, media, rerender } = setup(
        {
          artPlayer: player,
          artPlayerRef,
          fullscreenIntent: false,
          onClearFullscreenIntent,
        },
        { viewport: true, width: 1920, height: 1080 },
      );

      expect(result.current.immersive).toBe(false);
      expect(player.fullscreenWeb).toBe(false);

      rerender({
        artPlayer: player,
        artPlayerRef,
        fullscreenIntent: true,
        onClearFullscreenIntent,
      });
      expect(result.current.immersive).toBe(true);
      expect(player.fullscreenWeb).toBe(false);

      // 竖→横：自动进网页全屏
      act(() => media.setMatches(false));
      expect(result.current.immersive).toBe(false);
      expect(player.fullscreenWeb).toBe(true);
      expect(onClearFullscreenIntent).not.toHaveBeenCalled();

      // 横→竖：自动退网页全屏并回沉浸，不清除意图
      act(() => media.setMatches(true));
      expect(result.current.immersive).toBe(true);
      expect(player.fullscreenWeb).toBe(false);
      expect(onClearFullscreenIntent).not.toHaveBeenCalled();

      // 沉浸中退出：只清意图，不写手动切回记录
      act(() => result.current.switchToNormal());
      expect(onClearFullscreenIntent).toHaveBeenCalledTimes(1);
      rerender({
        artPlayer: player,
        artPlayerRef,
        fullscreenIntent: false,
        onClearFullscreenIntent,
      });
      expect(result.current.immersive).toBe(false);
      expect(result.current.canReenter).toBe(false);
    });

    it('横屏网页全屏中外部退出时清除意图；销毁重建播放器时不清除并在新实例恢复网页全屏', () => {
      const player1 = createMockArtPlayer();
      const artPlayerRef: { current: Artplayer | null } = { current: player1 };
      const onClearFullscreenIntent = jest.fn();
      const { rerender } = setup(
        {
          artPlayer: player1,
          artPlayerRef,
          fullscreenIntent: true,
          onClearFullscreenIntent,
        },
        { viewport: false, width: 1920, height: 1080 },
      );

      expect(player1.fullscreenWeb).toBe(true);

      // 模拟 cleanupPlayer 销毁旧播放器：先置空 ref 再退网页全屏
      act(() => {
        artPlayerRef.current = null;
        player1.fullscreenWeb = false;
      });
      expect(onClearFullscreenIntent).not.toHaveBeenCalled();

      // 新播放器就绪后自动同步为网页全屏
      const player2 = createMockArtPlayer();
      artPlayerRef.current = player2;
      rerender({
        artPlayer: player2,
        artPlayerRef,
        fullscreenIntent: true,
        onClearFullscreenIntent,
      });
      expect(player2.fullscreenWeb).toBe(true);

      // 外部（如 Artplayer 自身）退出网页全屏时清除意图
      act(() => {
        player2.fullscreenWeb = false;
      });
      expect(onClearFullscreenIntent).toHaveBeenCalledTimes(1);
    });

    it('竖版视频手动切回后再凭意图进沉浸，退出只清意图且保留手动切回入口', () => {
      const player = createMockArtPlayer();
      const artPlayerRef = { current: player };
      const onClearFullscreenIntent = jest.fn();
      const { result, rerender } = setup(
        {
          artPlayer: player,
          artPlayerRef,
          fullscreenIntent: false,
          onClearFullscreenIntent,
        },
        { viewport: true, width: 720, height: 1280 },
      );

      expect(result.current.immersive).toBe(true);
      act(() => result.current.switchToNormal());
      expect(result.current.immersive).toBe(false);
      expect(result.current.canReenter).toBe(true);
      expect(onClearFullscreenIntent).not.toHaveBeenCalled();

      rerender({
        artPlayer: player,
        artPlayerRef,
        fullscreenIntent: true,
        onClearFullscreenIntent,
      });
      expect(result.current.immersive).toBe(true);
      expect(result.current.canReenter).toBe(false);

      act(() => result.current.switchToNormal());
      expect(onClearFullscreenIntent).toHaveBeenCalledTimes(1);
      rerender({
        artPlayer: player,
        artPlayerRef,
        fullscreenIntent: false,
        onClearFullscreenIntent,
      });
      expect(result.current.immersive).toBe(false);
      expect(result.current.canReenter).toBe(true);
    });

    it('支持容器全屏时不干涉内置网页全屏', () => {
      setContainerFullscreen(true);
      const player = createMockArtPlayer();
      player.fullscreenWeb = true;
      const artPlayerRef = { current: player };
      const onClearFullscreenIntent = jest.fn();
      setup(
        {
          artPlayer: player,
          artPlayerRef,
          fullscreenIntent: false,
          onClearFullscreenIntent,
        },
        { viewport: false, width: 1920, height: 1080 },
      );

      expect(player.fullscreenWeb).toBe(true);
      act(() => {
        player.fullscreenWeb = false;
      });
      expect(onClearFullscreenIntent).not.toHaveBeenCalled();
    });
  });
});
