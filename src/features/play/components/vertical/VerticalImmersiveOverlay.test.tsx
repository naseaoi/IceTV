import { act, fireEvent, render, screen } from '@testing-library/react';
import type Artplayer from 'artplayer';

import { VerticalImmersiveOverlay } from '@/features/play/components/vertical/VerticalImmersiveOverlay';
import { PartyContext } from '@/features/watch-party/hooks/party-context';
import { PartyProgressGuard } from '@/features/watch-party/lib/party-progress';
import type {
  PartySession,
  PartyState,
} from '@/features/watch-party/lib/party-session';
import type { PartyMessage } from '@/features/watch-party/types';
import { usePlayerKeyboard } from '@/hooks/usePlayerKeyboard';
import { DEFAULT_RUNTIME_CONFIG } from '@/lib/runtime-config';

let mockRuntimeConfig = {
  ...DEFAULT_RUNTIME_CONFIG,
  ENABLE_DANMAKU: true,
  ENABLE_USER_DANMAKU: true,
};

jest.mock('@/components/RuntimeConfigProvider', () => ({
  useRuntimeConfig: () => mockRuntimeConfig,
}));

function KeyboardBindings({
  artPlayerRef,
}: {
  artPlayerRef: { current: Artplayer | null };
}) {
  usePlayerKeyboard({ artPlayerRef });
  return null;
}

function firePointer(
  slider: HTMLElement,
  type: string,
  clientX: number,
  pointerId = 1,
  options: { isPrimary?: boolean; button?: number } = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    clientX,
    button: options.button ?? 0,
  });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: options.isPrimary ?? true },
  });
  fireEvent(slider, event);
}

function prepareProgress(video: HTMLVideoElement) {
  Object.defineProperty(video, 'duration', { configurable: true, value: 120 });
  video.currentTime = 10;
  fireEvent.loadedMetadata(video);
  const slider = screen.getByRole('slider', { name: '播放进度' });
  jest.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
    left: 50,
    width: 200,
  } as DOMRect);
  const captured = new Set<number>();
  slider.setPointerCapture = jest.fn((id: number) => {
    captured.add(id);
  });
  slider.hasPointerCapture = jest.fn((id: number) => captured.has(id));
  slider.releasePointerCapture = jest.fn((id: number) => {
    captured.delete(id);
  });
  return slider;
}

function renderOverlay(
  overrides: Partial<Parameters<typeof VerticalImmersiveOverlay>[0]> = {},
) {
  const host = document.createElement('div');
  const artEl = document.createElement('div');
  const video = document.createElement('video');
  artEl.appendChild(video);
  host.appendChild(artEl);
  const overlayMount = document.createElement('div');
  host.appendChild(overlayMount);
  document.body.appendChild(host);

  const playerEl = document.createElement('div');
  playerEl.className = 'art-mobile';
  const toggle = jest.fn();
  const setting = { show: false };
  const artPlayerRef = {
    current: {
      toggle,
      setting,
      isDestroy: false,
      template: { $player: playerEl },
    } as unknown as Artplayer,
  };

  const props: Parameters<typeof VerticalImmersiveOverlay>[0] = {
    artRef: { current: artEl },
    artPlayerRef,
    videoTitle: '测试短剧',
    totalEpisodes: 10,
    displayEpisodeCount: 10,
    episodesTitles: ['第1集', '第2集'],
    currentEpisodeIndex: 0,
    previousEpisodeIndex: null,
    nextEpisodeIndex: 1,
    favorited: false,
    onToggleFavorite: jest.fn(),
    danmakuEnabled: true,
    onToggleDanmaku: jest.fn(),
    onSendDanmaku: jest.fn().mockResolvedValue(true),
    isVideoLoading: false,
    hasBlockingOverlay: false,
    onEpisodeChange: jest.fn(),
    onOpenEpisodes: jest.fn(),
    onOpenSources: jest.fn(),
    onOpenReviews: jest.fn(),
    onOpenDanmakuSettings: jest.fn(),
    onBack: jest.fn(),
    onSwitchToNormal: jest.fn(),
    ...overrides,
  };

  const result = render(<VerticalImmersiveOverlay {...props} />, {
    container: overlayMount,
  });

  return {
    ...result,
    props,
    host,
    artEl,
    video,
    toggle,
    setting,
    cleanupHost: () => host.remove(),
  };
}

