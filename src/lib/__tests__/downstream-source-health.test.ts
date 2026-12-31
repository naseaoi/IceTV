/** @jest-environment node */

import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import { clearCmsSearchPreferencesForTests } from '@/lib/cms-search-page.server';
import type { ApiSite } from '@/lib/config';
import {
  probeSourceSearch,
  searchFirstPageFromApi,
  searchFromApi,
} from '@/lib/downstream';
import { searchFromGirigiri } from '@/lib/downstream-sources/giri';
import { specialSourceAdapters } from '@/lib/downstream-sources/registry.server';
import {
  dedupeSearchLoad,
  getCachedSearchPage,
  loadSpecialSourceSearch,
  peekCachedSearchPage,
  setCachedSearchPage,
} from '@/lib/search-cache';
import { SearchSourceUnavailableError } from '@/lib/search-source-error';
import {
  ResourceLimitError,
  UpstreamCooldownError,
} from '@/lib/server-resource-errors';
import { recordSourceSearchOutcome } from '@/lib/source-health.server';
import type { SearchResult } from '@/lib/types';
import { fetchUpstream } from '@/lib/upstream-fetch.server';
import { UrlValidationError } from '@/lib/url-guard';

jest.mock('@/lib/config', () => ({
  API_CONFIG: {
    search: { headers: {} },
  },
  getConfigForRead: jest
    .fn()
    .mockResolvedValue({ SiteConfig: { SearchRequestTimeoutSeconds: 8 } }),
}));
jest.mock('@/lib/downstream-sources/jinpai', () => ({
  ...jest.requireActual('@/lib/downstream-sources/jinpai'),
  searchFromJinpai: jest.fn(),
}));
jest.mock('@/lib/downstream-sources/ganfan', () => ({
  ...jest.requireActual('@/lib/downstream-sources/ganfan'),
  searchFromGanfan: jest.fn(),
}));
jest.mock('@/lib/downstream-sources/giri', () => ({
  ...jest.requireActual('@/lib/downstream-sources/giri'),
  searchFromGirigiri: jest.fn(),
}));
jest.mock('@/lib/downstream-sources/olevod', () => ({
  ...jest.requireActual('@/lib/downstream-sources/olevod'),
  searchFromOlevod: jest.fn(),
}));
jest.mock('@/lib/downstream-sources/ppnix', () => ({
  ...jest.requireActual('@/lib/downstream-sources/ppnix'),
  searchFromPpnix: jest.fn(),
}));
jest.mock('@/lib/downstream-sources/xgcartoon', () => ({
  ...jest.requireActual('@/lib/downstream-sources/xgcartoon'),
  searchFromXgcartoon: jest.fn(),
}));
jest.mock('@/lib/downstream-sources/xifan', () => ({
  ...jest.requireActual('@/lib/downstream-sources/xifan'),
  searchFromXifan: jest.fn(),
}));
jest.mock('@/lib/downstream-sources/xingya', () => ({
  ...jest.requireActual('@/lib/downstream-sources/xingya'),
  searchFromXingya: jest.fn(),
}));
jest.mock('@/lib/search-cache', () => ({
  acquireUpstreamSearchSlot: jest.fn(async () => () => {}),
  loadSpecialSourceSearch: jest.fn(
    (_source: string, _query: string, loader: () => Promise<unknown>) =>
      loader(),
  ),
  getCachedSearchPage: jest.fn(),
  peekCachedSearchPage: jest.fn(),
  setCachedSearchPage: jest.fn(),
  dedupeSearchLoad: jest.fn(
    (
      _source: string,
      _query: string,
      _page: number,
      loader: () => Promise<unknown>,
    ) => loader(),
  ),
}));
jest.mock('@/lib/source-health.server', () => ({
  recordSourceSearchOutcome: jest.fn(),
}));
jest.mock('@/lib/upstream-fetch.server', () => ({
  fetchUpstream: jest.fn(),
  fetchPrivateUpstream: jest.fn(),
}));

installStreamPolyfills();

