import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import { ContinueWatchingPageClient } from '@/features/continue-watching/components/ContinueWatchingPageClient';
import { installCloseWatcherMock } from '@/test-utils/close-watcher';

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock(
  '@/features/continue-watching/hooks/useContinueWatchingItems',
  () => ({
    useContinueWatchingItems: () => ({
      items: [
        {
          key: 'src+1',
          source: 'src',
          id: '1',
          record: {
            title: '测试剧集',
            source_name: '源',
            cover: '',
            index: 1,
            total_episodes: 12,
            play_time: 60,
            total_time: 600,
            save_time: Date.now(),
          },
        },
      ],
      placeholder: false,
      counts: { all: 1, updated: 0, shelved: 0 },
      loading: false,
      refreshing: false,
      loadingMore: false,
      error: null,
      retry: jest.fn(),
      skeletonCount: 1,
      hasMore: false,
      loadMore: jest.fn(),
      removeItems: jest.fn().mockResolvedValue(undefined),
      removeItem: jest.fn().mockResolvedValue(undefined),
    }),
  }),
);
jest.mock('@/features/continue-watching/hooks/useTrackingList', () => ({
  useTrackingList: () => ({
    items: [],
    loaded: true,
    error: null,
    retry: jest.fn(),
  }),
}));
jest.mock('@/features/continue-watching/hooks/useTrackingGridEntries', () => ({
  useTrackingGridEntries: () => [],
}));
jest.mock(
  '@/features/continue-watching/components/ContinueWatchingGrid',
  () => ({
    ContinueWatchingGrid: ({
      entries,
    }: {
      entries: Array<{ key: string; onToggleSelect?: () => void }>;
    }) => (
      <div>
        {entries.map((entry) => (
          <button key={entry.key} type='button' onClick={entry.onToggleSelect}>
            勾选-{entry.key}
          </button>
        ))}
      </div>
    ),
    toRecordGridEntries: (
      items: Array<{ key: string }>,
      options: { onToggleSelect: (key: string) => void },
    ) =>
      items.map((item) => ({
        key: item.key,
        onToggleSelect: () => options.onToggleSelect(item.key),
      })),
  }),
);
jest.mock(
  '@/features/continue-watching/components/ContinueWatchingPageFrame',
  () => ({
    ContinueWatchingGridSkeleton: () => null,
    ContinueWatchingToolbarSkeleton: () => null,
    ContinueWatchingPageFrame: ({
      toolbar,
      children,
    }: {
      toolbar: ReactNode;
      children: ReactNode;
    }) => (
      <div>
        {toolbar}
        {children}
      </div>
    ),
  }),
);

it('继续观看页进入批量编辑后，安卓返回先关确认弹窗再退出编辑模式', async () => {
  const back = installCloseWatcherMock();
  try {
    render(
      <ContinueWatchingPageClient
        initialTracking={{ items: [], complete: true, fetchedAt: 1 }}
      />,
    );
    expect(back.instances).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(screen.getByRole('button', { name: '完成' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '勾选-src+1' }));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(await screen.findByText('删除 1 条播放记录？')).toBeInTheDocument();

    act(() => back.back());
    expect(screen.getByRole('button', { name: '完成' })).toBeInTheDocument();

    act(() => back.back());
    expect(screen.queryByRole('button', { name: '完成' })).toBeNull();
    expect(screen.getByRole('button', { name: '编辑' })).toBeInTheDocument();
  } finally {
    back.restore();
  }
});