describe('VerticalImmersiveOverlay', () => {
  beforeEach(() => {
    mockRuntimeConfig = {
      ...DEFAULT_RUNTIME_CONFIG,
      ENABLE_DANMAKU: true,
      ENABLE_USER_DANMAKU: true,
    };
  });

  it('上滑在当前线路末集回弹，切到多季合集后可进入下一季', () => {
    const { props, rerender, artEl, cleanupHost } = renderOverlay({
      nextEpisodeIndex: null,
    });
    const swipeUp = () => {
      const end = [{ clientX: 80, clientY: 50 }];
      fireEvent.touchStart(artEl, { touches: [{ clientX: 80, clientY: 600 }] });
      fireEvent.touchMove(artEl, { touches: end });
      fireEvent.touchEnd(artEl, { changedTouches: end });
    };
    try {
      swipeUp();
      expect(props.onEpisodeChange).not.toHaveBeenCalled();
      rerender(<VerticalImmersiveOverlay {...props} nextEpisodeIndex={1} />);
      swipeUp();
      expect(props.onEpisodeChange).toHaveBeenCalledWith(1);
    } finally {
      cleanupHost();
    }
  });

  it('下滑在当前线路首集回弹，切到多季合集后可回到上一季', () => {
    const { props, rerender, artEl, cleanupHost } = renderOverlay({
      currentEpisodeIndex: 2,
      previousEpisodeIndex: null,
      nextEpisodeIndex: 3,
    });
    const swipeDown = () => {
      const end = [{ clientX: 80, clientY: 600 }];
      fireEvent.touchStart(artEl, { touches: [{ clientX: 80, clientY: 50 }] });
      fireEvent.touchMove(artEl, { touches: end });
      fireEvent.touchEnd(artEl, { changedTouches: end });
    };
    try {
      swipeDown();
      expect(props.onEpisodeChange).not.toHaveBeenCalled();
      rerender(
        <VerticalImmersiveOverlay
          {...props}
          currentEpisodeIndex={2}
          previousEpisodeIndex={1}
        />,
      );
      swipeDown();
      expect(props.onEpisodeChange).toHaveBeenCalledWith(1);
    } finally {
      cleanupHost();
    }
  });

  it('分组源无标题或纯空白按组内集号显示，纯数字标题按标题数字显示', () => {
    const groups = [
      { label: '线路1', count: 2 },
      { label: '线路2', count: 2 },
    ];
    const { props, rerender, cleanupHost } = renderOverlay({
      totalEpisodes: 4,
      displayEpisodeCount: 2,
      episodesTitles: [],
      episodeGroups: groups,
      currentEpisodeIndex: 2,
      previousEpisodeIndex: null,
      nextEpisodeIndex: 3,
    });
    try {
      expect(screen.getByText('第 1 集')).toBeInTheDocument();

      rerender(
        <VerticalImmersiveOverlay
          {...props}
          episodesTitles={['', '', '   ', '13']}
          currentEpisodeIndex={2}
        />,
      );
      expect(screen.getByText('第 1 集')).toBeInTheDocument();

      rerender(
        <VerticalImmersiveOverlay
          {...props}
          episodesTitles={['01', '02', '03', '13']}
          currentEpisodeIndex={3}
          previousEpisodeIndex={2}
          nextEpisodeIndex={null}
        />,
      );
      expect(screen.getByText('第 13 集')).toBeInTheDocument();
    } finally {
      cleanupHost();
    }
  });

  it('底部选集栏按展示集数显示：多线路单集电影只写「选集」，多线路多集按单线集数显示', () => {
    const { props, rerender, cleanupHost } = renderOverlay({
      totalEpisodes: 3,
      displayEpisodeCount: 1,
    });
    try {
      const movieButton = screen.getByRole('button', { name: '选集' });
      expect(movieButton).toHaveTextContent('选集');
      expect(movieButton).not.toHaveTextContent('共');

      rerender(
        <VerticalImmersiveOverlay
          {...props}
          totalEpisodes={24}
          displayEpisodeCount={12}
        />,
      );
      const seriesButton = screen.getByRole('button', {
        name: '选集，共 12 集',
      });
      expect(seriesButton).toHaveTextContent('选集 · 共 12 集');
    } finally {
      cleanupHost();
    }
  });

  it('首次决策期间禁用换源、选集与设置，完成后恢复', () => {
    const { props, rerender, cleanupHost } = renderOverlay({
      startupLocked: true,
    });
    try {
      for (const name of ['换源', '选集，共 10 集', '设置']) {
        const button = screen.getByRole('button', { name });
        expect(button).toBeDisabled();
        fireEvent.click(button);
      }
      expect(props.onOpenSources).not.toHaveBeenCalled();
      expect(props.onOpenEpisodes).not.toHaveBeenCalled();
      rerender(<VerticalImmersiveOverlay {...props} startupLocked={false} />);
      for (const name of ['换源', '选集，共 10 集', '设置']) {
        expect(screen.getByRole('button', { name })).toBeEnabled();
      }
      fireEvent.click(screen.getByRole('button', { name: '换源' }));
      fireEvent.click(screen.getByRole('button', { name: '选集，共 10 集' }));
      expect(props.onOpenSources).toHaveBeenCalledTimes(1);
      expect(props.onOpenEpisodes).toHaveBeenCalledTimes(1);
    } finally {
      cleanupHost();
    }
  });

  it('triggers favorite, reviews, and source actions from the right rail', () => {
    const { props, cleanupHost } = renderOverlay();
    try {
      fireEvent.click(screen.getByRole('button', { name: '收藏' }));
      fireEvent.click(screen.getByRole('button', { name: '评价' }));
      fireEvent.click(screen.getByRole('button', { name: '换源' }));

      expect(props.onToggleFavorite).toHaveBeenCalledTimes(1);
      expect(props.onOpenReviews).toHaveBeenCalledTimes(1);
      expect(props.onOpenSources).toHaveBeenCalledTimes(1);
    } finally {
      cleanupHost();
    }
  });

  it('returns to the previous page from the top-left and switches to the normal page from the top-right', () => {
    const { props, cleanupHost } = renderOverlay();
    try {
      fireEvent.click(screen.getByRole('button', { name: '返回' }));
      expect(props.onBack).toHaveBeenCalledTimes(1);
      expect(props.onSwitchToNormal).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: '切换普通播放' }));
      expect(props.onSwitchToNormal).toHaveBeenCalledTimes(1);
    } finally {
      cleanupHost();
    }
  });

  it('uses FavoriteHeartButton red heart and particle burst when favorited after click', () => {
    const { props, rerender, cleanupHost } = renderOverlay({
      favorited: false,
    });
    try {
      const button = screen.getByRole('button', { name: '收藏' });
      expect(button.querySelector('svg')).toHaveClass(
        'fill-white',
        'stroke-white',
      );
      expect(button.querySelector('.heart-particle')).toBeNull();

      fireEvent.click(button);
      rerender(<VerticalImmersiveOverlay {...props} favorited={true} />);

      const activeButton = screen.getByRole('button', { name: '取消收藏' });
      expect(activeButton.querySelector('svg')).toHaveClass(
        'fill-red-600',
        'stroke-red-600',
        'heart-like',
      );
      expect(activeButton.querySelector('.heart-ring')).not.toBeNull();
      expect(
        activeButton.querySelectorAll('.heart-particle').length,
      ).toBeGreaterThan(0);
    } finally {
      cleanupHost();
    }
  });

  it('hides the bottom danmaku bar when ENABLE_DANMAKU is false', () => {
    mockRuntimeConfig = {
      ...DEFAULT_RUNTIME_CONFIG,
      ENABLE_DANMAKU: false,
      ENABLE_USER_DANMAKU: false,
    };
    const { cleanupHost } = renderOverlay();
    try {
      expect(document.querySelector('[data-vertical-danmaku-bar]')).toBeNull();
    } finally {
      cleanupHost();
    }
  });

  it('toggles danmaku and opens danmaku settings from the bottom bar', () => {
    const { props, cleanupHost } = renderOverlay({ danmakuEnabled: true });
    try {
      fireEvent.click(screen.getByRole('button', { name: '关闭弹幕' }));
      fireEvent.click(screen.getByRole('button', { name: '弹幕设置' }));

      expect(props.onToggleDanmaku).toHaveBeenCalledTimes(1);
      expect(props.onOpenDanmakuSettings).toHaveBeenCalledTimes(1);
    } finally {
      cleanupHost();
    }
  });

  it('disables danmaku input with closed placeholder when danmaku is off', () => {
    const { cleanupHost } = renderOverlay({ danmakuEnabled: false });
    try {
      const input = screen.getByRole('textbox', { name: '弹幕内容' });
      const sendButton = screen.getByRole('button', { name: '发送' });
      expect(input).toBeDisabled();
      expect(input).toHaveAttribute('placeholder', '弹幕已关闭');
      expect(input).toHaveClass(
        'text-xs',
        'supports-[-webkit-touch-callout:none]:text-base',
      );
      expect(sendButton).toBeDisabled();
    } finally {
      cleanupHost();
    }
  });

  it('sends danmaku on Enter or click, clears and blurs on success, and keeps draft on failure', async () => {
    const onSendDanmaku = jest
      .fn<Promise<boolean>, [string]>()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const { cleanupHost } = renderOverlay({ onSendDanmaku });
    try {
      const input = screen.getByRole('textbox', {
        name: '弹幕内容',
      }) as HTMLInputElement;
      const sendButton = screen.getByRole('button', { name: '发送' });
      expect(sendButton).toBeDisabled();

      input.focus();
      fireEvent.change(input, { target: { value: '  测试  ' } });
      expect(sendButton).toBeEnabled();

      await act(async () => {
        fireEvent.keyDown(input, { key: 'Enter' });
      });

      expect(onSendDanmaku).toHaveBeenNthCalledWith(1, '测试');
      expect(input.value).toBe('');
      expect(document.activeElement).not.toBe(input);

      fireEvent.change(input, { target: { value: '失败保留' } });
      await act(async () => {
        fireEvent.click(sendButton);
      });

      expect(onSendDanmaku).toHaveBeenNthCalledWith(2, '失败保留');
      expect(input.value).toBe('失败保留');
    } finally {
      cleanupHost();
    }
  });

  it('opens the player settings panel after the click finishes and treats it as modal', () => {
    jest.useFakeTimers();
    const { video, toggle, setting, cleanupHost } = renderOverlay();
    try {
      fireEvent.click(screen.getByRole('button', { name: '设置' }));
      // 同步打开会被 ArtPlayer 的文档点击失焦判定立即关闭
      expect(setting.show).toBe(false);
      act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(setting.show).toBe(true);

      fireEvent.click(video);
      expect(toggle).not.toHaveBeenCalled();

      setting.show = false;
      fireEvent.click(video);
      expect(toggle).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      cleanupHost();
    }
  });

  it('shows elapsed and total time with stable widths, including hour-long videos', () => {
    const { video, cleanupHost } = renderOverlay();
    try {
      Object.defineProperty(video, 'duration', {
        configurable: true,
        value: 3661,
      });
      video.currentTime = 59.9;
      fireEvent.loadedMetadata(video);
      const slider = screen.getByRole('slider', { name: '播放进度' });
      expect(slider).toHaveAttribute('aria-valuetext', '00:59 / 01:01:01');
      expect(slider.previousElementSibling).toHaveTextContent('00:59');
      expect(slider.nextElementSibling).toHaveTextContent('01:01:01');
      expect(slider.previousElementSibling).toHaveStyle({ width: '8ch' });

      video.currentTime = 3600;
      fireEvent.timeUpdate(video);
      expect(slider.previousElementSibling).toHaveTextContent('01:00:00');
      expect(slider.previousElementSibling).toHaveStyle({ width: '8ch' });
    } finally {
      cleanupHost();
    }
  });

  it('previews the drag target in both labels and seeks only on release', () => {
    const { video, props, cleanupHost } = renderOverlay();
    try {
      const slider = prepareProgress(video);
      const pointer = (type: string, clientX: number) =>
        firePointer(slider, type, clientX);

      pointer('pointerdown', 100);
      expect(screen.getByRole('status')).toHaveTextContent('00:30/02:00');
      expect(slider.previousElementSibling).toHaveTextContent('00:30');
      pointer('pointermove', 150);
      expect(screen.getByRole('status')).toHaveTextContent('01:00/02:00');
      expect(slider.previousElementSibling).toHaveTextContent('01:00');
      expect(props.artPlayerRef?.current?.currentTime).toBeUndefined();

      pointer('pointermove', 200);
      pointer('pointerup', 200);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(props.artPlayerRef?.current?.currentTime).toBe(90);
      expect(slider.previousElementSibling).toHaveTextContent('01:30');

      for (const cancelEvent of ['pointercancel', 'lostpointercapture']) {
        pointer('pointerdown', 100);
        video.currentTime = 92;
        pointer(cancelEvent, 100);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        expect(props.artPlayerRef?.current?.currentTime).toBe(90);
        expect(slider.previousElementSibling).toHaveTextContent('01:32');
      }
      fireEvent.keyDown(slider, { key: 'ArrowRight' });
      expect(props.artPlayerRef?.current?.currentTime).toBe(97);
    } finally {
      cleanupHost();
    }
  });

  it('keeps one active pointer and ignores other pointers and non-primary presses', () => {
    const { video, props, cleanupHost } = renderOverlay();
    try {
      const slider = prepareProgress(video);
      firePointer(slider, 'pointerdown', 100, 1, { button: 2 });
      firePointer(slider, 'pointerdown', 100, 2, { isPrimary: false });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      firePointer(slider, 'pointerdown', 100, 11);
      expect(slider.setPointerCapture).toHaveBeenCalledWith(11);
      firePointer(slider, 'pointerdown', 200, 22, { isPrimary: false });
      firePointer(slider, 'pointerdown', 200, 22);
      for (const type of [
        'pointermove',
        'pointerup',
        'pointercancel',
        'lostpointercapture',
      ]) {
        firePointer(slider, type, 200, 22, { isPrimary: false });
        expect(screen.getByRole('status')).toHaveTextContent('00:30/02:00');
      }
      expect(props.artPlayerRef?.current?.currentTime).toBeUndefined();
      expect(slider.releasePointerCapture).not.toHaveBeenCalled();
      firePointer(slider, 'pointermove', 150, 11);
      firePointer(slider, 'pointerup', 150, 11);
      expect(props.artPlayerRef?.current?.currentTime).toBe(60);
      expect(slider.releasePointerCapture).toHaveBeenCalledWith(11);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    } finally {
      cleanupHost();
    }
  });

  it.each(['emptied', 'loadstart', 'loadedmetadata'])(
    'cancels the old gesture when the same video emits %s for a new episode',
    (resetEvent) => {
      const { video, props, cleanupHost } = renderOverlay();
      try {
        const slider = prepareProgress(video);
        firePointer(slider, 'pointerdown', 200, 11);
        video.currentTime = 0;
        fireEvent(video, new Event(resetEvent));
        expect(slider.releasePointerCapture).toHaveBeenCalledWith(11);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        Object.defineProperty(video, 'duration', {
          configurable: true,
          value: 240,
        });
        fireEvent.loadedMetadata(video);
        firePointer(slider, 'pointermove', 200, 11);
        firePointer(slider, 'pointerup', 200, 11);
        expect(props.artPlayerRef?.current?.currentTime).toBeUndefined();
        expect(slider.previousElementSibling).toHaveTextContent('00:00');
        firePointer(slider, 'pointerdown', 100, 12);
        firePointer(slider, 'pointerup', 100, 12);
        expect(props.artPlayerRef?.current?.currentTime).toBe(60);
      } finally {
        cleanupHost();
      }
    },
  );

  it('releases the active pointer on video replacement and unmount', async () => {
    const { video, props, unmount, cleanupHost } = renderOverlay();
    try {
      const slider = prepareProgress(video);
      firePointer(slider, 'pointerdown', 200, 11);
      const replacement = document.createElement('video');
      Object.defineProperty(replacement, 'duration', {
        configurable: true,
        value: 240,
      });
      replacement.currentTime = 7;
      await act(async () => {
        video.replaceWith(replacement);
      });
      expect(slider.releasePointerCapture).toHaveBeenCalledWith(11);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      firePointer(slider, 'pointermove', 200, 11);
      firePointer(slider, 'pointerup', 200, 11);
      expect(props.artPlayerRef?.current?.currentTime).toBeUndefined();
      expect(slider.previousElementSibling).toHaveTextContent('00:07');
      firePointer(slider, 'pointerdown', 100, 12);
      unmount();
      expect(slider.releasePointerCapture).toHaveBeenCalledWith(12);
    } finally {
      cleanupHost();
    }
  });

  it('derives preview and release from the same ratio after duration changes', () => {
    const { video, props, cleanupHost } = renderOverlay();
    try {
      const slider = prepareProgress(video);
      firePointer(slider, 'pointerdown', 100, 11);
      expect(screen.getByRole('status')).toHaveTextContent('00:30/02:00');
      Object.defineProperty(video, 'duration', {
        configurable: true,
        value: 240,
      });
      fireEvent.durationChange(video);
      expect(screen.getByRole('status')).toHaveTextContent('01:00/04:00');
      expect(slider.previousElementSibling).toHaveTextContent('01:00');
      // 时长变化可能使时间标签变宽；松手沿用预览比例，而非按新几何重算。
      jest
        .spyOn(slider, 'getBoundingClientRect')
        .mockReturnValue({ left: 0, width: 500 } as DOMRect);
      firePointer(slider, 'pointerup', 100, 11);
      expect(props.artPlayerRef?.current?.currentTime).toBe(60);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    } finally {
      cleanupHost();
    }
  });

  it('seeks once per arrow key with global shortcuts mounted and delegates modifiers', () => {
    const { video, props, cleanupHost } = renderOverlay();
    const documentKeyDown = jest.fn();
    document.addEventListener('keydown', documentKeyDown);
    try {
      const slider = prepareProgress(video);
      video.currentTime = 60;
      fireEvent.timeUpdate(video);
      const artPlayerRef = props.artPlayerRef!;
      const seek = jest.fn((time: number) => {
        video.currentTime = time;
      });
      Object.defineProperty(artPlayerRef.current, 'currentTime', {
        configurable: true,
        get: () => video.currentTime,
        set: seek,
      });
      Object.assign(artPlayerRef.current!, {
        duration: 120,
        notice: { show: '' },
      });
      render(<KeyboardBindings artPlayerRef={artPlayerRef} />);
      fireEvent.keyDown(slider, { key: 'ArrowLeft' });
      fireEvent.keyUp(slider, { key: 'ArrowLeft' });
      expect(seek.mock.calls).toEqual([[55]]);
      fireEvent.keyDown(slider, { key: 'ArrowRight' });
      fireEvent.keyUp(slider, { key: 'ArrowRight' });
      expect(seek.mock.calls).toEqual([[55], [60]]);
      expect(documentKeyDown).not.toHaveBeenCalled();
      seek.mockClear();
      for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
        fireEvent.keyDown(slider, { key: 'ArrowLeft', [modifier]: true });
        fireEvent.keyUp(slider, { key: 'ArrowLeft', [modifier]: true });
        expect(seek).not.toHaveBeenCalled();
      }
      fireEvent.keyDown(slider, { key: 'ArrowLeft', shiftKey: true });
      fireEvent.keyUp(slider, { key: 'ArrowLeft', shiftKey: true });
      expect(documentKeyDown).toHaveBeenCalledTimes(4);
      expect(seek.mock.calls).toEqual([[30]]);
    } finally {
      document.removeEventListener('keydown', documentKeyDown);
      cleanupHost();
    }
  });

  it.each([NaN, Infinity, 0])(
    'uses placeholders and disables seeking for duration %s',
    (duration) => {
      const { video, props, cleanupHost } = renderOverlay();
      try {
        Object.defineProperty(video, 'duration', {
          configurable: true,
          value: duration,
        });
        fireEvent.durationChange(video);
        const slider = screen.getByRole('slider', { name: '播放进度' });
        expect(slider).toHaveAttribute('aria-valuetext', '--:-- / --:--');
        expect(slider).toHaveAttribute('aria-disabled', 'true');
        expect(slider.previousElementSibling).toHaveTextContent('--:--');
        expect(slider.nextElementSibling).toHaveTextContent('--:--');
        firePointer(slider, 'pointerdown', 100);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        fireEvent.keyDown(slider, { key: 'ArrowRight' });
        expect(props.artPlayerRef?.current?.currentTime).toBeUndefined();
      } finally {
        cleanupHost();
      }
    },
  );

  it('does not toggle playback on click while the danmaku input is focused', () => {
    const { video, toggle, cleanupHost } = renderOverlay();
    try {
      const input = screen.getByRole('textbox', { name: '弹幕内容' });
      input.focus();
      fireEvent.click(video);
      expect(toggle).not.toHaveBeenCalled();

      input.blur();
      fireEvent.click(video);
      expect(toggle).toHaveBeenCalledTimes(1);
    } finally {
      cleanupHost();
    }
  });

  it('点击 Artplayer 控制栏全屏按钮进入沉浸时不误触单击暂停', async () => {
    const { artEl, toggle, cleanupHost } = renderOverlay();
    try {
      const bottom = document.createElement('div');
      bottom.className = 'art-bottom';
      const control = document.createElement('div');
      control.className = 'art-control art-control-fullscreen';
      const icon = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'svg',
      );
      control.appendChild(icon);
      bottom.appendChild(control);
      await act(async () => {
        artEl.appendChild(bottom);
      });

      fireEvent.click(icon);
      fireEvent.click(control);
      expect(toggle).not.toHaveBeenCalled();
    } finally {
      cleanupHost();
    }
  });
});