const specialSourceApis: Record<keyof typeof specialSourceAdapters, string> = {
  ganfan:
    'https://xpgandroid03-1372779881.cos.ap-beijing.myqcloud.com/app_xpg_android.txt',
  jinpai: 'https://y2s52n7.com',
  giri: 'https://www.girigirilove.com',
  xgcartoon: 'https://www.xgcartoon.com',
  xifan: 'https://next.xifanacg.com',
  xingya: 'https://app.whjzjx.cn',
  olevod: 'https://www.olevod.com',
  ppnix: 'https://www.ppnix.com',
};
const specialSources = Object.entries(specialSourceAdapters).map(
  ([name, adapter]) => ({
    name,
    api: specialSourceApis[name as keyof typeof specialSourceApis],
    search: adapter.search,
  }),
);

const site: ApiSite = { key: 'a', name: 'A', api: 'https://example.com/api' };
const fetchMock = fetchUpstream as jest.Mock;
const item = { vod_id: 1, vod_name: 'Movie', vod_pic: '', vod_play_url: '' };

beforeEach(() => {
  clearCmsSearchPreferencesForTests();
  jest.clearAllMocks();
  (getCachedSearchPage as jest.Mock).mockReturnValue(null);
  (peekCachedSearchPage as jest.Mock).mockReturnValue(null);
});
afterEach(() => {
  jest.useRealTimers();
});

it.each([
  ['ok', [item]],
  ['empty', []],
])(
  'records %s from the raw upstream list, timed through JSON parsing',
  async (outcome, list) => {
    jest.useFakeTimers().setSystemTime(0);
    fetchMock.mockImplementation(async () => {
      jest.advanceTimersByTime(100);
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              jest.advanceTimersByTime(50);
              controller.enqueue(
                new TextEncoder().encode(JSON.stringify({ list })),
              );
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
      );
    });
    await searchFromApi(site, 'movie');
    expect(recordSourceSearchOutcome).toHaveBeenCalledWith('a', outcome, 150);
    expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
  },
);

it('records non-2xx errors and cancels the response body', async () => {
  const cancel = jest.fn().mockResolvedValue(undefined);
  fetchMock.mockResolvedValue({ ok: false, status: 503, body: { cancel } });
  await searchFromApi(site, 'movie');
  expect(recordSourceSearchOutcome).toHaveBeenCalledWith('a', 'error', 0);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it.each(['network', 'json', 'shape'])(
  'records %s failures',
  async (failure) => {
    fetchMock.mockImplementation(async () => {
      if (failure === 'network') throw new Error('network');
      return new Response(
        failure === 'json'
          ? 'invalid JSON'
          : JSON.stringify({ list: 'invalid' }),
      );
    });
    await searchFromApi(site, 'movie');
    expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
      'a',
      'error',
      expect.any(Number),
    );
  },
);

it('records its own timeout, even if the parent is subsequently aborted', async () => {
  jest.useFakeTimers();
  const parent = new AbortController();
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  fetchMock.mockImplementation(
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        markStarted();
        init.signal?.addEventListener('abort', () => {
          parent.abort();
          reject(init.signal?.reason);
        });
      }),
  );
  const result = probeSourceSearch(site, 'movie', parent.signal);
  await started;
  jest.advanceTimersByTime(8000);
  await result;
  expect(recordSourceSearchOutcome).toHaveBeenCalledWith('a', 'error', 0);
});

it('excludes parent cancellation during upstream loading', async () => {
  const parent = new AbortController();
  fetchMock.mockImplementation(async () => {
    parent.abort();
    throw new Error('cancelled');
  });
  await probeSourceSearch(site, 'movie', parent.signal);
  expect(recordSourceSearchOutcome).not.toHaveBeenCalled();
});

it('excludes already aborted requests and resource limits', async () => {
  const parent = new AbortController();
  parent.abort();
  await searchFromApi(site, 'movie', { signal: parent.signal });
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockRejectedValue(new ResourceLimitError());
  await expect(searchFromApi(site, 'movie')).rejects.toBeInstanceOf(
    ResourceLimitError,
  );
  expect(recordSourceSearchOutcome).not.toHaveBeenCalled();
});

