import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';

import { GetBangumiCalendarDataWithMeta } from '@/features/bangumi/lib/bangumi.client';
import { useDoubanFeed } from '@/features/douban/hooks/useDoubanFeed';
import type { CustomCategory } from '@/features/douban/lib/custom-categories';
import { getDefaultFeedQuery } from '@/features/douban/lib/feed-query';
import {
  readFeedEntry,
  readLastFeedQuery,
} from '@/features/douban/lib/feed-store';
import { getDoubanCategories } from '@/lib/douban.client';

let mockCustomCategories: CustomCategory[] = [];

jest.mock('@/components/RuntimeConfigProvider', () => ({
  useRuntimeConfig: () => ({ CUSTOM_CATEGORIES: mockCustomCategories }),
}));

jest.mock('@/features/bangumi/lib/bangumi.client', () => ({
  GetBangumiCalendarDataWithMeta: jest.fn(),
}));

jest.mock('@/lib/douban.client', () => ({
  getDoubanCategories: jest.fn(),
  getDoubanList: jest.fn(),
  getDoubanRecommends: jest.fn(),
}));

function DoubanFeedProbe() {
  const { doubanData, hasMore, loading, loadFailed, retryLoad } =
    useDoubanFeed('movie');

  return (
    <div>
      <span data-testid='count'>{doubanData.length}</span>
      <span data-testid='load-failed'>{String(loadFailed)}</span>
      <button onClick={retryLoad}>重试</button>
      <span data-testid='has-more'>{String(hasMore)}</span>
      <span data-testid='loading'>{String(loading)}</span>
    </div>
  );
}

function AnimeFeedProbe({ targetWeekday }: { targetWeekday: string }) {
  const {
    doubanData,
    loading,
    selectedWeekday,
    handleWeekdayChange,
    retryLoad,
  } = useDoubanFeed('anime');

  return (
    <div>
      <button onClick={retryLoad}>重试日历</button>
      <span data-testid='anime-loading'>{String(loading)}</span>
      <span data-testid='selected-weekday'>{selectedWeekday}</span>
      <span data-testid='anime-title'>{doubanData[0]?.title || ''}</span>
      <button onClick={() => handleWeekdayChange(targetWeekday)}>
        切换日期
      </button>
    </div>
  );
}

function TvFeedProbe() {
  const { doubanData, loading, hasMore, loadNextPage } = useDoubanFeed('tv');

  return (
    <div>
      <span data-testid='tv-ids'>
        {doubanData.map((item) => item.id).join(',')}
      </span>
      <span data-testid='tv-loading'>{String(loading)}</span>
      <span data-testid='tv-has-more'>{String(hasMore)}</span>
      <button onClick={loadNextPage}>下一页</button>
    </div>
  );
}

