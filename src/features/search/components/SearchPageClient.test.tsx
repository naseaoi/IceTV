import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, Suspense, useState } from 'react';

import VideoCard, { type VideoCardProps } from '@/components/VideoCard';
import { warmupDanmakuSearchForNavigation } from '@/features/play/lib/danmaku/navigation-warmup';
import SearchPageClient from '@/features/search/components/SearchPageClient';
import SearchResultFilter from '@/features/search/components/SearchResultFilter';
import { VirtualizedSearchGrid } from '@/features/search/components/VirtualizedSearchGrid';
import {
  type AggregatedResultItem,
  useSearchAggregation,
} from '@/features/search/hooks/useSearchAggregation';
import { useSearchExecution } from '@/features/search/hooks/useSearchExecution';
import { useSearchViewMode } from '@/features/search/hooks/useSearchViewMode';
import {
  SEARCH_DESKTOP_BAR_ROW_CLASS,
  SEARCH_FILTER_GROUP_SHAPE_CLASS,
  SEARCH_FILTER_TRIGGER_SHAPE_CLASS,
} from '@/features/search/lib/search-layout';
import {
  clearSearchSnapshotCache,
  getSearchSnapshot,
  setSearchSnapshot,
} from '@/features/search/lib/searchSnapshotCache';
import { readFluidSearch } from '@/lib/local-preferences';
import type { SearchResult } from '@/lib/types';

const mockPush = jest.fn();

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
jest.mock('@/hooks/useLongPress', () => ({
  useLongPress: () => ({}),
}));

jest.mock('@/lib/db.client', () => ({
  ...jest.requireActual('@/lib/db.client'),
  addSearchHistory: jest.fn(),
}));
jest.mock('@/lib/local-preferences', () => ({
  ...jest.requireActual('@/lib/local-preferences'),
  readFluidSearch: jest.fn(() => true),
}));
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: jest.fn(),
    push: mockPush,
    prefetch: jest.fn(),
  }),
  useSearchParams: jest.fn(() => new URLSearchParams({ q: 'Title' })),
}));
jest.mock('@/components/AuthenticatedRoute', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/components/AuthProvider', () => ({
  useAuthSession: () => ({
    session: { status: 'authenticated', role: 'user' },
  }),
}));
jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/components/SearchBox', () => ({
  ...jest.requireActual('@/components/SearchBox'),
  __esModule: true,
  default: () => null,
}));
jest.mock('@/features/search/components/SearchResultFilter', () => ({
  __esModule: true,
  default: jest.fn(() => null),
}));
jest.mock('@/components/VideoCard', () => ({
  __esModule: true,
  default: jest.fn(({ title, animateEntrance }: VideoCardProps) => (
    <div data-animate-entrance={String(Boolean(animateEntrance))}>{title}</div>
  )),
}));
jest.mock('@/features/play/lib/danmaku/navigation-warmup', () => ({
  warmupDanmakuForNavigation: jest.fn(),
  warmupDanmakuSearchForNavigation: jest.fn(),
}));
jest.mock('@/features/search/components/MobileSearchFilterControls', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/features/search/components/SearchHistory', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/features/search/components/SearchPageSkeleton', () => ({
  SearchResultsLoading: () => <div role='status' aria-label='正在搜索' />,
}));
jest.mock('@/features/search/components/VirtualizedSearchGrid', () => ({
  VirtualizedSearchGrid: jest.fn(
    <T,>({
      items,
      getKey,
      renderItem,
    }: {
      items: T[];
      getKey: (item: T) => string;
      renderItem: (item: T) => ReactNode;
    }) => (
      <div>
        {items.map((item) => (
          <div key={getKey(item)}>{renderItem(item)}</div>
        ))}
      </div>
    ),
  ),
}));
jest.mock('@/features/search/hooks/useSearchAggregation', () => ({
  reconcileSearchFilter: jest.requireActual(
    '@/features/search/hooks/useSearchAggregation',
  ).reconcileSearchFilter,
  useSearchAggregation: jest.fn(),
}));
jest.mock('@/features/search/hooks/useSearchExecution', () => ({
  clearSearchSnapshotCache: jest.fn(),
  useSearchExecution: jest.fn(),
}));
jest.mock('@/features/search/hooks/useSearchHistory', () => ({
  useSearchHistory: () => ({ history: [], loading: false }),
}));
jest.mock('@/features/search/hooks/useSearchViewMode', () => ({
  useSearchViewMode: jest.fn(),
}));

