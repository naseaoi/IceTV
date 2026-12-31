import { act, render, renderHook } from '@testing-library/react';
import type Artplayer from 'artplayer';
import type { MutableRefObject } from 'react';

import ModalShell from '@/components/modals/ModalShell';
import { usePlayerKeyboard } from '@/hooks/usePlayerKeyboard';
import {
  isPlayerFastForwarding,
  PLAYER_LONG_PRESS_FAST_FORWARD_MS,
  restorePlayerPlaybackRate,
} from '@/lib/player-runtime';
import {
  DEFAULT_PLAYER_SHORTCUTS,
  matchesBinding,
  resolveShortcutAction,
  setPlayerShortcutsSuspended,
} from '@/lib/player-shortcuts';

function createPlayerHarness(
  options: {
    playbackRate?: number;
    playing?: boolean;
    fastForwardValue?: number;
  } = {},
) {
  const playerElement = document.createElement('div');
  playerElement.className = 'art-video-player';
  const stateElement = document.createElement('div');
  const videoElement = document.createElement('video');
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  let loadingVisible = false;
  let playbackRate = options.playbackRate ?? 1;
  let noticeText = '';

  const emit = (name: string, ...args: unknown[]) => {
    for (const listener of (listeners.get(name) || []).slice()) {
      listener(...args);
    }
  };

  Object.defineProperty(videoElement, 'playbackRate', {
    configurable: true,
    get() {
      return playbackRate;
    },
    set(value: number) {
      if (value === playbackRate) return;
      playbackRate = value;
      emit('video:ratechange');
    },
  });

  const notice = {
    get show() {
      return noticeText;
    },
    set show(value: string) {
      noticeText = value;
      if (value) {
        playerElement.classList.add('art-notice-show');
      } else {
        playerElement.classList.remove('art-notice-show');
      }
    },
  };

  const player = {
    constructor: {
      FAST_FORWARD_VALUE: options.fastForwardValue ?? 3,
    },
    currentTime: 50,
    duration: 100,
    volume: 0.5,
    muted: false,
    get playbackRate() {
      return videoElement.playbackRate;
    },
    set playbackRate(value: number) {
      if (value === videoElement.playbackRate) return;
      videoElement.playbackRate = value;
      notice.show = `倍速: ${value === 1 ? '正常' : `${value}x`}`;
    },
    fullscreen: false,
    fullscreenWeb: false,
    playing: options.playing ?? true,
    isDestroy: false,
    notice,
    template: {
      $player: playerElement,
      $state: stateElement,
      $video: videoElement,
    },
    loading: {
      get show() {
        return loadingVisible;
      },
      set show(value: boolean) {
        loadingVisible = value;
        emit('loading', value);
      },
    },
    on: jest.fn((name: string, fn: (...args: unknown[]) => void) => {
      listeners.set(name, [...(listeners.get(name) || []), fn]);
    }),
    off: jest.fn((name: string, fn: (...args: unknown[]) => void) => {
      listeners.set(
        name,
        (listeners.get(name) || []).filter((item) => item !== fn),
      );
    }),
    toggle: jest.fn(),
    pause: jest.fn(),
    once: jest.fn(),
  } as unknown as Artplayer;
  const artPlayerRef = {
    current: player,
  } as MutableRefObject<Artplayer | null>;

  return { artPlayerRef, player, playerElement, emit };
}

function dispatchShortcut(
  key: string,
  modifiers: Pick<
    KeyboardEventInit,
    'altKey' | 'ctrlKey' | 'shiftKey' | 'metaKey' | 'repeat' | 'code'
  > = {},
) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  act(() => document.dispatchEvent(event));
  return event;
}