describe('useDoubanFeed', () => {
  const consoleError = jest.spyOn(console, 'error').mockImplementation();

  afterEach(() => {
    jest.clearAllMocks();
  });

  afterAll(() => {
    consoleError.mockRestore();
  });

  it('stops infinite loading when the initial Douban request fails', async () => {
    (getDoubanCategories as jest.Mock).mockRejectedValue(
      new Error('获取豆瓣分类数据失败'),
    );

    render(<DoubanFeedProbe />);

    await waitFor(() => {
      expect(getDoubanCategories).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('loading')).toHaveTextContent('false');
      expect(screen.getByTestId('has-more')).toHaveTextContent('false');
      expect(screen.getByTestId('load-failed')).toHaveTextContent('true');
    });
  });

  it('retries a failed initial load', async () => {
    (getDoubanCategories as jest.Mock)
      .mockRejectedValueOnce(new Error('获取豆瓣分类数据失败'))
      .mockResolvedValueOnce({
        code: 200,
        message: 'ok',
        list: [{ id: '1', title: 'A', poster: '', rate: '', year: '' }],
      });

    render(<DoubanFeedProbe />);
    await waitFor(() => {
      expect(screen.getByTestId('load-failed')).toHaveTextContent('true');
    });

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() => {
      expect(screen.getByTestId('count')).toHaveTextContent('1');
      expect(screen.getByTestId('load-failed')).toHaveTextContent('false');
    });
    expect(getDoubanCategories).toHaveBeenCalledTimes(2);
  });

  it('drops items already loaded when the next page overlaps', async () => {
    const item = (id: string) => ({
      id,
      title: id,
      poster: '',
      rate: '',
      year: '',
    });
    (getDoubanCategories as jest.Mock)
      .mockResolvedValueOnce({
        code: 200,
        message: 'ok',
        list: [item('1'), item('2')],
      })
      .mockResolvedValueOnce({
        code: 200,
        message: 'ok',
        list: [item('2'), item('3')],
      });

    render(<TvFeedProbe />);
    await waitFor(() => {
      expect(screen.getByTestId('tv-ids')).toHaveTextContent('1,2');
    });

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    await waitFor(() => {
      expect(screen.getByTestId('tv-ids')).toHaveTextContent(/^1,2,3$/);
    });
    expect(screen.getByTestId('tv-has-more')).toHaveTextContent('true');
  });

  it('switches Bangumi weekdays from the loaded calendar without showing loading again', async () => {
    const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const currentWeekday = weekdays[new Date().getDay()];
    const targetWeekday = currentWeekday === 'Mon' ? 'Tue' : 'Mon';
    const calendarData = weekdays.map((weekday, index) => ({
      weekday: { en: weekday },
      items: [
        {
          id: index + 1,
          name: `${weekday} title`,
          name_cn: `${weekday} 标题`,
          rating: { score: 8 },
          air_date: '2026-01-01',
          images: {
            large: `https://example.com/${weekday}.jpg`,
            common: '',
            medium: '',
            small: '',
            grid: '',
          },
        },
      ],
    }));

    (GetBangumiCalendarDataWithMeta as jest.Mock).mockResolvedValue({
      data: calendarData,
      usedStaleFallback: false,
    });

    render(<AnimeFeedProbe targetWeekday={targetWeekday} />);

    await waitFor(() => {
      expect(screen.getByTestId('anime-title')).toHaveTextContent(
        `${currentWeekday} 标题`,
      );
      expect(screen.getByTestId('anime-loading')).toHaveTextContent('false');
    });

    fireEvent.click(screen.getByRole('button', { name: '切换日期' }));

    expect(screen.getByTestId('selected-weekday')).toHaveTextContent(
      targetWeekday,
    );
    expect(screen.getByTestId('anime-title')).toHaveTextContent(
      `${targetWeekday} 标题`,
    );
    expect(screen.getByTestId('anime-loading')).toHaveTextContent('false');
    expect(GetBangumiCalendarDataWithMeta).toHaveBeenCalledTimes(1);
  });
});

function sourceResponse(
  items: string[],
  classes = [{ id: 47, name: '都市' }],
  pageCount = 1,
) {
  return {
    ok: true,
    json: async () => ({
      classes,
      items: items.map((id) => ({
        id,
        title: id,
        poster: '',
        year: '',
        episodes: 1,
      })),
      page: 1,
      pageCount,
    }),
  } as Response;
}

function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sourceCategories(source: string): CustomCategory[] {
  return [
    { name: source, type: 'source', query: `${source}:46`, channel: false },
  ];
}

