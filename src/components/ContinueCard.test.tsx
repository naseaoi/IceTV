import { act, fireEvent, render, screen } from '@testing-library/react';

import type { CardAction } from '@/components/card-actions/actions';
import ContinueCard from '@/components/ContinueCard';
import { useOpenWatchRecord } from '@/components/watch-record-context';
import {
  isFavorited,
  saveFavorite,
  setFavoriteTracking,
  setPlayRecordTracking,
} from '@/lib/db.client';
import {
  hasPlayRecordUpdate,
  markPlayRecordMessageRead,
  markPlayRecordUpdateRead as acknowledgeUpdate,
} from '@/lib/play-records';
import { showToast } from '@/lib/toast';
import type { PlayRecord } from '@/lib/types';

jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
  dismissToast: jest.fn(),
}));

const showActionSheet = jest.fn();
const openWatchRecord = jest.fn();

jest.mock('@/components/watch-record-context', () => ({
  useOpenWatchRecord: jest.fn(),
}));

jest.mock('@/lib/db.client', () => ({
  deleteFavorite: jest.fn(),
  deletePlayRecord: jest.fn(),
  isFavorited: jest.fn().mockResolvedValue(false),
  markPlayRecordUpdateRead: jest.fn(),
  saveFavorite: jest.fn(),
  setFavoriteTracking: jest.fn(),
  setPlayRecordTracking: jest.fn(),
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

jest.mock('@/components/CardInteractionProvider', () => ({
  useCardInteractionManager: () => ({
    showActionSheet,
    showConfirm: jest.fn(),
  }),
}));

jest.mock('@/components/CoverImage', () => ({
  __esModule: true,
  default: ({ alt }: { alt: string }) => <div aria-label={alt} />,
}));

jest.mock('@/hooks/useLongPress', () => ({
  useLongPress: () => ({}),
}));

const baseProps = {
  source: 'source-key',
  id: 'video-id',
  title: '测试影片',
  poster: '/poster.webp',
  currentEpisode: 3,
  totalEpisodes: 12,
  progress: 50,
  resumeTime: 120,
};

describe('ContinueCard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(useOpenWatchRecord).mockReturnValue(openWatchRecord);
  });

  it('右键菜单按顺序包含标记评分，并传递作品信息', async () => {
    render(
      <ContinueCard
        {...baseProps}
        year='2026'
        sourceName='测试源站'
        query='搜索标题'
        hasUpdate
      />,
    );
    await act(async () => {
      fireEvent.contextMenu(
        screen.getByRole('link', { name: '继续播放 测试影片' }),
      );
    });
    const actions: CardAction[] = showActionSheet.mock.calls[0][1].actions;
    expect(actions.map(({ label }) => label)).toEqual([
      '立即播放',
      '加入收藏',
      '标记评分',
      '标为已读',
      '取消追更',
      '删除记录',
    ]);
    actions.find(({ id }) => id === 'watch-record')?.onClick();
    expect(openWatchRecord).toHaveBeenCalledWith({
      source: 'source-key',
      id: 'video-id',
      title: '测试影片',
      year: '2026',
      cover: '/poster.webp',
      sourceName: '测试源站',
      totalEpisodes: 12,
      searchTitle: '搜索标题',
    });
  });

  it('分组记录收藏和标记评分均传未知集数', async () => {
    jest.mocked(isFavorited).mockResolvedValueOnce(false);
    render(
      <ContinueCard
        {...baseProps}
        totalEpisodes={11}
        resumeGroup={{ label: '简中', index: 3, total: 11 }}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    });
    const actions: CardAction[] = showActionSheet.mock.calls[0][1].actions;
    await act(async () => {
      await actions.find(({ id }) => id === 'favorite')?.onClick();
      actions.find(({ id }) => id === 'watch-record')?.onClick();
    });
    expect(saveFavorite).toHaveBeenCalledWith(
      baseProps.source,
      baseProps.id,
      expect.objectContaining({ total_episodes: 0 }),
    );
    expect(openWatchRecord).toHaveBeenCalledWith(
      expect.objectContaining({ totalEpisodes: 0 }),
    );
  });

  it('无 Provider 时隐藏标记评分', async () => {
    jest.mocked(useOpenWatchRecord).mockReturnValue(null);
    render(<ContinueCard {...baseProps} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    });
    const actions: CardAction[] = showActionSheet.mock.calls[0][1].actions;
    expect(actions.map(({ label }) => label)).toEqual([
      '立即播放',
      '加入收藏',
      '取消追更',
      '删除记录',
    ]);
  });

  it('剧集显示当前集与剩余时长', () => {
    render(<ContinueCard {...baseProps} recordDuration={1500} />);

    expect(screen.getByText('第 3/12 集 · 剩 23 分钟')).toHaveAttribute(
      'data-continue-meta',
    );
  });

  it('有更新时在海报上显示更新角标，集数行不变', () => {
    render(<ContinueCard {...baseProps} hasUpdate availableEpisodes={14} />);

    expect(screen.getByText('更新至 14 集')).toHaveAttribute(
      'data-continue-update',
    );
    expect(screen.getByText('第 3/12 集 · 看到 02:00')).toHaveAttribute(
      'data-continue-meta',
    );
  });

  it.each([
    [7_200, 3_000, '剩 1 小时 10 分'],
    [3_600, 0, '未开始'],
    [undefined, 120, '看到 02:00'],
  ])(
    '单集作品按时长 %s 与进度 %s 显示 %s',
    (recordDuration, resumeTime, expected) => {
      render(
        <ContinueCard
          {...baseProps}
          currentEpisode={1}
          totalEpisodes={1}
          recordDuration={recordDuration}
          resumeTime={resumeTime}
        />,
      );

      expect(screen.getByText(expected)).toHaveAttribute('data-continue-meta');
    },
  );

  it('播出日角标只在没有更新时显示', () => {
    const schedule = { tone: 'today', label: '今天更新' } as const;
    const { rerender } = render(
      <ContinueCard {...baseProps} schedule={schedule} />,
    );
    expect(screen.getByText('今天更新')).toHaveAttribute(
      'data-continue-schedule',
    );

    rerender(
      <ContinueCard
        {...baseProps}
        schedule={schedule}
        hasUpdate
        availableEpisodes={14}
      />,
    );
    expect(screen.queryByText('今天更新')).toBeNull();
    expect(screen.getByText('更新至 14 集')).toBeInTheDocument();
  });

  it('未开始的收藏没有进度与删除记录，追更开关写在收藏上', async () => {
    jest.mocked(setFavoriteTracking).mockResolvedValueOnce({
      tracking_enabled: false,
    } as Awaited<ReturnType<typeof setFavoriteTracking>>);
    const { container } = render(
      <ContinueCard
        {...baseProps}
        kind='favorite'
        currentEpisode={0}
        progress={0}
        resumeTime={0}
      />,
    );
    expect(screen.getByText('共 12 集 · 未开始')).toHaveAttribute(
      'data-continue-meta',
    );
    expect(container.querySelector('[data-continue-progress]')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    });
    const actions: CardAction[] = showActionSheet.mock.calls[0][1].actions;
    expect(actions.map(({ label }) => label)).not.toContain('删除记录');
    await act(async () => {
      await actions.find(({ id }) => id === 'tracking')?.onClick();
    });
    expect(setFavoriteTracking).toHaveBeenCalledWith(
      'source-key',
      'video-id',
      false,
    );
    expect(setPlayRecordTracking).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('已取消追更', 'success');
  });
});