const item: SearchResult = {
  id: '1',
  title: 'Title',
  poster: '',
  episodes: ['/episode.m3u8'],
  episodes_titles: ['1'],
  year: '2026',
  source: 'source',
  source_name: 'Source',
};

function setup({
  results = [],
  loading = false,
  matching = false,
  failed = false,
  retrying = false,
  error = null,
}: {
  results?: SearchResult[];
  loading?: boolean;
  matching?: boolean;
  failed?: boolean;
  retrying?: boolean;
  error?: string | null;
} = {}) {
  jest.mocked(useSearchExecution).mockReturnValue({
    error,
    retry: jest.fn(),
    failedSources: failed ? [{ key: 'source', name: 'Source' }] : [],
    retryingFailed: retrying,
    retryFailedSources: jest.fn(),
    isLoading: loading,
    setIsLoading: jest.fn(),
    showResults: true,
    setShowResults: jest.fn(),
    searchResults: results,
    totalSources: 1,
    completedSources: loading ? 0 : 1,
    useFluidSearch: true,
    setUseFluidSearch: jest.fn(),
  });
  jest.mocked(useSearchAggregation).mockReturnValue({
    isMatchingLoading: matching,
    filterOptions: { categoriesAll: [], categoriesAgg: [] },
    filteredAllResults: results,
    filteredAggResults: [],
    itemContentKinds: new Map(),
    getGroupRef: jest.fn(),
  });
  jest.mocked(useSearchViewMode).mockReturnValue(['agg', jest.fn()]);
}

describe('搜索卡片的竖版 URL 提示', () => {
  const originalMatchMedia = window.matchMedia;
  const mockCardImplementation = jest
    .mocked(VideoCard)
    .getMockImplementation()!;

  beforeEach(() => {
    mockPush.mockClear();
    window.matchMedia = jest.fn().mockReturnValue({ matches: true });
    const ActualVideoCard = jest.requireActual<
      typeof import('@/components/VideoCard')
    >('@/components/VideoCard').default;
    jest
      .mocked(VideoCard)
      .mockImplementation((props) => <ActualVideoCard {...props} />);
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    jest.mocked(VideoCard).mockImplementation(mockCardImplementation);
  });
  it.each(['agg', 'all'] as const)(
    '%s 视图复用组内分类补齐并排除影视',
    async (view) => {
      const results: SearchResult[] = [
        { ...item, source: 'short', type_name: '短剧' },
        { ...item, source: 'unlabelled', type_name: '女频恋爱' },
        { ...item, source: 'manju', class: 'AI漫剧' },
        { ...item, source: 'film', title: 'Film', type_name: '电影' },
      ];
      setup({ results });
      jest.mocked(VideoCard).mockClear();
      jest.mocked(useSearchViewMode).mockReturnValue([view, jest.fn()]);
      jest
        .mocked(useSearchAggregation)
        .mockImplementation(
          jest.requireActual<
            typeof import('@/features/search/hooks/useSearchAggregation')
          >('@/features/search/hooks/useSearchAggregation')
            .useSearchAggregation,
        );
      render(<SearchPageClient />);
      await waitFor(() => expect(screen.getByText('Film')).toBeInTheDocument());
      const cards = screen.getAllByText('Title');
      expect(cards.length).toBeGreaterThan(0);
      for (const card of cards) {
        mockPush.mockClear();
        fireEvent.click(card);
        const url = new URL(mockPush.mock.calls[0][0], 'http://localhost');
        expect(url.searchParams.get('portrait')).toBe('1');
      }
      mockPush.mockClear();
      fireEvent.click(screen.getByText('Film'));
      const filmUrl = new URL(mockPush.mock.calls[0][0], 'http://localhost');
      expect(filmUrl.searchParams.has('portrait')).toBe(false);
    },
  );
});

