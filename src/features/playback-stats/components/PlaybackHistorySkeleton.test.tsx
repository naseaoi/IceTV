import { act, fireEvent, render, screen } from '@testing-library/react';

import {
  PlaybackHistoryGridSkeleton,
  PlaybackHistoryLibrary,
  PlaybackHistoryPageSkeleton,
} from '@/features/playback-stats/components/PlaybackHistoryLibrary';
import { PlaybackHistoryPreviewSkeleton } from '@/features/playback-stats/components/PlaybackHistoryPreview';
import {
  usePlaybackHistory,
  usePlaybackHistoryPlaceholder,
  usePlayHistorySession,
} from '@/features/playback-stats/hooks/usePlaybackHistory';
import type { WatchHistoryEntry } from '@/lib/types';
import { installCloseWatcherMock } from '@/test-utils/close-watcher';

jest.mock('@/features/playback-stats/hooks/usePlaybackHistory', () => ({
  usePlaybackHistoryPlaceholder: jest.fn(),
  usePlaybackHistory: jest.fn(),
  usePlayHistorySession: jest.fn(),
}));
jest.mock('@/components/ScrollableRow', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

jest.mock('@/features/playback-stats/components/HistoryPosterCard', () => ({
  HistoryPosterCard: () => <div />,
}));

const sessions = Array.from({ length: 6 }, (_, index) => ({
  id: String(index),
  last_watched_at: Date.now() - (index < 2 ? 0 : 86400000),
})) as WatchHistoryEntry[];

it('历史列表按已有缓存的日期分区和六条数量占位', () => {
  jest.mocked(usePlaybackHistoryPlaceholder).mockReturnValue({
    count: 10,
    snapshot: { items: sessions, nextCursor: null },
  });
  const { container } = render(<PlaybackHistoryGridSkeleton />);
  expect(container.querySelectorAll('.aspect-\\[2\\/3\\]')).toHaveLength(6);
  expect(container.querySelectorAll('.grid')).toHaveLength(2);
});

it('预览按已知条数占位，已知为空时占住整排且不提前显示空状态文案', () => {
  jest.mocked(usePlaybackHistoryPlaceholder).mockReturnValue({
    count: 3,
    snapshot: { items: sessions, nextCursor: null },
  });
  const { container, rerender } = render(<PlaybackHistoryPreviewSkeleton />);
  expect(container.querySelectorAll('.aspect-\\[2\\/3\\]')).toHaveLength(3);
  jest
    .mocked(usePlaybackHistoryPlaceholder)
    .mockReturnValue({ count: 0, snapshot: { items: [], nextCursor: null } });
  rerender(<PlaybackHistoryPreviewSkeleton />);
  expect(container.querySelectorAll('.border-dashed')).not.toHaveLength(0);
  expect(
    container.querySelectorAll('.skeleton.aspect-\\[2\\/3\\]'),
  ).toHaveLength(0);
  expect(container).not.toHaveTextContent('还没有观看记录');
});

it('搜索、编辑与加载骨架共用工具栏高度', () => {
  jest.mocked(usePlaybackHistoryPlaceholder).mockReturnValue({
    count: sessions.length,
    snapshot: null,
  });
  jest.mocked(usePlaybackHistory).mockReturnValue({
    error: null,
    retry: jest.fn(),
    items: sessions,
    loading: false,
    loadingMore: false,
    refreshing: false,
    pageSize: 24,
    searchText: '',
    setSearchText: jest.fn(),
    searchKeyword: '',
    hasMore: false,
    loadMore: jest.fn(),
    removeEntries: jest.fn(),
  });
  jest.mocked(usePlayHistorySession).mockReturnValue({
    playHistoryItem: jest.fn(),
    prefetchPlayPage: jest.fn(),
    pendingEntryId: null,
  });
  const { container, rerender } = render(<PlaybackHistoryPageSkeleton />);
  const toolbarClass = container.firstElementChild?.className;
  expect(container.firstElementChild).toHaveClass('min-h-16');
  rerender(<PlaybackHistoryLibrary />);
  expect(container.firstElementChild?.className).toBe(toolbarClass);
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect(screen.getByRole('button', { name: '完成' })).toBeInTheDocument();
  expect(container.firstElementChild?.className).toBe(toolbarClass);
});

it('无快照时按计数占位', () => {
  jest
    .mocked(usePlaybackHistoryPlaceholder)
    .mockReturnValue({ count: 7, snapshot: null });
  const { container } = render(<PlaybackHistoryGridSkeleton />);
  expect(container.querySelectorAll('.aspect-\\[2\\/3\\]')).toHaveLength(7);
});

it('安卓返回退出观看历史批量编辑模式', () => {
  const back = installCloseWatcherMock();
  try {
    jest.mocked(usePlaybackHistoryPlaceholder).mockReturnValue({
      count: sessions.length,
      snapshot: null,
    });
    jest.mocked(usePlaybackHistory).mockReturnValue({
      error: null,
      retry: jest.fn(),
      items: sessions,
      loading: false,
      loadingMore: false,
      refreshing: false,
      pageSize: 24,
      searchText: '',
      setSearchText: jest.fn(),
      searchKeyword: '',
      hasMore: false,
      loadMore: jest.fn(),
      removeEntries: jest.fn(),
    });
    jest.mocked(usePlayHistorySession).mockReturnValue({
      playHistoryItem: jest.fn(),
      prefetchPlayPage: jest.fn(),
      pendingEntryId: null,
    });
    render(<PlaybackHistoryLibrary />);
    expect(back.instances).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(screen.getByRole('button', { name: '完成' })).toBeInTheDocument();

    act(() => back.back());
    expect(screen.queryByRole('button', { name: '完成' })).toBeNull();
    expect(screen.getByRole('button', { name: '编辑' })).toBeInTheDocument();
  } finally {
    back.restore();
  }
});