describe('useDoubanFeed 源站父分类回退', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    mockCustomCategories = [];
  });

  it('父分类为空时连续加载首个子分类，按实际查询缓存、续页并恢复', async () => {
    mockCustomCategories = sourceCategories('fallback');
    const parentQuery = getDefaultFeedQuery('custom', mockCustomCategories);
    const child = deferredResponse();
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(sourceResponse([]))
      .mockReturnValueOnce(child.promise)
      .mockResolvedValueOnce(sourceResponse(['第二页']));
    global.fetch = fetchMock;
    const states: { loading: boolean; ids: string[]; secondary: string }[] = [];
    const { result, unmount } = renderHook(() => {
      const feed = useDoubanFeed('custom');
      states.push({
        loading: feed.loading,
        ids: feed.doubanData.map((item) => item.id),
        secondary: feed.secondarySelection,
      });
      return feed;
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/source-category?q=fallback%3A46&page=1',
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/source-category?q=fallback%3A46&page=1&t=47',
    );
    expect(result.current.loading).toBe(true);
    expect(states.every((state) => state.loading)).toBe(true);

    await act(async () =>
      child.resolve(sourceResponse(['第一页'], undefined, 2)),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.secondarySelection).toBe('47');
    const firstLoaded = states.findIndex((state) => !state.loading);
    expect(firstLoaded).toBeGreaterThanOrEqual(0);
    for (const state of states.slice(firstLoaded)) {
      expect(state).toEqual({
        loading: false,
        ids: ['第一页'],
        secondary: '47',
      });
    }
    const childQuery = { ...parentQuery, secondary: '47' };
    expect(readFeedEntry(parentQuery)).toBeNull();
    expect(readFeedEntry(childQuery)?.items[0].id).toBe('第一页');
    expect(readLastFeedQuery('custom')).toEqual(childQuery);

    act(() => result.current.loadNextPage());
    await waitFor(() => expect(result.current.doubanData).toHaveLength(2));
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/source-category?q=fallback%3A46&page=2&t=47',
    );
    unmount();
    const restored = renderHook(() => useDoubanFeed('custom'));
    expect(restored.result.current.loading).toBe(false);
    expect(restored.result.current.secondarySelection).toBe('47');
    expect(restored.result.current.doubanData.map((item) => item.id)).toEqual([
      '第一页',
      '第二页',
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('切源后晚到的回退结果不会覆盖当前源或最近查询', async () => {
    mockCustomCategories = [
      ...sourceCategories('slow'),
      ...sourceCategories('fast'),
    ];
    const slowChild = deferredResponse();
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(sourceResponse([]))
      .mockReturnValueOnce(slowChild.promise)
      .mockResolvedValueOnce(sourceResponse(['新源']));
    global.fetch = fetchMock;
    const { result } = renderHook(() => useDoubanFeed('custom'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    act(() => result.current.handlePrimaryChange('source:fast:46'));
    await waitFor(() => expect(result.current.doubanData[0]?.id).toBe('新源'));
    await act(async () => slowChild.resolve(sourceResponse(['旧源'])));
    expect(result.current.primarySelection).toBe('source:fast:46');
    expect(result.current.secondarySelection).toBe('');
    expect(result.current.doubanData[0]?.id).toBe('新源');
    expect(readLastFeedQuery('custom')?.primary).toBe('source:fast:46');

    fetchMock.mockResolvedValueOnce(sourceResponse(['重新切回']));
    act(() => result.current.handlePrimaryChange('source:slow:46'));
    expect(result.current.secondarySelection).toBe('47');
    await waitFor(() =>
      expect(result.current.doubanData[0]?.id).toBe('重新切回'),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/source-category?q=slow%3A46&page=1&t=47',
    );
  });

  it('子分类加载失败可重试，已知空父分类直接跳过', async () => {
    mockCustomCategories = sourceCategories('retry-source');
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(sourceResponse([]))
      .mockRejectedValueOnce(new Error('子分类暂时不可用'))
      .mockResolvedValueOnce(sourceResponse(['重试成功']));
    const error = jest.spyOn(console, 'error').mockImplementation();
    try {
      const { result } = renderHook(() => useDoubanFeed('custom'));
      await waitFor(() => expect(result.current.loadFailed).toBe(true));
      act(() => result.current.retryLoad());
      await waitFor(() =>
        expect(result.current.doubanData[0]?.id).toBe('重试成功'),
      );
      expect(result.current.secondarySelection).toBe('47');
      expect(global.fetch).toHaveBeenCalledTimes(3);
      expect(global.fetch).toHaveBeenLastCalledWith(
        '/api/source-category?q=retry-source%3A46&page=1&t=47',
      );
    } finally {
      error.mockRestore();
    }
  });

  it.each([
    ['parent-with-items', ['父分类影片'], [{ id: 47, name: '都市' }]],
    ['parent-without-classes', ['父分类影片'], []],
    ['empty-without-classes', [], []],
  ])('%s 保持父分类，不额外加载', async (source, items, classes) => {
    mockCustomCategories = sourceCategories(source);
    global.fetch = jest.fn().mockResolvedValue(sourceResponse(items, classes));
    const { result } = renderHook(() => useDoubanFeed('custom'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.secondarySelection).toBe('');
    expect(result.current.doubanData.map((item) => item.id)).toEqual(items);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['游客净化频道链接', 'source:短剧'],
    ['已登录用户分享的源站链接', 'source:alpha:5'],
  ])('游客访问%s时不发起请求并锁定源站分类', async (_label, categoryId) => {
    mockCustomCategories = [
      { name: '短剧', type: 'source', query: '短剧', channel: true },
    ];
    const fetchMock = jest.fn();
    global.fetch = fetchMock;

    const { result } = renderHook(() =>
      useDoubanFeed('custom', categoryId, false),
    );

    expect(result.current.sourceCategoryLocked).toBe(true);
    await act(async () => undefined);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