describe('搜索筛选栏几何', () => {
  it('查询参数等待期间由外层路由边界承接', () => {
    const { SearchPageSkeleton } = jest.requireActual<
      typeof import('@/features/search/components/SearchPageSkeleton')
    >('@/features/search/components/SearchPageSkeleton');
    const pending = new Promise(() => undefined);
    jest.mocked(useSearchParams).mockImplementation(() => {
      throw pending;
    });

    try {
      render(
        <Suspense fallback={<div role='status'>等待查询参数</div>}>
          <SearchPageSkeleton />
        </Suspense>,
      );
      expect(screen.getByRole('status')).toHaveTextContent('等待查询参数');
    } finally {
      jest
        .mocked(useSearchParams)
        .mockReturnValue(
          new URLSearchParams({ q: 'Title' }) as ReturnType<
            typeof useSearchParams
          >,
        );
    }
  });

  it('骨架与真实栏共用行、筛选组和按钮的几何常量', () => {
    const { SearchPageSkeleton } = jest.requireActual<
      typeof import('@/features/search/components/SearchPageSkeleton')
    >('@/features/search/components/SearchPageSkeleton');
    const { default: SearchResultFilter } = jest.requireActual<
      typeof import('@/features/search/components/SearchResultFilter')
    >('@/features/search/components/SearchResultFilter');

    const skeleton = render(<SearchPageSkeleton />);
    setup({ loading: true });
    const page = render(<SearchPageClient />);
    const filter = render(
      <SearchResultFilter categories={[]} values={{}} onChange={jest.fn()} />,
    );

    for (const { container } of [skeleton, page]) {
      expect(
        container.querySelector('[data-nav-subbar]')?.firstElementChild,
      ).toHaveClass(SEARCH_DESKTOP_BAR_ROW_CLASS);
    }
    for (const { container } of [skeleton, filter]) {
      const group = container.getElementsByClassName(
        SEARCH_FILTER_GROUP_SHAPE_CLASS,
      )[0];
      expect(group).toBeInTheDocument();
      const triggers = group.getElementsByClassName(
        SEARCH_FILTER_TRIGGER_SHAPE_CLASS,
      );
      expect(triggers.length).toBeGreaterThan(0);
      for (const trigger of Array.from(triggers)) {
        expect(trigger.textContent).not.toBe('');
      }
    }
  });
});