it.each(['timeout', 'limit', 'cancel'])(
  '额外分页 %s 不取消共享加载，父级取消仍丢弃结果',
  async (mode) => {
    jest.useFakeTimers();
    const controller = new AbortController();
    let signal!: AbortSignal;
    let finish!: (value: Response) => void;
    let fail!: () => void;
    const page = (id: number) =>
      ({
        ok: true,
        headers: new Headers(),
        body: null,
        arrayBuffer: async () =>
          new TextEncoder().encode(
            JSON.stringify({
              list: [
                {
                  ...item,
                  vod_id: id,
                  vod_play_url: '1$https://example.com/1.m3u8',
                },
              ],
              pagecount: 3,
            }),
          ).buffer,
      }) as Response;
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.includes('pg=2')) return page(2);
      if (!url.includes('pg=3')) return page(1);
      signal = init.signal!;
      return new Promise<Response>((resolve, reject) => {
        fail = () => reject(new ResourceLimitError());
        finish = resolve;
      });
    });
    const result = searchFromApi(site, 'movie', {
      maxSearchPages: 3,
      signal: controller.signal,
      reportFailure: true,
    });
    const flush = () =>
      new Promise<void>((resolve) =>
        jest.requireActual('timers').setImmediate(resolve),
      );
    await flush();
    if (mode === 'cancel') controller.abort();
    if (mode === 'limit') fail();
    if (mode === 'timeout') jest.advanceTimersByTime(4000);
    expect((await result).map((row) => row.id)).toEqual(
      mode === 'cancel' ? [] : ['1', '2'],
    );
    if (mode !== 'limit') {
      expect(signal.aborted).toBe(false);
      finish(page(3));
      await flush();
      expect(setCachedSearchPage).toHaveBeenCalledWith(
        expect.anything(),
        'movie',
        3,
        'ok',
        expect.any(Array),
        undefined,
      );
    }
  },
);

it('counts page one once while fetching subsequent pages', async () => {
  fetchMock.mockImplementation(
    async () => new Response(JSON.stringify({ list: [], pagecount: 2 })),
  );
  await searchFromApi(site, 'movie', { maxSearchPages: 2 });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
});

it('excludes fresh cache hits and counts the actual stale background refresh', async () => {
  (getCachedSearchPage as jest.Mock).mockReturnValue({
    status: 'ok',
    data: [],
    pageCount: 1,
  });
  await searchFromApi(site, 'movie');
  expect(fetchMock).not.toHaveBeenCalled();
  expect(recordSourceSearchOutcome).not.toHaveBeenCalled();
  (getCachedSearchPage as jest.Mock).mockReturnValue(null);
  (peekCachedSearchPage as jest.Mock).mockReturnValue({
    fresh: false,
    entry: { status: 'ok', data: [], pageCount: 1 },
  });
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ list: [] })));
  await searchFromApi(site, 'movie');
  expect(dedupeSearchLoad).toHaveBeenCalledTimes(1);
  await (dedupeSearchLoad as jest.Mock).mock.results[0].value;
  expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
});

it.each([
  ['ok', [item]],
  ['empty', []],
  ['error', 'invalid'],
])(
  'probes page one without cache reads and records %s',
  async (outcome, list) => {
    (getCachedSearchPage as jest.Mock).mockReturnValue({
      status: 'ok',
      data: [],
      pageCount: 5,
    });
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ list, pagecount: 5 })),
    );
    await expect(
      probeSourceSearch(site, 'space movie'),
    ).resolves.toBeUndefined();
    expect(getCachedSearchPage).not.toHaveBeenCalled();
    expect(peekCachedSearchPage).not.toHaveBeenCalled();
    expect(dedupeSearchLoad).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(outcome === 'error' ? 2 : 1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.com/api?ac=videolist&wd=space%20movie',
      expect.any(Object),
    );
    expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
    expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
      'a',
      outcome,
      expect.any(Number),
    );
  },
);

