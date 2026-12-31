import { act, fireEvent, render, screen } from '@testing-library/react';

import { DanmakuTab } from '@/features/play/components/EpisodeSelector/DanmakuTab';
import { ExternalDanmakuContext } from '@/features/play/lib/danmaku/external-context';
import {
  buildDanmakuScopeKey,
  readDanmakuOffset,
} from '@/lib/local-preferences';
import { installCloseWatcherMock } from '@/test-utils/close-watcher';

jest.mock(
  '@/features/play/components/EpisodeSelector/DanmakuEpisodePicker',
  () => ({
    DanmakuEpisodePicker: () => <div>测试选集</div>,
  }),
);

jest.mock('@/features/play/components/EpisodeSelector/MyDanmakuList', () => ({
  MyDanmakuList: ({ onBack }: { onBack: () => void }) => (
    <button type='button' onClick={onBack}>
      测试返回
    </button>
  ),
}));

const mockRuntimeConfig = jest.fn();
jest.mock('@/lib/runtime-config', () => ({
  getRuntimeConfig: () => mockRuntimeConfig(),
}));

const props = {
  source: 'test',
  videoId: 'video',
  episodeIndex: 0,
  searchTitle: '番剧',
};

describe('DanmakuTab reload controls', () => {
  beforeEach(() => {
    localStorage.clear();
    mockRuntimeConfig.mockReturnValue(undefined);
  });

  it('短剧隐藏外部匹配，保留站内弹幕重载和管理', async () => {
    mockRuntimeConfig.mockReturnValue({ ENABLE_USER_DANMAKU: true });
    const onReload = jest.fn().mockResolvedValue({ status: 'empty' });
    render(
      <ExternalDanmakuContext.Provider value={false}>
        <DanmakuTab {...props} onReload={onReload} />
      </ExternalDanmakuContext.Provider>,
    );
    expect(screen.queryByText('测试选集')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '站内弹幕' }),
    ).toBeInTheDocument();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: '重载弹幕' })),
    );
    expect(onReload).toHaveBeenCalledWith({ refreshData: true });
    fireEvent.click(screen.getByRole('button', { name: '管理' }));
    expect(
      screen.getByRole('button', { name: '测试返回' }),
    ).toBeInTheDocument();
  });

  it('opens my danmaku as a full panel view and returns to settings', () => {
    mockRuntimeConfig.mockReturnValue({ ENABLE_USER_DANMAKU: true });
    render(<DanmakuTab {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '管理' }));
    expect(
      screen.queryByRole('heading', { name: '弹幕匹配' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '测试返回' }));
    expect(
      screen.getByRole('heading', { name: '弹幕匹配', level: 3 }),
    ).toBeInTheDocument();
  });

  it('hides the my danmaku entry when user danmaku is disabled', () => {
    render(<DanmakuTab {...props} />);
    expect(
      screen.queryByRole('button', { name: '管理' }),
    ).not.toBeInTheDocument();
  });

  it('reloads data explicitly and disables repeated clicks while pending', async () => {
    let finish!: () => void;
    const onReload = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    render(<DanmakuTab {...props} onReload={onReload} />);
    const button = screen.getByRole('button', { name: '重载弹幕' });
    for (const name of ['弹幕匹配']) {
      expect(
        screen.getByRole('heading', { name, level: 3 }),
      ).toBeInTheDocument();
    }
    expect(button).toHaveClass('h-7', 'text-xs', 'bg-transparent');
    fireEvent.click(button);
    expect(onReload).toHaveBeenCalledWith({ refreshData: true });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button.querySelector('svg')).toHaveClass('ice-spinner');
    expect(button.querySelector('span')).toHaveClass('opacity-0');
    expect(button).toHaveTextContent('重载');
    fireEvent.click(button);
    expect(onReload).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish();
    });
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByRole('status')).toHaveTextContent('弹幕重载完成');
  });

  it('changes offsets without forcing another upstream request', () => {
    const onReload = jest.fn();
    render(<DanmakuTab {...props} onReload={onReload} />);
    fireEvent.click(screen.getByRole('button', { name: '延后 1 秒' }));
    expect(onReload).toHaveBeenCalledWith({ refreshData: false });
    expect(
      readDanmakuOffset(buildDanmakuScopeKey('test', 'video', 0) ?? ''),
    ).toBe(1);
  });

  it('keeps failed reloads recoverable', async () => {
    const onReload = jest.fn().mockRejectedValue(new Error('failed'));
    render(<DanmakuTab {...props} onReload={onReload} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重载弹幕' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      '弹幕重载失败，请稍后重试',
    );
    expect(screen.getByRole('button', { name: '重载弹幕' })).toBeEnabled();
  });

  it.each([
    [
      { status: 'loaded', count: 123 },
      '弹幕重载成功，已装载 123 条弹幕',
      'status',
    ],
    [{ status: 'empty' }, '弹幕重载完成，当前暂无弹幕', 'status'],
    [{ status: 'disabled' }, '弹幕已关闭，请先开启弹幕后重载', 'status'],
    [{ status: 'error' }, '弹幕重载失败，请稍后重试', 'alert'],
    [
      { status: 'rate-limited', retryAfterSeconds: 12 },
      '弹幕服务请求频繁，请 12 秒后重试',
      'alert',
    ],
  ])('reports the actual reload result %j', async (result, message, role) => {
    render(
      <DanmakuTab {...props} onReload={jest.fn().mockResolvedValue(result)} />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重载弹幕' }));
    });
    expect(screen.getByRole(role as string)).toHaveTextContent(
      message as string,
    );
  });

  it('ignores a stale reload result after changing episodes', async () => {
    let finish!: () => void;
    const onReload = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(<DanmakuTab {...props} onReload={onReload} />);
    fireEvent.click(screen.getByRole('button', { name: '重载弹幕' }));
    rerender(<DanmakuTab {...props} episodeIndex={1} onReload={onReload} />);
    await act(async () => {
      finish();
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重载弹幕' })).toBeEnabled();
  });

  it('仅在开启显示设置且插件就绪时在现有设置前渲染显示分组', () => {
    const artPlayer = {
      plugins: {
        artplayerPluginDanmuku: {
          option: {
            modes: [0, 1, 2],
            antiOverlap: true,
            synchronousPlayback: true,
            opacity: 0.7,
            margin: [10, '25%'],
            fontSize: 18,
            speed: 7.5,
            FONT_SIZE: { min: 14, max: 40 },
            MARGIN: {
              steps: [
                { name: '1/4', value: [10, '75%'] },
                { name: '半屏', value: [10, '50%'] },
                { name: '3/4', value: [10, '25%'] },
                { name: '满屏', value: [10, 10] },
              ],
            },
            SPEED: {
              steps: [
                { name: '极慢', value: 10 },
                { name: '较慢', value: 7.5 },
                { name: '适中', value: 5 },
                { name: '较快', value: 2.5 },
                { name: '极快', value: 1 },
              ],
            },
          },
          config: jest.fn(),
        },
      },
      on: jest.fn(),
      off: jest.fn(),
    };

    const { rerender } = render(
      <DanmakuTab {...props} artPlayer={artPlayer} />,
    );
    expect(screen.queryByRole('heading', { name: '显示' })).toBeNull();

    rerender(
      <DanmakuTab {...props} artPlayer={artPlayer} showDisplaySettings />,
    );
    const displayHeading = screen.getByRole('heading', {
      name: '显示',
      level: 3,
    });
    const offsetLabel = screen.getByText('时间偏移');
    expect(
      displayHeading.compareDocumentPosition(offsetLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('安卓返回从我的弹幕退回弹幕设置', () => {
    const back = installCloseWatcherMock();
    try {
      mockRuntimeConfig.mockReturnValue({ ENABLE_USER_DANMAKU: true });
      render(<DanmakuTab {...props} />);
      expect(back.instances).toHaveLength(0);

      fireEvent.click(screen.getByRole('button', { name: '管理' }));
      expect(
        screen.getByRole('button', { name: '测试返回' }),
      ).toBeInTheDocument();

      act(() => back.back());
      expect(
        screen.getByRole('heading', { name: '弹幕匹配', level: 3 }),
      ).toBeInTheDocument();
      expect(back.instances.every((watcher) => watcher.destroyed)).toBe(true);
    } finally {
      back.restore();
    }
  });
});