function dispatchKeyUp(
  key: string,
  modifiers: Pick<
    KeyboardEventInit,
    'altKey' | 'ctrlKey' | 'shiftKey' | 'code'
  > = {},
) {
  const event = new KeyboardEvent('keyup', {
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  act(() => document.dispatchEvent(event));
  return event;
}

describe('usePlayerKeyboard', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setPlayerShortcutsSuspended(false);
  });

  it.each([
    { modifiers: {}, action: 'seekBackward', time: 45 },
    { modifiers: { shiftKey: true }, action: 'seekBackwardLong', time: 20 },
    { modifiers: { altKey: true }, action: 'prevEpisode', time: 50 },
    { modifiers: { metaKey: true }, action: null, time: 50 },
    { modifiers: { metaKey: true, shiftKey: true }, action: null, time: 50 },
    { modifiers: { metaKey: true, altKey: true }, action: null, time: 50 },
  ])(
    'resolves ArrowLeft with $modifiers to $action',
    ({ modifiers, action, time }) => {
      const { artPlayerRef, player } = createPlayerHarness();
      const handlePreviousEpisode = jest.fn();
      renderHook(() =>
        usePlayerKeyboard({
          artPlayerRef,
          episodeHandlers: {
            detailRef: { current: { episodes: ['first', 'second'] } },
            currentEpisodeIndexRef: { current: 1 },
            handlePreviousEpisode,
            handleNextEpisode: jest.fn(),
          },
        }),
      );

      const event = dispatchShortcut('ArrowLeft', modifiers);

      expect(resolveShortcutAction(event, DEFAULT_PLAYER_SHORTCUTS)).toBe(
        action,
      );
      expect(matchesBinding(event, DEFAULT_PLAYER_SHORTCUTS.seekBackward)).toBe(
        action === 'seekBackward',
      );
      expect(player.currentTime).toBe(time);
      expect(handlePreviousEpisode).toHaveBeenCalledTimes(
        action === 'prevEpisode' ? 1 : 0,
      );
      expect(event.defaultPrevented).toBe(action !== null);
    },
  );

  it('上一集快捷键在线路组首不跨线，在季分组可跨回上一季', () => {
    const { artPlayerRef } = createPlayerHarness();
    const handlePreviousEpisode = jest.fn();
    const detailRef = {
      current: {
        episodes: ['e1', 'e2', 'e3', 'e4'],
        episode_group_kind: 'lines' as 'lines' | 'seasons',
        episode_groups: [
          { label: '甲', count: 2 },
          { label: '乙', count: 2 },
        ],
      },
    };
    const currentEpisodeIndexRef = { current: 2 };
    renderHook(() =>
      usePlayerKeyboard({
        artPlayerRef,
        episodeHandlers: {
          detailRef,
          currentEpisodeIndexRef,
          handlePreviousEpisode,
          handleNextEpisode: jest.fn(),
        },
      }),
    );

    dispatchShortcut('ArrowLeft', { altKey: true });
    expect(handlePreviousEpisode).not.toHaveBeenCalled();

    detailRef.current = { ...detailRef.current, episode_group_kind: 'seasons' };
    dispatchShortcut('ArrowLeft', { altKey: true });
    expect(handlePreviousEpisode).toHaveBeenCalledTimes(1);
  });

  it('观影室聊天快捷键仅在传入回调时接管', () => {
    const { artPlayerRef } = createPlayerHarness();
    const onOpenPartyChat = jest.fn();
    const { rerender } = renderHook(
      (props: { onOpenPartyChat?: () => void }) =>
        usePlayerKeyboard({ artPlayerRef, ...props }),
      { initialProps: {} },
    );
    expect(dispatchShortcut('t').defaultPrevented).toBe(false);
    rerender({ onOpenPartyChat });
    expect(dispatchShortcut('t').defaultPrevented).toBe(true);
    expect(onOpenPartyChat).toHaveBeenCalledTimes(1);
  });

  it('ignores timeline and playback-rate shortcuts in live mode', () => {
    const { artPlayerRef, player } = createPlayerHarness();
    renderHook(() => usePlayerKeyboard({ artPlayerRef, mode: 'live' }));

    const seekEvent = dispatchShortcut('ArrowRight');
    const rateEvent = dispatchShortcut('c');
    const frameEvent = dispatchShortcut('f');
    const episodeEvent = dispatchShortcut('ArrowRight', { altKey: true });

    expect(player.currentTime).toBe(50);
    expect(player.playbackRate).toBe(1);
    expect(seekEvent.defaultPrevented).toBe(false);
    expect(rateEvent.defaultPrevented).toBe(false);
    expect(frameEvent.defaultPrevented).toBe(false);
    expect(episodeEvent.defaultPrevented).toBe(false);
  });

  it.each([false, true])(
    'keeps live-safe shortcuts enabled (container fullscreen: %s)',
    (enabled) => {
      const originalEnabled = Object.getOwnPropertyDescriptor(
        document,
        'fullscreenEnabled',
      );
      const originalExit = Object.getOwnPropertyDescriptor(
        document,
        'exitFullscreen',
      );
      Object.defineProperty(document, 'fullscreenEnabled', {
        configurable: true,
        value: enabled,
      });
      Object.defineProperty(document, 'exitFullscreen', {
        configurable: true,
        value: jest.fn(),
      });
      try {
        const { artPlayerRef, player } = createPlayerHarness();
        renderHook(() => usePlayerKeyboard({ artPlayerRef, mode: 'live' }));

        const playEvent = dispatchShortcut(' ');
        const volumeEvent = dispatchShortcut('ArrowUp');
        const fullscreenEvent = dispatchShortcut('Enter');

        expect(player.toggle).toHaveBeenCalledTimes(1);
        expect(player.volume).toBe(0.6);
        expect(player.fullscreen).toBe(enabled);
        expect(player.fullscreenWeb).toBe(!enabled);
        expect(playEvent.defaultPrevented).toBe(true);
        expect(volumeEvent.defaultPrevented).toBe(true);
        expect(fullscreenEvent.defaultPrevented).toBe(true);
        dispatchShortcut('Enter');
        expect(player.fullscreen).toBe(false);
        expect(player.fullscreenWeb).toBe(false);
      } finally {
        if (originalEnabled)
          Object.defineProperty(document, 'fullscreenEnabled', originalEnabled);
        else Reflect.deleteProperty(document, 'fullscreenEnabled');
        if (originalExit)
          Object.defineProperty(document, 'exitFullscreen', originalExit);
        else Reflect.deleteProperty(document, 'exitFullscreen');
      }
    },
  );

  it.each([false, true])(
    'uses onToggleFallbackFullscreen only when container fullscreen is unavailable (enabled=%s)',
    (enabled) => {
      const originalEnabled = Object.getOwnPropertyDescriptor(
        document,
        'fullscreenEnabled',
      );
      const originalExit = Object.getOwnPropertyDescriptor(
        document,
        'exitFullscreen',
      );
      Object.defineProperty(document, 'fullscreenEnabled', {
        configurable: true,
        value: enabled,
      });
      Object.defineProperty(document, 'exitFullscreen', {
        configurable: true,
        value: jest.fn(),
      });
      try {
        const { artPlayerRef, player } = createPlayerHarness();
        const onToggleFallbackFullscreen = jest.fn();
        renderHook(() =>
          usePlayerKeyboard({
            artPlayerRef,
            onToggleFallbackFullscreen,
          }),
        );

        dispatchShortcut('Enter');

        expect(player.fullscreen).toBe(enabled);
        expect(player.fullscreenWeb).toBe(false);
        expect(onToggleFallbackFullscreen).toHaveBeenCalledTimes(
          enabled ? 0 : 1,
        );
      } finally {
        if (originalEnabled)
          Object.defineProperty(document, 'fullscreenEnabled', originalEnabled);
        else Reflect.deleteProperty(document, 'fullscreenEnabled');
        if (originalExit)
          Object.defineProperty(document, 'exitFullscreen', originalExit);
        else Reflect.deleteProperty(document, 'exitFullscreen');
      }
    },
  );

  it('keeps the default VOD timeline shortcuts unchanged on short press', () => {
    const { artPlayerRef, player } = createPlayerHarness();
    renderHook(() => usePlayerKeyboard({ artPlayerRef }));

    const event = dispatchShortcut('ArrowRight');
    expect(event.defaultPrevented).toBe(true);
    expect(player.currentTime).toBe(50);

    dispatchKeyUp('ArrowRight');
    expect(player.currentTime).toBe(55);
    expect(player.notice.show).toBe('快进 5 秒');
  });

  describe('焦点停在页面控件上', () => {
    const pressKey = (element: Element, key: string) => {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        element.dispatchEvent(event);
      });
      return event;
    };
    const pointerFocus = (element: HTMLElement) => {
      element.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      element.focus();
    };
    const tabFocus = (element: HTMLElement) => {
      pressKey(document.body, 'Tab');
      element.focus();
    };
    const mountControl = (html: string) => {
      document.body.innerHTML = html;
      return document.querySelector<HTMLElement>('[data-control]')!;
    };

    afterEach(() => {
      document.body.innerHTML = '';
    });

    it('键盘聚焦的按钮自行处理回车和空格，其余快捷键仍生效', () => {
      const { artPlayerRef, player } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));
      const button = mountControl('<button data-control></button>');
      tabFocus(button);

      expect(pressKey(button, 'Enter').defaultPrevented).toBe(false);
      expect(pressKey(button, ' ').defaultPrevented).toBe(false);
      expect(player.toggle).not.toHaveBeenCalled();
      expect(pressKey(button, 'ArrowRight').defaultPrevented).toBe(true);
    });

    it('鼠标点过的按钮连续使用快捷键都由播放器处理，即使已匹配 :focus-visible', () => {
      const { artPlayerRef, player } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));
      const button = mountControl('<button data-control></button>');
      const matches = button.matches.bind(button);
      jest
        .spyOn(button, 'matches')
        .mockImplementation(
          (selector) => selector === ':focus-visible' || matches(selector),
        );
      pointerFocus(button);

      expect(pressKey(button, ' ').defaultPrevented).toBe(true);
      pressKey(button, 'ArrowLeft');
      expect(pressKey(button, ' ').defaultPrevented).toBe(true);
      expect(player.toggle).toHaveBeenCalledTimes(2);

      button.blur();
      tabFocus(button);
      expect(pressKey(button, ' ').defaultPrevented).toBe(false);
    });

    it('程序聚焦的控件和弹窗内点过的控件仍可用键盘激活', () => {
      const { artPlayerRef, player } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      const menuItem = mountControl(
        '<button id="trigger"></button><button data-control></button>',
      );
      pointerFocus(document.getElementById('trigger')!);
      menuItem.focus();
      expect(pressKey(menuItem, 'Enter').defaultPrevented).toBe(false);

      const dialogButton = mountControl(
        '<div role="dialog"><button data-control></button></div>',
      );
      pointerFocus(dialogButton);
      expect(pressKey(dialogButton, ' ').defaultPrevented).toBe(false);
      expect(player.toggle).not.toHaveBeenCalled();
    });

    it.each([
      { focusVisible: false, toggles: 1 },
      { focusVisible: true, toggles: 0 },
    ])(
      '挂载前已聚焦的导航链接按聚焦方式处理（focusVisible=$focusVisible）',
      ({ focusVisible, toggles }) => {
        const { artPlayerRef, player } = createPlayerHarness();
        const link = mountControl('<a href="/live" data-control></a>');
        link.focus();
        jest.spyOn(link, 'matches').mockReturnValue(focusVisible);
        renderHook(() => usePlayerKeyboard({ artPlayerRef }));

        pressKey(link, ' ');
        expect(player.toggle).toHaveBeenCalledTimes(toggles);
      },
    );

    it('文本框始终保留按键', () => {
      const { artPlayerRef, player } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));
      const input = mountControl('<input type="text" data-control />');
      pointerFocus(input);
      expect(pressKey(input, ' ').defaultPrevented).toBe(false);
      expect(player.toggle).not.toHaveBeenCalled();
    });

    it('ModalShell 弹窗（无 role="dialog"）内点过的按钮按空格由弹窗控件处理', () => {
      const { artPlayerRef, player } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));
      const { unmount } = render(
        <ModalShell isOpen onClose={jest.fn()}>
          <button type='button' data-control>
            全选
          </button>
        </ModalShell>,
      );
      const button = document.querySelector<HTMLElement>('[data-control]')!;
      pointerFocus(button);

      expect(pressKey(button, ' ').defaultPrevented).toBe(false);
      expect(player.toggle).not.toHaveBeenCalled();
      unmount();
    });

    it('控件先 preventDefault 的方向键不改变播放进度和音量', () => {
      const { artPlayerRef, player } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));
      const slider = mountControl(
        '<div role="slider" tabindex="0" data-control></div>',
      );
      slider.addEventListener('keydown', (e) => {
        if (e.key.startsWith('Arrow')) {
          e.preventDefault();
        }
      });
      tabFocus(slider);

      pressKey(slider, 'ArrowRight');
      pressKey(slider, 'ArrowUp');

      expect(player.currentTime).toBe(50);
      expect(player.volume).toBe(0.5);
    });

    it('鼠标点过的按钮按回车，播放器切换全屏', () => {
      const { artPlayerRef, player } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));
      const button = mountControl('<button data-control></button>');
      pointerFocus(button);

      expect(pressKey(button, 'Enter').defaultPrevented).toBe(true);
      expect(player.fullscreenWeb).toBe(true);
    });
  });

  it('toggles mute with M in both modes', () => {
    const { artPlayerRef, player } = createPlayerHarness();
    renderHook(() => usePlayerKeyboard({ artPlayerRef, mode: 'live' }));

    dispatchShortcut('m');
    expect(player.muted).toBe(true);
    dispatchShortcut('M');
    expect(player.muted).toBe(false);
  });

  it('keeps an older action that the user already bound to M', () => {
    window.localStorage.setItem(
      'playerShortcuts',
      JSON.stringify({ frameForward: { key: 'm' } }),
    );
    const { artPlayerRef, player } = createPlayerHarness();
    renderHook(() => usePlayerKeyboard({ artPlayerRef }));

    dispatchShortcut('m');

    expect(player.muted).toBe(false);
    expect(player.pause).toHaveBeenCalled();
  });

  it('keeps the loading spinner hidden while stepping frames', () => {
    const { artPlayerRef, player } = createPlayerHarness();
    renderHook(() => usePlayerKeyboard({ artPlayerRef }));

    dispatchShortcut('f');
    act(() => {
      player.loading.show = true;
    });

    expect(player.loading.show).toBe(false);
  });

  it('stops suppressing the loading spinner after the frame-step window', () => {
    jest.useFakeTimers();
    try {
      const { artPlayerRef, player } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('f');
      act(() => {
        jest.advanceTimersByTime(1000);
      });
      act(() => {
        player.loading.show = true;
      });

      expect(player.loading.show).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  describe('long-press seekForward fast-forward', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.clearAllTimers();
      jest.useRealTimers();
    });

    it('seeks forward once on short press and ignores keydown repeats', () => {
      const { artPlayerRef, player, playerElement } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      const down = dispatchShortcut('ArrowRight');
      const repeat1 = dispatchShortcut('ArrowRight', { repeat: true });
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS - 100);
      });
      const repeat2 = dispatchShortcut('ArrowRight', { repeat: true });
      dispatchKeyUp('ArrowRight');

      expect(down.defaultPrevented).toBe(true);
      expect(repeat1.defaultPrevented).toBe(true);
      expect(repeat2.defaultPrevented).toBe(true);
      expect(player.currentTime).toBe(55);
      expect(player.playbackRate).toBe(1);
      expect(player.notice.show).toBe('快进 5 秒');
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();
    });

    it('enters 3x fast-forward with persistent notice and restores original rate on release', () => {
      const { artPlayerRef, player, playerElement } = createPlayerHarness({
        playbackRate: 1.5,
      });
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS - 1);
      });
      expect(player.playbackRate).toBe(1.5);
      expect(isPlayerFastForwarding(player)).toBe(false);

      act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(player.playbackRate).toBe(3);
      expect(isPlayerFastForwarding(player)).toBe(true);
      expect(playerElement.classList.contains('art-fast-forward')).toBe(true);
      expect(playerElement.classList.contains('art-notice-show')).toBe(false);

      const notice = playerElement.querySelector('.ice-fast-forward-notice');
      expect(notice).not.toBeNull();
      expect(notice?.querySelector('svg')).not.toBeNull();
      expect(notice?.textContent).toBe('3倍速中');

      // 超过默认 notice 时长仍保持常驻；期间其他提示可覆盖并恢复
      act(() => {
        jest.advanceTimersByTime(5_000);
      });
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).not.toBeNull();

      dispatchShortcut('ArrowUp');
      expect(player.notice.show).toBe('音量: 60');
      expect(playerElement.classList.contains('art-notice-show')).toBe(true);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).not.toBeNull();

      act(() => {
        player.notice.show = '';
      });
      expect(playerElement.classList.contains('art-notice-show')).toBe(false);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).not.toBeNull();

      dispatchKeyUp('ArrowRight');
      expect(player.playbackRate).toBe(1.5);
      expect(player.currentTime).toBe(50);
      expect(isPlayerFastForwarding(player)).toBe(false);
      expect(playerElement.classList.contains('art-fast-forward')).toBe(false);
      expect(playerElement.classList.contains('art-notice-show')).toBe(false);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();
    });

    it('restores default 1x playback rate after long-press fast-forward', () => {
      const { artPlayerRef, player } = createPlayerHarness({ playbackRate: 1 });
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);

      dispatchKeyUp('ArrowRight');
      expect(player.playbackRate).toBe(1);
      expect(player.currentTime).toBe(50);
    });

    it('treats long press while paused as a single short press on release', () => {
      const { artPlayerRef, player, playerElement } = createPlayerHarness({
        playing: false,
      });
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(1_500);
      });
      dispatchShortcut('ArrowRight', { repeat: true });

      expect(player.playbackRate).toBe(1);
      expect(isPlayerFastForwarding(player)).toBe(false);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();

      dispatchKeyUp('ArrowRight');
      expect(player.currentTime).toBe(55);
      expect(player.notice.show).toBe('快进 5 秒');
    });

    it('does not persist 3x playback rate preference during fast-forward', () => {
      const { artPlayerRef, player } = createPlayerHarness({
        playbackRate: 1.25,
      });
      const persistedRates: number[] = [];
      player.on('video:ratechange', () => {
        if (isPlayerFastForwarding(player)) return;
        persistedRates.push(player.playbackRate as number);
      });
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);
      expect(persistedRates).toEqual([]);

      dispatchKeyUp('ArrowRight');
      expect(player.playbackRate).toBe(1.25);
      expect(persistedRates).toEqual([1.25]);
    });

    it('respects custom seekForward shortcut binding', () => {
      window.localStorage.setItem(
        'playerShortcuts',
        JSON.stringify({ seekForward: { key: 'l', ctrlKey: true } }),
      );
      const { artPlayerRef, player, playerElement } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('l', { ctrlKey: true });
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).not.toBeNull();

      dispatchKeyUp('L', { ctrlKey: true });
      expect(player.playbackRate).toBe(1);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();
    });

    it('exits fast-forward immediately on window blur', () => {
      const { artPlayerRef, player, playerElement } = createPlayerHarness({
        playbackRate: 1.5,
      });
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);

      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
      expect(player.playbackRate).toBe(1.5);
      expect(isPlayerFastForwarding(player)).toBe(false);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();

      // 失焦取消后迟到的 keyup 不再补快进
      dispatchKeyUp('ArrowRight');
      expect(player.currentTime).toBe(50);
    });

    it('exits fast-forward on visibility hidden, player destroy, suspension, and unmount', () => {
      const runCase = (
        trigger: () => void,
        harness: ReturnType<typeof createPlayerHarness>,
      ) => {
        dispatchShortcut('ArrowRight');
        act(() => {
          jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
        });
        expect(harness.player.playbackRate).toBe(3);
        expect(
          harness.playerElement.querySelector('.ice-fast-forward-notice'),
        ).not.toBeNull();

        act(() => {
          trigger();
        });
        expect(harness.player.playbackRate).toBe(1.25);
        expect(isPlayerFastForwarding(harness.player)).toBe(false);
        expect(
          harness.playerElement.querySelector('.ice-fast-forward-notice'),
        ).toBeNull();
      };

      const hiddenHarness = createPlayerHarness({ playbackRate: 1.25 });
      const { unmount: unmountHidden } = renderHook(() =>
        usePlayerKeyboard({ artPlayerRef: hiddenHarness.artPlayerRef }),
      );
      let isDocumentHidden = false;
      const hiddenSpy = jest
        .spyOn(document, 'hidden', 'get')
        .mockImplementation(() => isDocumentHidden);
      runCase(() => {
        isDocumentHidden = true;
        document.dispatchEvent(new Event('visibilitychange'));
      }, hiddenHarness);
      hiddenSpy.mockRestore();
      unmountHidden();

      const destroyHarness = createPlayerHarness({ playbackRate: 1.25 });
      const { unmount: unmountDestroy } = renderHook(() =>
        usePlayerKeyboard({ artPlayerRef: destroyHarness.artPlayerRef }),
      );
      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(destroyHarness.player.playbackRate).toBe(3);
      act(() => {
        (destroyHarness.player as unknown as { isDestroy: boolean }).isDestroy =
          true;
        destroyHarness.emit('destroy');
      });
      expect(isPlayerFastForwarding(destroyHarness.player)).toBe(false);
      expect(
        destroyHarness.playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();
      expect(destroyHarness.player.notice.show).toBe('');
      unmountDestroy();

      const suspendHarness = createPlayerHarness({ playbackRate: 1.25 });
      const { unmount: unmountSuspend } = renderHook(() =>
        usePlayerKeyboard({ artPlayerRef: suspendHarness.artPlayerRef }),
      );
      runCase(() => {
        setPlayerShortcutsSuspended(true);
      }, suspendHarness);
      setPlayerShortcutsSuspended(false);
      unmountSuspend();

      const unmountHarness = createPlayerHarness({ playbackRate: 1.25 });
      const { unmount } = renderHook(() =>
        usePlayerKeyboard({ artPlayerRef: unmountHarness.artPlayerRef }),
      );
      runCase(() => {
        unmount();
      }, unmountHarness);

      const swapHarness = createPlayerHarness({ playbackRate: 1.25 });
      const nextHarness = createPlayerHarness({ playbackRate: 1 });
      const { unmount: unmountSwap } = renderHook(() =>
        usePlayerKeyboard({ artPlayerRef: swapHarness.artPlayerRef }),
      );
      runCase(() => {
        swapHarness.artPlayerRef.current = nextHarness.player;
        dispatchKeyUp('ArrowRight');
      }, swapHarness);
      expect(nextHarness.player.currentTime).toBe(50);
      unmountSwap();
    });

    it('converts fast-forward notice label via display-text converter', () => {
      const globals = globalThis as {
        __ICETV_DISPLAY_CONVERTER__?: (text: string) => string;
      };
      const prevLang = document.documentElement.lang;
      const prevConverter = globals.__ICETV_DISPLAY_CONVERTER__;
      document.documentElement.lang = 'zh-TW';
      globals.__ICETV_DISPLAY_CONVERTER__ = (text) =>
        text.replace('倍速中', '倍速播放中');

      try {
        const { artPlayerRef, playerElement } = createPlayerHarness();
        renderHook(() => usePlayerKeyboard({ artPlayerRef }));

        dispatchShortcut('ArrowRight');
        act(() => {
          jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
        });
        expect(
          playerElement.querySelector('.ice-fast-forward-notice')?.textContent,
        ).toBe('3倍速播放中');
      } finally {
        document.documentElement.lang = prevLang;
        globals.__ICETV_DISPLAY_CONVERTER__ = prevConverter;
      }
    });

    it('keeps long-press fast-forward alive across rerenders with new episodeHandlers and uses latest episode handlers', () => {
      const { artPlayerRef, player, playerElement } = createPlayerHarness({
        playbackRate: 1.5,
      });
      const detailRef = {
        current: { episodes: ['ep1', 'ep2', 'ep3'] },
      };
      const currentEpisodeIndexRef = { current: 1 };
      const firstPrev = jest.fn();
      const firstNext = jest.fn();
      const latestPrev = jest.fn();
      const latestNext = jest.fn();

      const { rerender } = renderHook(
        ({
          handlePreviousEpisode,
          handleNextEpisode,
        }: {
          handlePreviousEpisode: () => void;
          handleNextEpisode: () => void;
        }) =>
          usePlayerKeyboard({
            artPlayerRef,
            episodeHandlers: {
              detailRef,
              currentEpisodeIndexRef,
              handlePreviousEpisode,
              handleNextEpisode,
            },
          }),
        {
          initialProps: {
            handlePreviousEpisode: firstPrev,
            handleNextEpisode: firstNext,
          },
        },
      );

      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS - 100);
      });

      // 长按计时期间父组件重渲染并传入新的 episodeHandlers 对象
      rerender({
        handlePreviousEpisode: latestPrev,
        handleNextEpisode: latestNext,
      });

      act(() => {
        jest.advanceTimersByTime(100);
      });
      expect(player.playbackRate).toBe(3);
      expect(isPlayerFastForwarding(player)).toBe(true);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).not.toBeNull();

      // 倍速期间再次重渲染也不应中断倍速
      rerender({
        handlePreviousEpisode: latestPrev,
        handleNextEpisode: latestNext,
      });
      expect(player.playbackRate).toBe(3);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).not.toBeNull();

      dispatchKeyUp('ArrowRight');
      expect(player.playbackRate).toBe(1.5);
      expect(player.currentTime).toBe(50);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();

      // 重渲染后切集快捷键调用的是最新 handler
      dispatchShortcut('ArrowLeft', { altKey: true });
      dispatchShortcut('ArrowRight', { altKey: true });
      expect(firstPrev).not.toHaveBeenCalled();
      expect(firstNext).not.toHaveBeenCalled();
      expect(latestPrev).toHaveBeenCalledTimes(1);
      expect(latestNext).toHaveBeenCalledTimes(1);
    });

    it('clears fast-forward notice and pending hold on external restore, ended, and episode switch', () => {
      const { artPlayerRef, player, playerElement, emit } = createPlayerHarness(
        { playbackRate: 1.25 },
      );
      const handleNextEpisode = jest.fn();
      renderHook(() =>
        usePlayerKeyboard({
          artPlayerRef,
          episodeHandlers: {
            detailRef: { current: { episodes: ['ep1', 'ep2'] } },
            currentEpisodeIndexRef: { current: 0 },
            handlePreviousEpisode: jest.fn(),
            handleNextEpisode,
          },
        }),
      );

      // 场景 1：复用播放器切集 / 自动连播调用 restorePlayerPlaybackRate
      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).not.toBeNull();

      act(() => {
        restorePlayerPlaybackRate(player, 1.25);
      });
      expect(player.playbackRate).toBe(1.25);
      expect(isPlayerFastForwarding(player)).toBe(false);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();

      // 场景 2：短按等待期内被外部复位后，松键不应对新集补快进
      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS - 100);
        restorePlayerPlaybackRate(player, 1.25);
      });
      dispatchKeyUp('ArrowRight');
      expect(player.currentTime).toBe(50);

      // 场景 3：播放结束（video:ended）自动退出倍速并移除常驻提示
      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);
      act(() => {
        emit('video:ended');
      });
      expect(player.playbackRate).toBe(1.25);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();

      // 场景 4：按住期间快捷键切集，立即退出倍速
      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      dispatchShortcut('ArrowRight', { altKey: true });
      expect(handleNextEpisode).toHaveBeenCalledTimes(1);
      expect(player.playbackRate).toBe(1.25);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();
    });

    it('releases custom non-letter key by physical code even when Shift changes event.key', () => {
      window.localStorage.setItem(
        'playerShortcuts',
        JSON.stringify({ seekForward: { key: '.' } }),
      );
      const { artPlayerRef, player, playerElement } = createPlayerHarness();
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('.', { code: 'Period' });
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).not.toBeNull();

      // 长按期间按下 Shift 后松开 '.'，浏览器上报 key='>' 但 code 仍为 Period
      dispatchKeyUp('>', { shiftKey: true, code: 'Period' });
      expect(player.playbackRate).toBe(1);
      expect(isPlayerFastForwarding(player)).toBe(false);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();
    });

    it('cancels active fast-forward on Meta keyup and contextmenu', () => {
      const { artPlayerRef, player, playerElement } = createPlayerHarness({
        playbackRate: 1.5,
      });
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('ArrowRight', { code: 'ArrowRight' });
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);

      dispatchKeyUp('Meta', { code: 'MetaLeft' });
      expect(player.playbackRate).toBe(1.5);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();

      dispatchShortcut('ArrowRight', { code: 'ArrowRight' });
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);

      act(() => {
        window.dispatchEvent(new MouseEvent('contextmenu'));
      });
      expect(player.playbackRate).toBe(1.5);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();
    });

    it('exits fast-forward immediately when playback pauses', () => {
      const { artPlayerRef, player, playerElement, emit } = createPlayerHarness(
        { playbackRate: 1.5 },
      );
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);

      act(() => {
        emit('video:pause');
      });
      expect(player.playbackRate).toBe(1.5);
      expect(isPlayerFastForwarding(player)).toBe(false);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();

      // 暂停取消后松开快进键不再补快进
      dispatchKeyUp('ArrowRight');
      expect(player.currentTime).toBe(50);
    });

    it('exits fast-forward and preserves user rate changes from keyboard or external UI', () => {
      const { artPlayerRef, player, playerElement } = createPlayerHarness({
        playbackRate: 1.5,
      });
      const persistedRates: number[] = [];
      player.on('video:ratechange', () => {
        if (isPlayerFastForwarding(player)) return;
        persistedRates.push(player.playbackRate as number);
      });
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      // 场景 1：长按 3x 期间按 x（降速），基于原 1.5x 降为 1.4x 且松键不回写
      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);

      dispatchShortcut('x');
      expect(player.playbackRate).toBe(1.4);
      expect(isPlayerFastForwarding(player)).toBe(false);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();
      expect(persistedRates[persistedRates.length - 1]).toBe(1.4);

      dispatchKeyUp('ArrowRight');
      expect(player.playbackRate).toBe(1.4);

      // 场景 2：长按 3x 期间外部面板切速为 2.0x，退出常驻提示、持久化且松键不覆盖
      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);

      act(() => {
        player.playbackRate = 2;
      });
      expect(player.playbackRate).toBe(2);
      expect(isPlayerFastForwarding(player)).toBe(false);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();
      expect(persistedRates[persistedRates.length - 1]).toBe(2);

      dispatchKeyUp('ArrowRight');
      expect(player.playbackRate).toBe(2);
    });

    it('does not slow down playback when current rate is already above 3x', () => {
      const { artPlayerRef, player, playerElement } = createPlayerHarness({
        playbackRate: 3.5,
      });
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(1_500);
      });
      expect(player.playbackRate).toBe(3.5);
      expect(isPlayerFastForwarding(player)).toBe(false);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();

      dispatchKeyUp('ArrowRight');
      expect(player.playbackRate).toBe(3.5);
      expect(player.currentTime).toBe(55);
    });

    it('preserves unrelated notices when entering and exiting fast-forward', () => {
      const { artPlayerRef, player, playerElement } = createPlayerHarness({
        playbackRate: 1.25,
      });
      renderHook(() => usePlayerKeyboard({ artPlayerRef }));

      // 进入前已有其他提示时不被清空
      act(() => {
        player.notice.show = '已装载10条弹幕';
      });
      dispatchShortcut('ArrowRight');
      act(() => {
        jest.advanceTimersByTime(PLAYER_LONG_PRESS_FAST_FORWARD_MS);
      });
      expect(player.playbackRate).toBe(3);
      expect(player.notice.show).toBe('已装载10条弹幕');
      expect(playerElement.classList.contains('art-notice-show')).toBe(true);

      // 倍速期间调音量后立即松键，音量提示保持可见不被清空
      dispatchShortcut('ArrowUp');
      expect(player.notice.show).toBe('音量: 60');

      dispatchKeyUp('ArrowRight');
      expect(player.playbackRate).toBe(1.25);
      expect(player.notice.show).toBe('音量: 60');
      expect(playerElement.classList.contains('art-notice-show')).toBe(true);
      expect(
        playerElement.querySelector('.ice-fast-forward-notice'),
      ).toBeNull();
    });
  });
});
