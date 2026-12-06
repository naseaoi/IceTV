/** @jest-environment node */

import { setImmediate } from 'node:timers';

jest.mock('@/features/bangumi/lib/bangumi', () => ({
  getBangumiCalendarData: jest.fn(async () => []),
}));
jest.mock('@/lib/config', () => ({
  getPublicConfig: jest.fn(async () => ({ DoubanImageProxyType: 'direct' })),
}));
jest.mock('@/lib/douban-image-url.server', () => ({
  readServerDoubanImageProxyType: jest.fn(async () => 'direct'),
}));
jest.mock('@/lib/douban', () => ({ fetchDoubanData: jest.fn() }));
jest.mock('@/features/home/lib/tmdb-backdrop.server', () => ({
  getTmdbBackdrop: jest.fn(async () => null),
}));
jest.mock('@/lib/db', () => ({ db: {} }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function flushBackground() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

function hotItem(id: string) {
  return {
    id,
    title: `Title ${id}`,
    card_subtitle: '2026 / Region / Drama / Director / Actor',
    pic: { normal: `https://img.example/${id}.jpg` },
    rating: { value: 8 },
  };
}

const HOME_UPSTREAM_WAIT_MS = 800;

describe('home server hero intros', () => {
  let getHomeInitialData: typeof import('./home.server').getHomeInitialData;
  let fetchDoubanData: jest.Mock;
  let loadIntro: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    ({ getHomeInitialData } = require('./home.server'));
    ({ fetchDoubanData } = require('@/lib/douban'));
    loadIntro = jest.fn(async () => ({ intro: 'Cached intro' }));
    fetchDoubanData.mockImplementation((url: string) => {
      if (url.includes('/recent_hot/movie')) {
        return Promise.resolve({ items: ['1', '2', '3'].map(hotItem) });
      }
      if (url.includes('/recent_hot/tv')) {
        return Promise.resolve({ items: ['4', '5', '6'].map(hotItem) });
      }
      return loadIntro(url);
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  async function loadWithoutWaiting() {
    return Promise.race([
      getHomeInitialData(),
      flushBackground().then(() => {
        throw new Error('Home initial data waited for an intro fetch');
      }),
    ]);
  }

  async function loadPastWaitBudget() {
    const page = getHomeInitialData();
    await flushBackground();
    jest.advanceTimersByTime(HOME_UPSTREAM_WAIT_MS);
    return page;
  }

  it('includes intros that load within the wait budget', async () => {
    const page = await loadWithoutWaiting();

    expect(page.heroItems.map((item) => item.intro)).toEqual(
      Array(5).fill('Cached intro'),
    );
    expect(loadIntro).toHaveBeenCalledWith(
      'https://m.douban.com/rexxar/api/v2/movie/1',
    );
    expect(loadIntro).toHaveBeenCalledWith(
      'https://m.douban.com/rexxar/api/v2/tv/4',
    );
  });

  it('stops waiting for slow intros and coalesces concurrent loads', async () => {
    const pending = deferred<{ intro: string }>();
    loadIntro.mockReturnValue(pending.promise);

    const pages = await Promise.all([
      loadPastWaitBudget(),
      loadPastWaitBudget(),
    ]);

    for (const page of pages) {
      expect(page.hotMovies).toHaveLength(3);
      expect(page.hotTvShows).toHaveLength(3);
      expect(page.hotVarietyShows).toHaveLength(3);
      expect(page.heroItems).toHaveLength(5);
      expect(page.heroItems.every((item) => item.intro === undefined)).toBe(
        true,
      );
    }
    expect(loadIntro).toHaveBeenCalledTimes(5);

    pending.resolve({ intro: `  Intro\n text ${'x'.repeat(400)}  ` });
    await flushBackground();

    const warmed = await loadWithoutWaiting();
    expect(warmed.heroItems.map((item) => item.intro)).toEqual(
      Array(5).fill(`Intro text ${'x'.repeat(400)}`.slice(0, 300)),
    );
    expect(loadIntro).toHaveBeenCalledTimes(5);
  });

  it('serves stale intros while refreshing them in the background', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await loadWithoutWaiting();
    clock.mockReturnValue(1_000_000 + 24 * 60 * 60 * 1000 + 1);
    const pending = deferred<{ intro: string }>();
    loadIntro.mockReturnValue(pending.promise);

    const stale = await loadWithoutWaiting();
    expect(stale.heroItems.map((item) => item.intro)).toEqual(
      Array(5).fill('Cached intro'),
    );
    expect(loadIntro).toHaveBeenCalledTimes(10);

    pending.resolve({ intro: 'Refreshed intro' });
    await flushBackground();
    const refreshed = await loadWithoutWaiting();
    expect(refreshed.heroItems.map((item) => item.intro)).toEqual(
      Array(5).fill('Refreshed intro'),
    );
    expect(loadIntro).toHaveBeenCalledTimes(10);
  });

  it('omits failed intros and retries on a later request', async () => {
    loadIntro.mockRejectedValue(new Error('Upstream unavailable'));
    const failed = await loadWithoutWaiting();
    expect(failed.heroItems.every((item) => item.intro === undefined)).toBe(
      true,
    );

    loadIntro.mockResolvedValue({ intro: 'Recovered intro' });
    const recovered = await loadWithoutWaiting();
    expect(recovered.heroItems.map((item) => item.intro)).toEqual(
      Array(5).fill('Recovered intro'),
    );
    expect(loadIntro).toHaveBeenCalledTimes(10);
  });

  it('caches empty intros without repeatedly fetching details', async () => {
    loadIntro.mockResolvedValue({});
    await loadWithoutWaiting();

    const page = await loadWithoutWaiting();
    expect(page.heroItems.every((item) => item.intro === undefined)).toBe(true);
    expect(loadIntro).toHaveBeenCalledTimes(5);
  });

  it('does not fetch details for invalid subject ids', async () => {
    fetchDoubanData.mockResolvedValue({ items: [hotItem('../invalid')] });

    const page = await loadWithoutWaiting();
    expect(page.heroItems.length).toBeGreaterThan(0);
    expect(page.heroItems.every((item) => item.intro === undefined)).toBe(true);
    expect(loadIntro).not.toHaveBeenCalled();
    expect(fetchDoubanData).toHaveBeenCalledTimes(3);
  });
});

describe('home server bangumi calendar', () => {
  let getHomeInitialData: typeof import('./home.server').getHomeInitialData;
  let getBangumiCalendarData: jest.Mock;

  const calendar = [
    {
      weekday: { en: 'Sun' },
      items: [
        {
          id: 1,
          name: 'Anime',
          name_cn: '动画',
          rating: { score: 8 },
          air_date: '2026-01-01',
          images: { large: '', common: '', medium: '', small: '', grid: '' },
        },
      ],
    },
  ];

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    ({ getHomeInitialData } = require('./home.server'));
    ({ getBangumiCalendarData } = require('@/features/bangumi/lib/bangumi'));
    const { fetchDoubanData } = require('@/lib/douban');
    fetchDoubanData.mockResolvedValue({ items: [] });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('renders the calendar when it loads within the wait budget', async () => {
    getBangumiCalendarData.mockResolvedValue(calendar);

    const page = await getHomeInitialData();

    expect(page.bangumiCalendarData).toEqual(calendar);
  });

  it('leaves the calendar to the client when loading is slow', async () => {
    const pending = deferred<typeof calendar>();
    getBangumiCalendarData.mockReturnValue(pending.promise);

    const page = getHomeInitialData();
    await flushBackground();
    jest.advanceTimersByTime(HOME_UPSTREAM_WAIT_MS);

    expect((await page).bangumiCalendarData).toEqual([]);
  });

  it('leaves calendars without any items to the client', async () => {
    getBangumiCalendarData.mockResolvedValue([
      { weekday: { en: 'Sun' }, items: [] },
    ]);

    const page = await getHomeInitialData();

    expect(page.bangumiCalendarData).toEqual([]);
  });
});

describe('home server recommendations', () => {
  it('filters entries without subject identity and deduplicates ids before rendering or seeding the feed', async () => {
    jest.resetModules();
    const { getHomeInitialData } = require('./home.server');
    const { fetchDoubanData } = require('@/lib/douban');
    fetchDoubanData.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/recent_hot/')
          ? { items: [hotItem('1'), {}, null, hotItem('1'), hotItem('2')] }
          : { intro: 'Intro' },
      ),
    );

    const page = await getHomeInitialData();

    const expected = ['1', '2'].map((id) => ({
      id,
      title: `Title ${id}`,
      poster: `https://img.example/${id}.jpg`,
      rate: '8.0',
      year: '2026',
    }));
    expect(page.hotMovies).toEqual(expected);
    expect(page.hotTvShows).toEqual(expected);
    expect(page.hotVarietyShows).toEqual(expected);
    expect(page.heroItems.every((item: { id: string }) => item.id)).toBe(true);
  });

  it('requests one full feed page so the category feed continues without gaps', async () => {
    jest.resetModules();
    const { getHomeInitialData } = require('./home.server');
    const { fetchDoubanData } = require('@/lib/douban');
    const { DOUBAN_PAGE_SIZE } = require('@/features/douban/lib/grid-layout');
    fetchDoubanData.mockResolvedValue({ items: [] });

    await getHomeInitialData();

    const feedUrls = fetchDoubanData.mock.calls
      .map(([url]: [string]) => new URL(url))
      .filter((url: URL) => url.pathname.includes('/recent_hot/'));
    expect(feedUrls.length).toBeGreaterThan(0);
    for (const url of feedUrls) {
      expect(url.searchParams.get('start')).toBe('0');
      expect(url.searchParams.get('limit')).toBe(String(DOUBAN_PAGE_SIZE));
    }
  });
});

describe('home server recommendation wait budget', () => {
  let getHomeInitialData: typeof import('./home.server').getHomeInitialData;
  let fetchDoubanData: jest.Mock;
  let loadIntro: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    ({ getHomeInitialData } = require('./home.server'));
    ({ fetchDoubanData } = require('@/lib/douban'));
    loadIntro = jest.fn(async () => ({ intro: 'Intro' }));
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function mockFeeds(feeds: Record<string, Promise<unknown>>) {
    fetchDoubanData.mockImplementation((url: string) => {
      const feed = Object.keys(feeds).find((path) => url.includes(path));
      return feed ? feeds[feed] : loadIntro(url);
    });
  }

  const readyFeed = (prefix: string) =>
    Promise.resolve({
      items: ['1', '2', '3'].map((id) => hotItem(`${prefix}${id}`)),
    });

  it('leaves slow recommendations and the hero to the client and keeps loading in the background', async () => {
    const slowMovies = deferred<unknown>();
    mockFeeds({
      'recent_hot/movie': slowMovies.promise,
      'type=tv': readyFeed('2'),
      'type=show': readyFeed('3'),
    });

    const page = getHomeInitialData();
    await flushBackground();
    jest.advanceTimersByTime(HOME_UPSTREAM_WAIT_MS);
    const cold = await page;

    expect(cold.hotMovies).toEqual([]);
    expect(cold.hotTvShows).toHaveLength(3);
    expect(cold.hotVarietyShows).toHaveLength(3);
    expect(cold.heroItems).toEqual([]);
    expect(loadIntro).not.toHaveBeenCalled();

    slowMovies.resolve({ items: ['1', '2', '3'].map(hotItem) });
    await flushBackground();

    const warmed = await getHomeInitialData();
    expect(warmed.hotMovies.map((item) => item.id)).toEqual(['1', '2', '3']);
    expect(warmed.heroItems.map((item) => item.type)).toContain('movie');
    expect(
      fetchDoubanData.mock.calls.filter(([url]: [string]) =>
        url.includes('recent_hot/movie'),
      ),
    ).toHaveLength(1);
  });

  it('keeps the server hero when only variety shows are slow', async () => {
    mockFeeds({
      'recent_hot/movie': readyFeed('1'),
      'type=tv': readyFeed('2'),
      'type=show': deferred<unknown>().promise,
    });

    const page = getHomeInitialData();
    await flushBackground();
    jest.advanceTimersByTime(HOME_UPSTREAM_WAIT_MS);
    const result = await page;

    expect(result.hotVarietyShows).toEqual([]);
    expect(result.heroItems).toHaveLength(5);
    expect(result.heroItems.every((item) => item.intro === 'Intro')).toBe(true);
  });

  it('shares one wait budget between recommendations and hero intros', async () => {
    const lateMovies = deferred<unknown>();
    mockFeeds({
      'recent_hot/movie': lateMovies.promise,
      'type=tv': readyFeed('2'),
      'type=show': readyFeed('3'),
    });
    loadIntro.mockReturnValue(deferred<unknown>().promise);

    const page = getHomeInitialData();
    await flushBackground();
    jest.advanceTimersByTime(HOME_UPSTREAM_WAIT_MS - 100);
    lateMovies.resolve({ items: ['1', '2', '3'].map(hotItem) });
    await flushBackground();
    jest.advanceTimersByTime(100);
    const result = await page;

    expect(result.heroItems).toHaveLength(5);
    expect(result.heroItems.every((item) => item.intro === undefined)).toBe(
      true,
    );
  });
});

describe('home server TMDB hero', () => {
  let getHomeInitialData: typeof import('./home.server').getHomeInitialData;
  let getTmdbBackdrop: jest.Mock;
  let loadIntro: jest.Mock;
  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    ({ getHomeInitialData } = require('./home.server'));
    ({ getTmdbBackdrop } = require('./tmdb-backdrop.server'));
    const { fetchDoubanData } = require('@/lib/douban');
    loadIntro = jest.fn(async () => ({ intro: 'Intro' }));
    fetchDoubanData.mockImplementation((url: string) => {
      if (url.includes('recent_hot/movie'))
        return Promise.resolve({
          items: ['1', '2', '3', '4', '5', '6'].map(hotItem),
        });
      if (url.includes('recent_hot/tv'))
        return Promise.resolve({
          items: ['11', '12', '13', '14', '15', '16'].map(hotItem),
        });
      return loadIntro(url);
    });
  });
  afterEach(() => jest.useRealTimers());

  it.each([0, 2, 3, 5, 8])(
    '候选中 %i 个有横图时满足三部门槛且整组全有或全无',
    async (count) => {
      const available = ['11', '2', '12', '3', '13', '4', '14', '5'].slice(
        0,
        count,
      );
      getTmdbBackdrop.mockImplementation(
        async ({ doubanId }: { doubanId: string }) =>
          available.includes(doubanId) ? `/${doubanId}.jpg` : null,
      );
      const page = await getHomeInitialData();
      expect(getTmdbBackdrop).toHaveBeenCalledTimes(10);
      expect(page.heroItems.map((item) => item.id)).toEqual(
        count >= 3 ? available.slice(0, 5) : ['1', '11', '2', '12', '3'],
      );
      expect(
        page.heroItems.every((item) => Boolean(item.backdrop) === count >= 3),
      ).toBe(true);
      // 前五个候选先取简介，横图替补进来的条目再补
      const introIds = new Set([
        '1',
        '11',
        '2',
        '12',
        '3',
        ...page.heroItems.map((item) => item.id),
      ]);
      expect(loadIntro).toHaveBeenCalledTimes(introIds.size);
      for (const item of page.heroItems) {
        expect(loadIntro).toHaveBeenCalledWith(
          expect.stringContaining(`/${item.id}`),
        );
        expect(item.intro).toBe('Intro');
      }
    },
  );

  it('简介与横图并行，乱序完成仍按候选顺序选择', async () => {
    const slow = deferred<string | null>();
    getTmdbBackdrop.mockImplementation(({ doubanId }: { doubanId: string }) =>
      doubanId === '12' ? slow.promise : Promise.resolve(`/${doubanId}.jpg`),
    );
    const pageTask = getHomeInitialData();
    await flushBackground();
    expect(loadIntro).toHaveBeenCalledTimes(5);
    slow.resolve('/12.jpg');
    const page = await pageTask;
    expect(page.heroItems.map((item) => item.id)).toEqual([
      '1',
      '11',
      '2',
      '12',
      '3',
    ]);
    expect(loadIntro).toHaveBeenCalledTimes(5);
  });

  it('前五部已确定时交付，不串行等待剩余候选', async () => {
    const slow = deferred<string | null>();
    const firstFive = ['1', '11', '2', '12', '3'];
    getTmdbBackdrop.mockImplementation(({ doubanId }: { doubanId: string }) =>
      firstFive.includes(doubanId)
        ? Promise.resolve(`/${doubanId}.jpg`)
        : slow.promise,
    );
    const page = await Promise.race([
      getHomeInitialData(),
      flushBackground().then(() => {
        throw new Error('Waited for unused candidates');
      }),
    ]);
    expect(page.heroItems.map((item) => item.id)).toEqual(firstFive);
    expect(loadIntro).toHaveBeenCalledTimes(5);
    slow.resolve('/later.jpg');
    await flushBackground();
    expect(loadIntro).toHaveBeenCalledTimes(5);
  });

  it('慢横图只等待整页剩余预算，后台完成后下一请求可用', async () => {
    const slow = deferred<string | null>();
    getTmdbBackdrop.mockReturnValue(slow.promise);
    const pageTask = getHomeInitialData();
    await flushBackground();
    jest.advanceTimersByTime(800);
    const page = await pageTask;
    expect(page.heroItems).toHaveLength(5);
    expect(page.heroItems.every((item) => !item.backdrop)).toBe(true);
    // 横图超时退回海报时简介已在预算内取到
    expect(page.heroItems.every((item) => item.intro === 'Intro')).toBe(true);
    slow.resolve('/warm.jpg');
    await flushBackground();
    const warm = await getHomeInitialData();
    expect(warm.heroItems.every((item) => item.backdrop === '/warm.jpg')).toBe(
      true,
    );
  });
});
