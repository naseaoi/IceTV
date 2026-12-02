import { act, fireEvent, render, screen } from '@testing-library/react';
import type Artplayer from 'artplayer';

import { VerticalImmersiveOverlay } from '@/features/play/components/vertical/VerticalImmersiveOverlay';
import { DEFAULT_RUNTIME_CONFIG } from '@/lib/runtime-config';

let mockRuntimeConfig = {
  ...DEFAULT_RUNTIME_CONFIG,
  ENABLE_DANMAKU: true,
  ENABLE_USER_DANMAKU: true,
};

jest.mock('@/components/RuntimeConfigProvider', () => ({
  useRuntimeConfig: () => mockRuntimeConfig,
}));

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
    episodesTitles: ['第1集', '第2集'],
    currentEpisodeIndex: 0,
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
});