it.each([false, true])(
  '继续观看菜单收藏状态为 %s 时提示实际结果',
  async (favorited) => {
    jest.clearAllMocks();
    jest.mocked(isFavorited).mockResolvedValueOnce(favorited);
    render(<ContinueCard {...baseProps} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    });
    const actions: CardAction[] = showActionSheet.mock.calls[0][1].actions;
    await act(async () => {
      await actions.find(({ id }) => id === 'favorite')?.onClick();
    });
    expect(showToast).toHaveBeenCalledWith(
      favorited ? '已取消收藏' : '已加入收藏',
      'success',
    );
  },
);

it.each([false, true])(
  '继续观看菜单追更状态为 %s 时提示实际结果',
  async (trackingEnabled) => {
    jest.clearAllMocks();
    jest.mocked(setPlayRecordTracking).mockResolvedValueOnce({
      tracking_enabled: !trackingEnabled,
    } as Awaited<ReturnType<typeof setPlayRecordTracking>>);
    render(<ContinueCard {...baseProps} trackingEnabled={trackingEnabled} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    });
    const actions: CardAction[] = showActionSheet.mock.calls[0][1].actions;
    await act(async () => {
      await actions.find(({ id }) => id === 'tracking')?.onClick();
    });
    expect(showToast).toHaveBeenCalledWith(
      trackingEnabled ? '已取消追更' : '已开启追更',
      'success',
    );
  },
);

it('继续观看菜单收藏失败时不提示成功', async () => {
  jest.clearAllMocks();
  jest.mocked(saveFavorite).mockRejectedValueOnce(new Error('failed'));
  render(<ContinueCard {...baseProps} />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
  });
  const actions: CardAction[] = showActionSheet.mock.calls[0][1].actions;
  await expect(
    actions.find(({ id }) => id === 'favorite')?.onClick(),
  ).rejects.toThrow('failed');
  expect(showToast).not.toHaveBeenCalled();
});

it('读消息后继续展示更新角标，卡片确认更新后清除角标', () => {
  const read = markPlayRecordMessageRead({
    index: 3,
    total_episodes: 14,
    update_baseline_episodes: 12,
  } as PlayRecord);
  const { rerender } = render(
    <ContinueCard
      {...baseProps}
      hasUpdate={hasPlayRecordUpdate(read)}
      availableEpisodes={14}
    />,
  );
  expect(screen.getByText('更新至 14 集')).toBeInTheDocument();
  rerender(
    <ContinueCard
      {...baseProps}
      hasUpdate={hasPlayRecordUpdate(acknowledgeUpdate(read))}
      availableEpisodes={14}
    />,
  );
  expect(screen.queryByText('更新至 14 集')).not.toBeInTheDocument();
});

it('收藏读取失败保留未知并禁用切换，重新打开菜单重试', async () => {
  jest.clearAllMocks();
  jest
    .mocked(isFavorited)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(true);
  render(<ContinueCard {...baseProps} />);
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: '更多操作' })),
  );
  const action: CardAction = showActionSheet.mock.calls[0][1].actions.find(
    (action: CardAction) => action.id === 'favorite',
  );
  expect(action.disabled).toBe(true);
  await act(async () => action.onClick());
  expect(saveFavorite).not.toHaveBeenCalled();
  expect(showToast).not.toHaveBeenCalled();
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: '更多操作' })),
  );
  const retry: CardAction = showActionSheet.mock.calls[1][1].actions.find(
    (action: CardAction) => action.id === 'favorite',
  );
  expect(retry.label).toBe('取消收藏');
  expect(retry.disabled).not.toBe(true);
});