it.each(['loading', 'error'] as const)(
  '收藏读取状态 %s 保持原布局，加载时禁用，失败时可重试',
  (favoriteStatus) => {
    const { props, cleanupHost } = renderOverlay({ favoriteStatus });
    try {
      const button = screen.getByRole('button', {
        name:
          favoriteStatus === 'loading' ? '正在读取收藏状态' : '重试收藏状态',
      });
      expect(button.textContent).toBe('收藏');
      fireEvent.click(button);
      expect(props.onToggleFavorite).toHaveBeenCalledTimes(
        favoriteStatus === 'loading' ? 0 : 1,
      );
      if (favoriteStatus === 'loading') expect(button).toBeDisabled();
      else expect(button).toBeEnabled();
    } finally {
      cleanupHost();
    }
  },
);

describe('竖屏沉浸观影室聊天未读红点', () => {
  const createMessage = (
    id: number,
    overrides: Partial<PartyMessage> = {},
  ): PartyMessage => ({
    id,
    at: id,
    authorId: 'host',
    nickname: '小冰',
    kind: 'chat',
    text: `消息 ${id}`,
    ...overrides,
  });

  function setupPartyOverlay(initialViewing: boolean) {
    let state = {
      status: 'joined',
      connected: true,
      closedReason: null,
      roomId: 'room-1',
      selfId: 'me',
      messages: [createMessage(1)],
    } as unknown as PartyState;
    const listeners = new Set<() => void>();
    const session = {
      getState: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as unknown as PartySession;
    const contextValue = {
      session,
      progressGuard: new PartyProgressGuard(),
      detachedRef: { current: null },
      pageTargetRef: { current: null },
      remount: jest.fn(),
      chatDraftRef: { current: { roomId: '', text: '' } },
    };

    const host = document.createElement('div');
    const artEl = document.createElement('div');
    artEl.appendChild(document.createElement('video'));
    host.appendChild(artEl);
    const overlayMount = document.createElement('div');
    host.appendChild(overlayMount);
    document.body.appendChild(host);

    const parentRenderCount = { current: 0 };
    const onTogglePartyChat = jest.fn();
    const baseProps: Parameters<typeof VerticalImmersiveOverlay>[0] = {
      artRef: { current: artEl },
      videoTitle: '测试短剧',
      totalEpisodes: 10,
      displayEpisodeCount: 10,
      episodesTitles: ['第1集'],
      currentEpisodeIndex: 0,
      previousEpisodeIndex: null,
      nextEpisodeIndex: 1,
      favorited: false,
      onToggleFavorite: jest.fn(),
      danmakuEnabled: true,
      onToggleDanmaku: jest.fn(),
      onSendDanmaku: jest.fn().mockResolvedValue(true),
      isVideoLoading: false,
      hasBlockingOverlay: false,
      onEpisodeChange: jest.fn(),
      onOpenEpisodes: jest.fn(),
      onOpenSources: jest.fn(),
      onOpenReviews: jest.fn(),
      onTogglePartyChat,
      partyChatViewing: initialViewing,
      onOpenDanmakuSettings: jest.fn(),
      onBack: jest.fn(),
      onSwitchToNormal: jest.fn(),
    };

    function Parent({ viewing }: { viewing: boolean }) {
      parentRenderCount.current += 1;
      return (
        <PartyContext.Provider value={contextValue}>
          <VerticalImmersiveOverlay {...baseProps} partyChatViewing={viewing} />
        </PartyContext.Provider>
      );
    }

    const rendered = render(<Parent viewing={initialViewing} />, {
      container: overlayMount,
    });
    const receive = (...next: PartyMessage[]) =>
      act(() => {
        state = { ...state, messages: [...state.messages, ...next] };
        listeners.forEach((listener) => listener());
      });
    const getDot = () =>
      screen
        .getByRole('button', { name: '观影室聊天' })
        .querySelector('[data-party-chat-unread]');

    return {
      ...rendered,
      receive,
      getDot,
      parentRenderCount,
      setViewing: (viewing: boolean) =>
        rendered.rerender(<Parent viewing={viewing} />),
      cleanupHost: () => host.remove(),
    };
  }

  it('未打开聊天且关闭飘屏时收到他人聊天消息显示红点，自己与系统消息不计，且不触发父组件重渲染', () => {
    const { receive, getDot, setViewing, parentRenderCount, cleanupHost } =
      setupPartyOverlay(false);
    try {
      expect(getDot()).toBeNull();
      const rendersBeforeMessages = parentRenderCount.current;

      // 自己发送的消息与系统消息不亮红点
      receive(
        createMessage(2, { authorId: 'me' }),
        createMessage(3, { kind: 'system', authorId: 'host' }),
      );
      expect(getDot()).toBeNull();

      // 收到他人聊天消息时亮红点，且父组件未重渲染
      receive(createMessage(4, { authorId: 'other' }));
      expect(getDot()).not.toBeNull();
      expect(parentRenderCount.current).toBe(rendersBeforeMessages);

      // 打开聊天或开启飘屏后红点消失
      setViewing(true);
      expect(getDot()).toBeNull();
    } finally {
      cleanupHost();
    }
  });

  it('飘屏开关从开切到关后红点规则立即生效', () => {
    const { receive, getDot, setViewing, cleanupHost } =
      setupPartyOverlay(true);
    try {
      // 飘屏开启期间收到消息不亮红点
      receive(createMessage(2, { authorId: 'other' }));
      expect(getDot()).toBeNull();

      // 关闭飘屏后已有消息不误亮，新消息立即亮红点
      setViewing(false);
      expect(getDot()).toBeNull();
      receive(createMessage(3, { authorId: 'other' }));
      expect(getDot()).not.toBeNull();

      // 重新开启飘屏后红点立即消失
      setViewing(true);
      expect(getDot()).toBeNull();
    } finally {
      cleanupHost();
    }
  });
});