describe('special source samples', () => {
  const giri = { ...site, api: 'https://www.girigirilove.com' };
  const giriSearch = searchFromGirigiri as jest.Mock;

  it.each([
    ['ok', () => Promise.resolve([searchResult('1')])],
    ['empty', () => Promise.resolve([])],
    ['error', () => Promise.reject(new SearchSourceUnavailableError('A'))],
  ] as const)(
    'records %s from the shared search loader',
    async (outcome, run) => {
      giriSearch.mockImplementation(run);
      await searchFromApi(giri, 'movie');
      expect(giriSearch).toHaveBeenCalledWith(giri, 'movie', undefined);
      expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
      expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
        'a',
        outcome,
        expect.any(Number),
      );
    },
  );

  it('excludes resource limits', async () => {
    giriSearch.mockRejectedValue(new ResourceLimitError());
    await expect(searchFromApi(giri, 'movie')).rejects.toBeInstanceOf(
      ResourceLimitError,
    );
    expect(recordSourceSearchOutcome).not.toHaveBeenCalled();
  });

  it.each(specialSources)(
    'probes $name without the shared search cache',
    async ({ api, search }) => {
      (search as jest.Mock).mockResolvedValue([]);
      await expect(
        probeSourceSearch({ ...site, api }, 'movie'),
      ).resolves.toBeUndefined();
      expect(loadSpecialSourceSearch).not.toHaveBeenCalled();
      expect(search).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
        'a',
        'empty',
        expect.any(Number),
      );
    },
  );

  it('records probe failures without throwing and excludes cancellation', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      giriSearch.mockRejectedValue(new SearchSourceUnavailableError('A'));
      await expect(probeSourceSearch(giri, 'movie')).resolves.toBeUndefined();
      expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
        'a',
        'error',
        expect.any(Number),
      );
      (recordSourceSearchOutcome as jest.Mock).mockClear();
      const parent = new AbortController();
      giriSearch.mockImplementation(async () => {
        parent.abort();
        return [];
      });
      await probeSourceSearch(giri, 'movie', parent.signal);
      expect(recordSourceSearchOutcome).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

