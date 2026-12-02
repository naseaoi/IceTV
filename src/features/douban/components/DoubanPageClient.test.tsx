import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import { DoubanPageClient } from '@/features/douban/components/DoubanPageClient';
import { useDoubanFeed } from '@/features/douban/hooks/useDoubanFeed';
import type { SourceFeedItem } from '@/features/douban/lib/source-category-feed';
import {
  warmupDanmakuForNavigation,
  warmupDanmakuSearchForNavigation,
} from '@/features/play/lib/danmaku/navigation-warmup';

const mockPush = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, prefetch: jest.fn() }),
  useSearchParams: () =>
    new URLSearchParams({ type: 'custom', c: 'source:alpha:5' }),
}));
jest.mock('@/components/AuthProvider', () => ({
  useAuthSession: () => ({ session: { status: 'authenticated' } }),
}));
jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/components/DoubanCustomSelector', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/DoubanSelector', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/PosterCard', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/CoverImage', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/CardInteractionProvider', () => ({
  useCardInteractionManager: () => ({
    showActionSheet: jest.fn(),
    hideActionSheet: jest.fn(),
    showConfirm: jest.fn(),
    ensureFavoritesLoaded: jest.fn(),
    getFavoriteStatus: jest.fn(),
  }),
  useFavoriteStatus: () => false,
}));
jest.mock('@/components/VirtualizedGrid', () => ({
  VirtualizedGrid: <T,>({
    items,
    getKey,
    renderItem,
  }: {
    items: T[];
    getKey: (item: T) => string;
    renderItem: (item: T) => ReactNode;
  }) => (
    <>
      {items.map((item) => (
        <div key={getKey(item)}>{renderItem(item)}</div>
      ))}
    </>
  ),
}));
jest.mock('@/features/douban/components/DoubanFilterBar', () => ({
  DoubanFilterBar: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/features/douban/hooks/useDoubanFeed', () => ({
  useDoubanFeed: jest.fn(),
}));
jest.mock('@/features/douban/hooks/useInfiniteScroll', () => ({
  useInfiniteScroll: () => ({ current: null }),
}));
jest.mock('@/hooks/useLongPress', () => ({
  useLongPress: () => ({}),
}));
jest.mock('@/features/play/lib/danmaku/navigation-warmup', () => ({
  warmupDanmakuForNavigation: jest.fn(),
  warmupDanmakuSearchForNavigation: jest.fn(),
}));

describe('源站分类卡片点击预判', () => {
  beforeEach(() => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: true });
    mockPush.mockClear();
    jest.useFakeTimers();
    jest.mocked(warmupDanmakuForNavigation).mockClear();
    jest.mocked(warmupDanmakuSearchForNavigation).mockClear();
    document.cookie =
      'auth_meta=' + encodeURIComponent(JSON.stringify({ username: 'tester' }));
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    document.cookie = 'auth_meta=; Max-Age=0';
  });

  it.each([
    ['短剧', '1'],
    ['漫剧', '1'],
    ['电影', null],
    ['动态漫', null],
  ] as const)('按当前选中频道 %s 判定', (name, expected) => {
    const item: SourceFeedItem = {
      id: '1',
      source: 'beta',
      title: '作品',
      poster: '',
      rate: '',
      year: '2026',
      episodes: 1,
    };
    jest.mocked(useDoubanFeed).mockReturnValue({
      doubanData: [item],
      loading: false,
      hasMore: false,
      isLoadingMore: false,
      primarySelection: 'source:beta:6',
      secondarySelection: '',
      multiLevelValues: {},
      selectedWeekday: 'Mon',
      customCategories: [
        { type: 'source', query: 'alpha:5', name: '电影', channel: true },
        { type: 'source', query: 'beta:6', name, channel: true },
      ],
      sourceCategoryLocked: false,
      handlePrimaryChange: jest.fn(),
      handleSecondaryChange: jest.fn(),
      handleMultiLevelChange: jest.fn(),
      handleWeekdayChange: jest.fn(),
      loadNextPage: jest.fn(),
      loadFailed: false,
      retryLoad: jest.fn(),
      calendarStale: false,
    });
    render(<DoubanPageClient />);
    const title = screen.getByText('作品');
    fireEvent.mouseEnter(title);
    act(() => jest.advanceTimersByTime(200));
    expect(mockPush).not.toHaveBeenCalled();
    fireEvent.click(title);
    expect(warmupDanmakuSearchForNavigation).toHaveBeenCalledTimes(
      expected ? 0 : 1,
    );
    expect(warmupDanmakuForNavigation).toHaveBeenCalledTimes(expected ? 0 : 1);
    const url = new URL(mockPush.mock.calls[0][0], 'http://localhost');
    expect(url.searchParams.get('portrait')).toBe(expected);
  });
});
