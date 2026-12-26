import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import { PAGE_VIEWPORT_CLASS } from '@/components/page-container';
import { DoubanPageClient } from '@/features/douban/components/DoubanPageClient';
import { useDoubanFeed } from '@/features/douban/hooks/useDoubanFeed';
import type { SourceFeedItem } from '@/features/douban/lib/source-category-feed';
import {
  warmupDanmakuForNavigation,
  warmupDanmakuSearchForNavigation,
} from '@/features/play/lib/danmaku/navigation-warmup';

const mockPush = jest.fn();
let mockAuthStatus: 'authenticated' | 'guest' = 'authenticated';
let mockSearchParams = new URLSearchParams({
  type: 'custom',
  c: 'source:alpha:5',
});

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, prefetch: jest.fn() }),
  useSearchParams: () => mockSearchParams,
}));
jest.mock('@/components/AuthProvider', () => ({
  useAuthSession: () => ({ session: { status: mockAuthStatus } }),
}));
jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/components/DoubanCustomSelector', () => ({
  __esModule: true,
  default: ({
    customCategories,
    canAccessSources,
  }: {
    customCategories: { name: string; sourceName?: string }[];
    canAccessSources?: boolean;
  }) => (
    <div
      data-testid='custom-selector'
      data-can-access-sources={String(canAccessSources)}
    >
      {customCategories.map((cat) => cat.sourceName || cat.name).join(',')}
    </div>
  ),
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
  DoubanFilterBar: ({ children }: { children: ReactNode }) => (
    <div data-testid='filter-bar'>{children}</div>
  ),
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
    mockAuthStatus = 'authenticated';
    mockSearchParams = new URLSearchParams({
      type: 'custom',
      c: 'source:alpha:5',
    });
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
      browseSources: [],
      browseSource: '',
      handleSourceChange: jest.fn(),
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

describe('源站分类页登录态筛选区展示', () => {
  beforeEach(() => {
    mockAuthStatus = 'authenticated';
    mockSearchParams = new URLSearchParams({
      type: 'custom',
      c: 'source:alpha:5',
    });
  });

  const baseFeed = {
    doubanData: [],
    loading: false,
    hasMore: false,
    isLoadingMore: false,
    primarySelection: 'source:alpha:5',
    secondarySelection: '',
    multiLevelValues: {},
    selectedWeekday: 'Mon',
    customCategories: [
      {
        type: 'source' as const,
        query: 'alpha:5',
        name: '短剧',
        channel: true,
        sourceName: '甲资源',
      },
      {
        type: 'source' as const,
        query: 'beta:6',
        name: '短剧',
        channel: true,
        sourceName: '乙资源',
      },
    ],
    browseSources: [],
    browseSource: '',
    handleSourceChange: jest.fn(),
    sourceCategoryLocked: false,
    handlePrimaryChange: jest.fn(),
    handleSecondaryChange: jest.fn(),
    handleMultiLevelChange: jest.fn(),
    handleWeekdayChange: jest.fn(),
    loadNextPage: jest.fn(),
    loadFailed: false,
    retryLoad: jest.fn(),
    calendarStale: false,
  };

  it('游客访问独立源站分类页时不渲染筛选栏、源站列表与底部空/错状态，直接展示登录提示', () => {
    mockAuthStatus = 'guest';
    mockSearchParams = new URLSearchParams({
      type: 'custom',
      c: 'source:短剧',
    });
    jest.mocked(useDoubanFeed).mockReturnValue({
      ...baseFeed,
      primarySelection: 'source:短剧',
      customCategories: [
        { type: 'source', query: '短剧', name: '短剧', channel: true },
      ],
      browseSources: [],
      browseSource: '',
      handleSourceChange: jest.fn(),
      sourceCategoryLocked: true,
    });

    render(<DoubanPageClient />);

    expect(screen.queryByTestId('filter-bar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('custom-selector')).not.toBeInTheDocument();
    expect(screen.queryByText('暂无相关内容')).not.toBeInTheDocument();
    expect(screen.queryByText('已加载全部')).not.toBeInTheDocument();
    expect(screen.getByText('需要登录')).toBeInTheDocument();
    expect(
      screen.getByText('需要登录').parentElement?.parentElement?.parentElement,
    ).toHaveClass(...PAGE_VIEWPORT_CLASS.split(' '));
    expect(screen.getByRole('link', { name: '前往登录' })).toHaveAttribute(
      'href',
      '/login?redirect=%2Fdouban%3Ftype%3Dcustom%26c%3Dsource%253A%25E7%259F%25AD%25E5%2589%25A7',
    );
  });

  it('登录用户访问独立源站分类页时正常渲染筛选栏与源站列表', () => {
    mockAuthStatus = 'authenticated';
    jest.mocked(useDoubanFeed).mockReturnValue(baseFeed);

    render(<DoubanPageClient />);

    expect(screen.getByTestId('filter-bar')).toBeInTheDocument();
    expect(screen.getByTestId('custom-selector')).toHaveAttribute(
      'data-can-access-sources',
      'true',
    );
    expect(screen.getByTestId('custom-selector')).toHaveTextContent(
      '甲资源,乙资源',
    );
  });
});