describe('搜索结果区状态', () => {
  it('初始搜索与切换关键词均不按原始关键词预热弹幕', () => {
    jest.mocked(warmupDanmakuSearchForNavigation).mockClear();
    setup({ loading: true });
    const { rerender } = render(<SearchPageClient />);
    expect(warmupDanmakuSearchForNavigation).not.toHaveBeenCalled();

    jest
      .mocked(useSearchParams)
      .mockReturnValue(
        new URLSearchParams({ q: '庆余' }) as ReturnType<
          typeof useSearchParams
        >,
      );
    try {
      rerender(<SearchPageClient />);
      expect(warmupDanmakuSearchForNavigation).not.toHaveBeenCalled();
    } finally {
      jest
        .mocked(useSearchParams)
        .mockReturnValue(
          new URLSearchParams({ q: 'Title' }) as ReturnType<
            typeof useSearchParams
          >,
        );
    }
  });

  it('原始结果已到达而匹配模块未就绪时继续显示搜索动画', () => {
    setup({ results: [item], matching: true });
    render(<SearchPageClient />);

    expect(
      screen.getByRole('status', { name: '正在搜索' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('当前筛选无结果')).not.toBeInTheDocument();
    expect(screen.queryByText('未找到相关结果')).not.toBeInTheDocument();
  });

  it('搜索完成且没有原始结果时显示未找到相关结果', () => {
    setup();
    render(<SearchPageClient />);

    expect(screen.getByText('未找到相关结果')).toBeInTheDocument();
    expect(
      screen.queryByRole('status', { name: '正在搜索' }),
    ).not.toBeInTheDocument();
  });

  it('搜索完成且筛选滤空时显示当前筛选无结果', () => {
    setup({ results: [item] });
    render(<SearchPageClient />);

    expect(screen.getByText('当前筛选无结果')).toBeInTheDocument();
    expect(
      screen.queryByRole('status', { name: '正在搜索' }),
    ).not.toBeInTheDocument();
  });

  it('搜索仍在进行且筛选暂无可展示结果时显示搜索动画', () => {
    setup({ results: [item], loading: true });
    render(<SearchPageClient />);

    expect(
      screen.getByRole('status', { name: '正在搜索' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('当前筛选无结果')).not.toBeInTheDocument();
  });

  it('可展示结果到达后立即显示，不等待其余源或匹配模块', () => {
    setup({ results: [item], loading: true, matching: true });
    jest.mocked(useSearchViewMode).mockReturnValue(['all', jest.fn()]);
    render(<SearchPageClient />);

    expect(screen.getByText('Title')).toBeInTheDocument();
    expect(
      screen.queryByRole('status', { name: '正在搜索' }),
    ).not.toBeInTheDocument();
  });

  it('全部源失败后显示错误，重试期间恢复搜索动画', () => {
    setup({ failed: true });
    const { rerender } = render(<SearchPageClient />);
    expect(screen.getByText('搜索失败')).toBeInTheDocument();
    expect(screen.queryByText('未找到相关结果')).not.toBeInTheDocument();

    setup({ failed: true, retrying: true });
    rerender(<SearchPageClient />);
    expect(
      screen.getByRole('status', { name: '正在搜索' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('搜索失败')).not.toBeInTheDocument();
  });

  it('搜索中断且没有原始结果时只显示已有错误提示', () => {
    setup({ results: [], error: '搜索未完成' });
    render(<SearchPageClient />);

    expect(screen.getAllByText('搜索未完成')).toHaveLength(1);
    expect(screen.queryByText('未找到相关结果')).not.toBeInTheDocument();
  });

  it('搜索中断后已到达的结果被筛选滤空时显示当前筛选无结果', () => {
    setup({ results: [item], error: '搜索未完成' });
    render(<SearchPageClient />);

    expect(screen.getAllByText('搜索未完成')).toHaveLength(1);
    expect(screen.getByText('当前筛选无结果')).toBeInTheDocument();
  });
});

it('切回聚合视图时将已经合并消失的年份筛选重置为全部', () => {
  setup({ results: [item] });
  jest.mocked(useSearchViewMode).mockImplementation(function useTestMode() {
    return useState<'agg' | 'all'>('agg');
  });
  let years = ['all', 'unknown'];
  jest.mocked(useSearchAggregation).mockImplementation(() => ({
    isMatchingLoading: false,
    filterOptions: {
      categoriesAll: [
        {
          key: 'year',
          label: '年份',
          options: ['all', 'unknown'].map((value) => ({ label: value, value })),
        },
      ],
      categoriesAgg: [
        {
          key: 'year',
          label: '年份',
          options: years.map((value) => ({ label: value, value })),
        },
      ],
    },
    filteredAllResults: [item],
    filteredAggResults: [],
    itemContentKinds: new Map(),
    getGroupRef: jest.fn(),
  }));
  const { rerender } = render(<SearchPageClient />);
  act(() =>
    jest.mocked(SearchResultFilter).mock.calls.at(-1)![0].onChange({
      source: 'all',
      contentType: 'all',
      title: 'all',
      year: 'unknown',
      yearOrder: 'none',
    }),
  );
  expect(
    jest.mocked(useSearchAggregation).mock.calls.at(-1)![0].filterAgg.year,
  ).toBe('unknown');
  fireEvent.click(screen.getByRole('checkbox', { name: '聚合' }));
  years = ['all', '2026'];
  rerender(<SearchPageClient />);
  fireEvent.click(screen.getByRole('checkbox', { name: '聚合' }));
  expect(
    jest.mocked(useSearchAggregation).mock.calls.at(-1)![0].filterAgg.year,
  ).toBe('all');
});

describe('搜索类型本地筛选', () => {
  const originalFetch = global.fetch;
  const originalEventSource = global.EventSource;
  const originalMatchMedia = window.matchMedia;
  const film = { ...item, title: 'Title影视' };
  const short = { ...item, id: '2', title: 'Title短剧', type_name: '爽文短剧' };
  const manju = { ...item, id: '3', title: 'Title漫剧', type_name: 'AI漫剧' };

  beforeEach(() => {
    clearSearchSnapshotCache();
    setup();
    jest
      .mocked(useSearchAggregation)
      .mockImplementation(
        jest.requireActual<
          typeof import('@/features/search/hooks/useSearchAggregation')
        >('@/features/search/hooks/useSearchAggregation').useSearchAggregation,
      );
    jest
      .mocked(useSearchExecution)
      .mockImplementation(
        jest.requireActual<
          typeof import('@/features/search/hooks/useSearchExecution')
        >('@/features/search/hooks/useSearchExecution').useSearchExecution,
      );
    jest
      .mocked(SearchResultFilter)
      .mockImplementation(
        jest.requireActual<
          typeof import('@/features/search/components/SearchResultFilter')
        >('@/features/search/components/SearchResultFilter').default,
      );
    jest.mocked(useSearchViewMode).mockImplementation(function useTestMode() {
      return useState<'agg' | 'all'>('agg');
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    global.EventSource = originalEventSource;
    window.matchMedia = originalMatchMedia;
    clearSearchSnapshotCache();
    jest
      .mocked(useSearchParams)
      .mockReturnValue(
        new URLSearchParams({ q: 'Title' }) as ReturnType<
          typeof useSearchParams
        >,
      );
    jest.mocked(SearchResultFilter).mockReset();
  });

  it.each([true, false])(
    '切换类型与视图只筛选已加载结果，新关键词恢复全部（流式=%s）',
    async (fluid) => {
      jest.mocked(readFluidSearch).mockReturnValue(fluid);
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ results: [film, short, manju], totalSources: 1 }),
      });
      global.fetch = fetchMock;
      const stream = {
        close: jest.fn(),
        onmessage: null as ((event: MessageEvent) => void) | null,
      };
      const createStream = jest.fn(() => stream);
      global.EventSource = createStream as unknown as typeof EventSource;
      const send = (payload: unknown) =>
        act(() => {
          stream.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
        });
      const page = render(<SearchPageClient />);
      if (fluid) {
        send({ type: 'source_result', results: [film, short, manju] });
        send({ type: 'complete', completedSources: 1 });
      }
      await screen.findByText(film.title);
      expect(screen.getByText(short.title)).toBeInTheDocument();
      expect(screen.getByText(manju.title)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '类型' }));
      fireEvent.click(screen.getByRole('button', { name: '短剧' }));
      expect(screen.queryByText(film.title)).not.toBeInTheDocument();
      expect(screen.getByText(short.title)).toBeInTheDocument();
      expect(screen.queryByText(manju.title)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('checkbox', { name: '聚合' }));
      expect(screen.queryByText(film.title)).not.toBeInTheDocument();
      expect(screen.getByText(short.title)).toBeInTheDocument();
      expect(screen.queryByText(manju.title)).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '短剧' }));
      fireEvent.click(screen.getByRole('button', { name: '漫剧' }));
      expect(screen.queryByText(film.title)).not.toBeInTheDocument();
      expect(screen.queryByText(short.title)).not.toBeInTheDocument();
      expect(screen.getByText(manju.title)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '漫剧' }));
      fireEvent.click(screen.getByRole('button', { name: '影视' }));
      expect(screen.getByText(film.title)).toBeInTheDocument();
      expect(screen.queryByText(short.title)).not.toBeInTheDocument();
      expect(screen.queryByText(manju.title)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('checkbox', { name: '聚合' }));
      expect(screen.getByText(film.title)).toBeInTheDocument();
      expect(screen.queryByText(short.title)).not.toBeInTheDocument();
      expect(screen.queryByText(manju.title)).not.toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(fluid ? 0 : 1);
      expect(createStream).toHaveBeenCalledTimes(fluid ? 1 : 0);
      expect(getSearchSnapshot('Title')?.results).toEqual([film, short, manju]);

      jest
        .mocked(useSearchParams)
        .mockReturnValue(
          new URLSearchParams({ q: 'Next' }) as ReturnType<
            typeof useSearchParams
          >,
        );
      page.rerender(<SearchPageClient />);
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: '类型' }),
        ).toBeInTheDocument(),
      );
      const lastFilters = jest
        .mocked(useSearchAggregation)
        .mock.calls.at(-1)![0];
      expect(lastFilters.filterAll.contentType).toBe('all');
      expect(lastFilters.filterAgg.contentType).toBe('all');
      expect(fetchMock).toHaveBeenCalledTimes(fluid ? 0 : 2);
      expect(createStream).toHaveBeenCalledTimes(fluid ? 2 : 0);
      page.unmount();
    },
  );

  it('流式搜索类型滤空时保持搜索态，完成后显示筛选空状态', async () => {
    jest.mocked(readFluidSearch).mockReturnValue(true);
    const stream = {
      close: jest.fn(),
      onmessage: null as ((event: MessageEvent) => void) | null,
    };
    global.EventSource = jest.fn(() => stream) as unknown as typeof EventSource;
    render(<SearchPageClient />);
    act(() =>
      stream.onmessage?.({
        data: JSON.stringify({ type: 'source_result', results: [film] }),
      } as MessageEvent),
    );
    await screen.findByText(film.title);
    fireEvent.click(screen.getByRole('button', { name: '类型' }));
    fireEvent.click(screen.getByRole('button', { name: '短剧' }));
    expect(
      screen.getByRole('status', { name: '正在搜索' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('当前筛选无结果')).not.toBeInTheDocument();
    expect(screen.queryByText('未找到相关结果')).not.toBeInTheDocument();
    act(() =>
      stream.onmessage?.({
        data: JSON.stringify({ type: 'complete', completedSources: 1 }),
      } as MessageEvent),
    );
    expect(screen.getByText('当前筛选无结果')).toBeInTheDocument();
  });

  it('手机面板沿用同一类型选项并提交本地筛选值', () => {
    const MobileSearchFilterControls = jest.requireActual<
      typeof import('@/features/search/components/MobileSearchFilterControls')
    >('@/features/search/components/MobileSearchFilterControls').default;
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    });
    const onChange = jest.fn();
    render(
      <MobileSearchFilterControls
        resultCount={2}
        categories={[
          {
            key: 'contentType',
            label: '类型',
            options: [
              { label: '全部', value: 'all' },
              { label: '影视', value: 'film' },
              { label: '短剧', value: 'short-drama' },
              { label: '漫剧', value: 'manju' },
            ],
          },
        ]}
        values={{ contentType: 'all', source: 'all' }}
        onChange={onChange}
        aggregate
        onAggregateChange={jest.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '筛选' }));
    const panel = within(screen.getByRole('dialog'));
    expect(panel.getByRole('button', { name: '全部' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(panel.getByRole('button', { name: '短剧' }));
    expect(onChange).toHaveBeenLastCalledWith({
      contentType: 'short-drama',
      source: 'all',
    });
    fireEvent.click(panel.getByRole('button', { name: '漫剧' }));
    expect(onChange).toHaveBeenLastCalledWith({
      contentType: 'manju',
      source: 'all',
    });
  });
});