it('isolates probe resource limits and excludes cancellation', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const parent = new AbortController();
    parent.abort();
    await probeSourceSearch(site, 'movie', parent.signal);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRejectedValue(new ResourceLimitError());
    await expect(probeSourceSearch(site, 'movie')).resolves.toBeUndefined();
    expect(recordSourceSearchOutcome).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

it('records network failures during probing without throwing', async () => {
  fetchMock.mockRejectedValue(new Error('network'));
  await expect(probeSourceSearch(site, 'movie')).resolves.toBeUndefined();
  expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
  expect(recordSourceSearchOutcome).toHaveBeenCalledWith('a', 'error', 0);
});

it.each([
  ['全1集', 'ended'],
  ['更新至1集', 'ongoing'],
])('搜索映射作品状态 %s', async (vod_remarks, expected) => {
  fetchMock.mockResolvedValue(
    new Response(
      JSON.stringify({
        list: [
          {
            ...item,
            vod_remarks,
            vod_play_url: '第1集$https://example.com/1.m3u8',
          },
        ],
      }),
    ),
  );
  const results = await searchFromApi(site, 'movie');
  expect(results[0].series_status).toBe(expected);
});

function searchResult(id: string, source = 'a'): SearchResult {
  return {
    id,
    source,
    source_name: source,
    title: 'Movie',
    poster: '',
    year: '2026',
    episodes: ['https://example.com/1.m3u8'],
    episodes_titles: ['1'],
  };
}

it('deduplicates overlapping search pages in first-occurrence order', async () => {
  fetchMock.mockImplementation(async (url: string) => {
    const ids = url.includes('pg=2') ? [2, 3] : [1, 1, 2];
    return new Response(
      JSON.stringify({
        list: ids.map((id, index) => ({
          ...item,
          vod_id: id,
          vod_name: `Movie ${id}-${index}`,
          vod_play_url: '1$https://example.com/1.m3u8',
        })),
        pagecount: 2,
      }),
    );
  });
  const results = await searchFromApi(site, 'movie', { maxSearchPages: 2 });
  expect(results.map((result) => result.id)).toEqual(['1', '2', '3']);
  expect(results.map((result) => result.title)).toEqual([
    'Movie 1-0',
    'Movie 2-2',
    'Movie 3-1',
  ]);
});

it('deduplicates the first search page without mutating cached results', async () => {
  const first = searchResult('1');
  const second = searchResult('2');
  const cached = [first, { ...first, title: 'duplicate' }, second];
  (getCachedSearchPage as jest.Mock).mockReturnValue({
    status: 'ok',
    data: cached,
    pageCount: 1,
  });
  const results = await searchFirstPageFromApi(site, 'movie');
  expect(results).toEqual([first, second]);
  expect(results[0]).toBe(first);
  expect(cached).toHaveLength(3);
});

it('preserves distinct source identities and the original unique array', async () => {
  const cached = [searchResult('1', 'a'), searchResult('1', 'b')];
  (getCachedSearchPage as jest.Mock).mockReturnValue({
    status: 'ok',
    data: cached,
    pageCount: 1,
  });
  expect(await searchFirstPageFromApi(site, 'movie')).toBe(cached);
});

it.each(specialSources)(
  'deduplicates $name results at both search entry points',
  async ({ api, search }) => {
    const first = searchResult('1');
    const second = searchResult('2');
    const cached = [first, { ...first, title: 'duplicate' }, second];
    (search as jest.Mock).mockResolvedValue(cached);
    expect(await searchFromApi({ ...site, api }, 'movie')).toEqual([
      first,
      second,
    ]);
    expect(await searchFirstPageFromApi({ ...site, api }, 'movie')).toEqual([
      first,
      second,
    ]);
    expect(cached).toHaveLength(3);
  },
);

it('isolates the first search-page consumer cancellation while the shared loader fills cache', async () => {
  const actual =
    jest.requireActual<typeof import('@/lib/search-cache')>(
      '@/lib/search-cache',
    );
  actual.clearSearchCachesForTests();
  const dedupeMock = dedupeSearchLoad as jest.Mock;
  dedupeMock.mockImplementation(actual.dedupeSearchLoad);
  const first = new AbortController();
  let resolveResponse!: (response: Response) => void;
  let upstreamSignal!: AbortSignal;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  fetchMock.mockImplementation((_url: string, init: RequestInit) => {
    upstreamSignal = init.signal as AbortSignal;
    markStarted();
    return new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
  });
  try {
    const cancelled = searchFromApi(site, 'shared', { signal: first.signal });
    await started;
    const active = searchFromApi(site, 'shared');
    first.abort();
    await expect(cancelled).resolves.toEqual([]);
    expect(upstreamSignal.aborted).toBe(false);
    resolveResponse(
      new Response(
        JSON.stringify({
          list: [{ ...item, vod_play_url: '第1集$https://example.com/1.m3u8' }],
        }),
      ),
    );
    expect(await active).toHaveLength(1);
    expect(await searchFromApi(site, 'shared')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
    expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
      'a',
      'ok',
      expect.any(Number),
    );
  } finally {
    actual.clearSearchCachesForTests();
    dedupeMock.mockImplementation((_source, _query, _page, loader) => loader());
  }
});

describe('first-page failure reporting', () => {
  it('rejects with SearchSourceUnavailableError only when the caller asks for it', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, body: null });
    await expect(searchFromApi(site, 'movie')).resolves.toEqual([]);
    await expect(
      searchFromApi(site, 'movie', { reportFailure: true }),
    ).rejects.toBeInstanceOf(SearchSourceUnavailableError);
  });

  it('treats a cached timeout page as a failure', async () => {
    (getCachedSearchPage as jest.Mock).mockReturnValue({
      status: 'timeout',
      data: [],
    });
    await expect(
      searchFromApi(site, 'movie', { reportFailure: true }),
    ).rejects.toBeInstanceOf(SearchSourceUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps a successful empty page as an empty result', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ list: [] })));
    await expect(
      searchFromApi(site, 'movie', { reportFailure: true }),
    ).resolves.toEqual([]);
  });

  it('bypasses cached first-page failures when refreshing', async () => {
    (getCachedSearchPage as jest.Mock).mockReturnValue({
      status: 'timeout',
      data: [],
    });
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          list: [{ ...item, vod_play_url: '1$https://example.com/1.m3u8' }],
        }),
      ),
    );
    const results = await searchFromApi(site, 'movie', {
      reportFailure: true,
      refreshFirstPage: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(dedupeSearchLoad).not.toHaveBeenCalled();
    expect(results.map((result) => result.title)).toEqual(['Movie']);
  });
});