describe('搜索结果卡片入场动画', () => {
  const firstItem: SearchResult = { ...item, id: '1', title: '结果一' };
  const secondItem: SearchResult = { ...item, id: '2', title: '结果二' };

  const makeAggItem = (entry: SearchResult): AggregatedResultItem => ({
    mapKey: `${entry.title}-${entry.year}`,
    group: [entry],
    title: entry.title,
    poster: entry.poster,
    year: entry.year,
    type: 'movie',
    stats: {
      episodes: entry.episodes.length,
      source_names: [entry.source_name],
    },
  });

  const defaultGridImpl = jest
    .mocked(VirtualizedSearchGrid)
    .getMockImplementation();

  afterEach(() => {
    clearSearchSnapshotCache();
    jest
      .mocked(useSearchParams)
      .mockReturnValue(
        new URLSearchParams({ q: 'Title' }) as ReturnType<
          typeof useSearchParams
        >,
      );
    if (defaultGridImpl) {
      jest.mocked(VirtualizedSearchGrid).mockImplementation(defaultGridImpl);
    }
  });

  it('挂载后分批流入的结果仅首次开启入场动画，虚拟滚动卸载再挂载不再重播', () => {
    let shiftWindow: ((range: [number, number]) => void) | null = null;
    jest.mocked(VirtualizedSearchGrid).mockImplementation((({
      items,
      getKey,
      renderItem,
    }: {
      items: unknown[];
      getKey: (entry: unknown) => string;
      renderItem: (entry: unknown) => ReactNode;
    }) => {
      const [[start, end], setRange] = useState<[number, number]>([0, 10]);
      shiftWindow = setRange;
      return (
        <div>
          {items.slice(start, end).map((entry) => (
            <div key={getKey(entry)}>{renderItem(entry)}</div>
          ))}
        </div>
      );
    }) as typeof VirtualizedSearchGrid);

    setup({ results: [], loading: true });
    jest.mocked(useSearchViewMode).mockReturnValue(['all', jest.fn()]);
    const { rerender } = render(<SearchPageClient />);

    // 第一批结果到达：首次出现应开启动画
    setup({ results: [firstItem], loading: true });
    jest.mocked(useSearchViewMode).mockReturnValue(['all', jest.fn()]);
    rerender(<SearchPageClient />);
    expect(screen.getByText('结果一')).toHaveAttribute(
      'data-animate-entrance',
      'true',
    );

    // 第二批结果到达：已有卡片不再重新请求动画，新到达的卡片开启动画
    setup({ results: [firstItem, secondItem], loading: false });
    jest.mocked(useSearchViewMode).mockReturnValue(['all', jest.fn()]);
    rerender(<SearchPageClient />);
    expect(screen.getByText('结果一')).toHaveAttribute(
      'data-animate-entrance',
      'false',
    );
    expect(screen.getByText('结果二')).toHaveAttribute(
      'data-animate-entrance',
      'true',
    );

    // 模拟虚拟滚动滚出再滚回（父组件不重渲染）：重新挂载的卡片关闭动画
    act(() => shiftWindow?.([1, 2]));
    expect(screen.queryByText('结果一')).not.toBeInTheDocument();
    act(() => shiftWindow?.([0, 2]));
    expect(screen.getByText('结果一')).toHaveAttribute(
      'data-animate-entrance',
      'false',
    );
    expect(screen.getByText('结果二')).toHaveAttribute(
      'data-animate-entrance',
      'false',
    );
  });

  it('挂载时已存在的结果（缓存恢复/返回）不播放入场动画，聚合视图异步就绪后也不播放', () => {
    // 非聚合视图挂载时已有结果
    setup({ results: [firstItem], loading: false });
    jest.mocked(useSearchViewMode).mockReturnValue(['all', jest.fn()]);
    const allView = render(<SearchPageClient />);
    expect(screen.getByText('结果一')).toHaveAttribute(
      'data-animate-entrance',
      'false',
    );
    allView.unmount();

    // 聚合视图挂载时已有缓存结果但匹配模块尚未就绪，就绪后首帧仍不播放动画
    const cachedResults = [firstItem];
    setup({ results: cachedResults, loading: false, matching: true });
    const aggView = render(<SearchPageClient />);
    expect(screen.queryByText('结果一')).not.toBeInTheDocument();

    setup({ results: cachedResults, loading: false, matching: false });
    jest.mocked(useSearchAggregation).mockReturnValue({
      isMatchingLoading: false,
      filterOptions: { categoriesAll: [], categoriesAgg: [] },
      filteredAllResults: cachedResults,
      filteredAggResults: [makeAggItem(firstItem)],
      itemContentKinds: new Map(),
      getGroupRef: jest.fn(),
    });
    aggView.rerender(<SearchPageClient />);
    expect(screen.getByText('结果一')).toHaveAttribute(
      'data-animate-entrance',
      'false',
    );
  });

  it('聚合视图新搜索在匹配模块就绪后首次出现仍播放入场动画', () => {
    setup({ results: [], loading: true, matching: false });
    const { rerender } = render(<SearchPageClient />);

    // 结果先于匹配模块到达，仍处于搜索动画态
    const incoming = [firstItem];
    setup({ results: incoming, loading: true, matching: true });
    rerender(<SearchPageClient />);
    expect(screen.queryByText('结果一')).not.toBeInTheDocument();

    // 匹配模块就绪后卡片首次展示，应开启动画
    setup({ results: incoming, loading: false, matching: false });
    jest.mocked(useSearchAggregation).mockReturnValue({
      isMatchingLoading: false,
      filterOptions: { categoriesAll: [], categoriesAgg: [] },
      filteredAllResults: incoming,
      filteredAggResults: [makeAggItem(firstItem)],
      itemContentKinds: new Map(),
      getGroupRef: jest.fn(),
    });
    rerender(<SearchPageClient />);
    expect(screen.getByText('结果一')).toHaveAttribute(
      'data-animate-entrance',
      'true',
    );
  });

  it('切换新关键词后按新搜索重新计算，切回已缓存关键词不重播', () => {
    const initialResults = [firstItem];
    setup({ results: initialResults, loading: false });
    jest.mocked(useSearchViewMode).mockReturnValue(['all', jest.fn()]);
    const { rerender } = render(<SearchPageClient />);
    expect(screen.getByText('结果一')).toHaveAttribute(
      'data-animate-entrance',
      'false',
    );

    // 切换到新关键词：过渡帧仍带着旧结果数组，不把旧结果记入新关键词
    jest
      .mocked(useSearchParams)
      .mockReturnValue(
        new URLSearchParams({ q: 'Next' }) as ReturnType<
          typeof useSearchParams
        >,
      );
    rerender(<SearchPageClient />);
    expect(screen.getByText('结果一')).toHaveAttribute(
      'data-animate-entrance',
      'false',
    );

    // 新关键词清空旧结果后，同 id 作品作为新搜索结果到达时应重新播放一次动画
    setup({ results: [], loading: true });
    jest.mocked(useSearchViewMode).mockReturnValue(['all', jest.fn()]);
    rerender(<SearchPageClient />);

    setup({ results: [firstItem], loading: false });
    jest.mocked(useSearchViewMode).mockReturnValue(['all', jest.fn()]);
    rerender(<SearchPageClient />);
    expect(screen.getByText('结果一')).toHaveAttribute(
      'data-animate-entrance',
      'true',
    );

    // 切回已有缓存快照的关键词时，不重播入场动画
    setSearchSnapshot('Cached', {
      results: [secondItem],
      totalSources: 1,
      completedSources: 1,
      failedSources: [],
      useFluidSearch: true,
    });
    jest
      .mocked(useSearchParams)
      .mockReturnValue(
        new URLSearchParams({ q: 'Cached' }) as ReturnType<
          typeof useSearchParams
        >,
      );
    setup({ results: [secondItem], loading: false });
    jest.mocked(useSearchViewMode).mockReturnValue(['all', jest.fn()]);
    rerender(<SearchPageClient />);
    expect(screen.getByText('结果二')).toHaveAttribute(
      'data-animate-entrance',
      'false',
    );
  });
});