describe('search failure log', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  const failureLogs = () =>
    warn.mock.calls
      .filter(([tag]) => tag === '[search.failure]')
      .map(([, data]) => data);

  it('records the HTTP status without the query', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      body: { cancel: jest.fn().mockResolvedValue(undefined) },
    });
    await searchFromApi(site, 'secret query');
    expect(failureLogs()).toEqual([
      expect.objectContaining({
        source: 'a',
        page: 1,
        reason: 'http',
        status: 403,
      }),
    ]);
    expect(JSON.stringify(failureLogs())).not.toContain('secret');
  });

  it('records invalid payloads and the network error code', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ list: 'invalid' })),
    );
    await searchFromApi(site, 'movie');
    fetchMock.mockRejectedValueOnce(
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
      }),
    );
    await searchFromApi(site, 'other');
    expect(failureLogs()).toEqual([
      expect.objectContaining({ reason: 'invalid-payload', status: null }),
      expect.objectContaining({
        reason: 'request',
        errorType: 'TypeError:ECONNRESET',
      }),
    ]);
  });

  it.each([
    'Invalid URL',
    'Only http/https allowed',
    'Blocked destination',
    'DNS lookup failed',
    'Redirect not allowed',
    'Too many redirects',
  ])('records the fixed URL validation reason: %s', async (message) => {
    fetchMock.mockRejectedValueOnce(new UrlValidationError(message));
    await searchFromApi(site, 'secret query');
    expect(failureLogs()).toEqual([
      expect.objectContaining({
        reason: 'request',
        errorType: 'UrlValidationError',
        message,
      }),
    ]);
    expect(JSON.stringify(failureLogs())).not.toContain('secret');
    expect(JSON.stringify(failureLogs())).not.toContain(site.api);
  });

  it.each([
    ['DNS lookup failed', 'DNS lookup failed'],
    ['https://secret.test/?wd=secret', 'URL validation failed'],
  ])(
    '特殊源包装后的 URL 校验原因只记录白名单值：%s',
    async (reason, message) => {
      jest
        .mocked(searchFromGirigiri)
        .mockImplementationOnce(
          jest.requireActual('@/lib/downstream-sources/giri')
            .searchFromGirigiri,
        );
      fetchMock.mockRejectedValueOnce(new UrlValidationError(reason));
      await searchFromApi(
        { key: 'giri', name: 'Giri', api: 'https://anime.girigirilove.icu' },
        '慶餘年第二季',
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(failureLogs()).toEqual([
        expect.objectContaining({
          reason: 'adapter',
          errorType: 'Error',
          message,
        }),
      ]);
      expect(JSON.stringify(failureLogs())).not.toContain('secret');
    },
  );

  it('redacts unknown validation reasons for ordinary and special sources', async () => {
    const error = new UrlValidationError(`${site.api}?wd=secret query`);
    fetchMock.mockRejectedValueOnce(error);
    await searchFromApi(site, 'secret query');
    (searchFromGirigiri as jest.Mock).mockRejectedValueOnce(error);
    await probeSourceSearch(
      { key: 'giri', name: 'Giri', api: 'https://anime.girigirilove.icu' },
      'secret query',
    );
    expect(failureLogs()).toEqual([
      expect.objectContaining({
        reason: 'request',
        message: 'URL validation failed',
      }),
      expect.objectContaining({
        reason: 'adapter',
        message: 'URL validation failed',
      }),
    ]);
    expect(JSON.stringify(failureLogs())).not.toContain('secret');
    expect(JSON.stringify(failureLogs())).not.toContain(site.api);
  });

  it('redacts ordinary source JSON parse errors', async () => {
    fetchMock.mockRejectedValueOnce(
      new SyntaxError('Unexpected token, "secret query" is not valid JSON'),
    );
    await searchFromApi(site, 'secret query');
    expect(failureLogs()).toEqual([
      expect.objectContaining({
        reason: 'request',
        message: '响应不是有效 JSON',
      }),
    ]);
    expect(JSON.stringify(failureLogs())).not.toContain('secret');
  });

  it('records and caches its own timeout', async () => {
    jest.useFakeTimers();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          markStarted();
          init.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    );
    const result = searchFromApi(site, 'movie');
    await started;
    jest.advanceTimersByTime(8000);
    await result;
    expect(failureLogs()).toEqual([
      expect.objectContaining({ reason: 'timeout' }),
    ]);
    expect(setCachedSearchPage).toHaveBeenCalledWith(
      expect.any(String),
      'movie',
      1,
      'timeout',
      [],
    );
  });

  it('records received upstream rate limits but not cooldown hits or local limits', async () => {
    fetchMock.mockRejectedValueOnce(new UpstreamCooldownError(30, true));
    await expect(searchFromApi(site, 'movie')).rejects.toBeInstanceOf(
      UpstreamCooldownError,
    );
    fetchMock.mockRejectedValueOnce(new UpstreamCooldownError(30, false));
    await expect(searchFromApi(site, 'movie')).rejects.toBeInstanceOf(
      UpstreamCooldownError,
    );
    fetchMock.mockRejectedValueOnce(new ResourceLimitError());
    await expect(searchFromApi(site, 'movie')).rejects.toBeInstanceOf(
      ResourceLimitError,
    );
    expect(failureLogs()).toEqual([
      expect.objectContaining({ reason: 'upstream-cooldown' }),
    ]);
  });

  it('skips parent cancellation', async () => {
    const parent = new AbortController();
    fetchMock.mockImplementation(async () => {
      parent.abort();
      throw new Error('cancelled');
    });
    await probeSourceSearch(site, 'movie', parent.signal);
    expect(failureLogs()).toEqual([]);
    expect(setCachedSearchPage).not.toHaveBeenCalled();
  });

  it('keeps parent cancellation when the timeout elapses during upstream cleanup', async () => {
    jest.useFakeTimers();
    const parent = new AbortController();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          markStarted();
          init.signal?.addEventListener('abort', () => {
            setTimeout(() => reject(init.signal?.reason), 10000);
          });
        }),
    );
    const probe = probeSourceSearch(site, 'movie', parent.signal);
    await started;
    parent.abort();
    jest.advanceTimersByTime(20000);
    await probe;
    expect(failureLogs()).toEqual([]);
    expect(setCachedSearchPage).not.toHaveBeenCalled();
    expect(recordSourceSearchOutcome).not.toHaveBeenCalled();
  });

  it('replaces JSON parse messages that may echo response text', async () => {
    (searchFromGirigiri as jest.Mock).mockRejectedValue(
      new SyntaxError('Unexpected token, "secret query" is not valid JSON'),
    );
    await probeSourceSearch(
      { key: 'giri', name: 'Giri', api: 'https://anime.girigirilove.icu' },
      'movie',
    );
    expect(failureLogs()).toEqual([
      expect.objectContaining({
        reason: 'adapter',
        message: '响应不是有效 JSON',
      }),
    ]);
    expect(JSON.stringify(failureLogs())).not.toContain('secret');
  });

  it('records special source adapter errors with their message', async () => {
    (searchFromGirigiri as jest.Mock).mockRejectedValue(
      new Error('girigiri failed (503)'),
    );
    await probeSourceSearch(
      { key: 'giri', name: 'Giri', api: 'https://anime.girigirilove.icu' },
      'movie',
    );
    expect(failureLogs()).toEqual([
      expect.objectContaining({
        source: 'giri',
        reason: 'adapter',
        message: 'girigiri failed (503)',
      }),
    ]);
  });
});
