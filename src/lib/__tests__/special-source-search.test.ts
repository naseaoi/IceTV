import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import { validateSourceSearch } from '@/features/admin/lib/source-search-validation.server';
import { searchFirstPageFromApi, searchFromApi } from '@/lib/downstream';
import { searchFromXingya } from '@/lib/downstream-sources/xingya';
import {
  clearSearchSourceFailureCooldownsForTests,
  collectSearchAggregation,
} from '@/lib/search-aggregate';
import { clearSearchCachesForTests } from '@/lib/search-cache';
import { SearchSourceUnavailableError } from '@/lib/search-source-error';
import {
  filterSourcesForPlayback,
  normalizeWorkTitle,
} from '@/lib/source-match';
import { extractXgcartoonSearchResults } from '@/lib/xgcartoon';

jest.mock('@/lib/xgcartoon', () => {
  const actual = jest.requireActual('@/lib/xgcartoon');
  return {
    ...actual,
    extractXgcartoonSearchResults: jest.fn(
      actual.extractXgcartoonSearchResults,
    ),
  };
});

function resetXgcartoonParser() {
  (extractXgcartoonSearchResults as jest.Mock).mockImplementation(
    jest.requireActual('@/lib/xgcartoon').extractXgcartoonSearchResults,
  );
}

installCryptoPolyfill();
installStreamPolyfills();

const originalFetch = global.fetch;
const sources = [
  {
    key: 'giri',
    name: 'Giri',
    api: 'https://anime.girigirilove.icu',
    empty: JSON.stringify({ code: 1, info: { rows: [], total: 0 } }),
    full: JSON.stringify({
      code: 1,
      info: { rows: [{ vod_id: '1', vod_name: 'Anime', vod_pic: '' }] },
    }),
  },
  {
    key: 'xgcartoon',
    name: 'Xgcartoon',
    api: 'https://www.xgcartoon.com',
    empty: '<html><body>共 0 条搜索结果</body></html>',
    full: '<a href="/detail/anime" class="topic-list-item"><div class="h3 mb12">Anime</div></a>',
  },
  {
    key: 'xingya',
    name: '星芽短剧',
    api: 'https://app.whjzjx.cn',
    empty: JSON.stringify({
      code: 'ok',
      data: {
        theater: {
          search_data: [],
          recommend_data: [{ id: 2, title: 'Anime' }],
        },
      },
    }),
    full: JSON.stringify({
      code: 'ok',
      data: { theater: { search_data: [{ id: 1, title: 'Anime' }] } },
    }),
  },
];

describe.each(sources)('$key search failures', (site) => {
  const options = {
    apiSites: [site],
    query: 'Anime',
    maxSearchPages: 1,
    disableYellowFilter: true,
    sourceConcurrency: 1,
  };

  beforeEach(async () => {
    clearSearchCachesForTests();
    clearSearchSourceFailureCooldownsForTests();
    global.fetch = jest.fn();
    if (site.key === 'xingya') {
      // 登录协议由适配器单测覆盖，这里固定有效会话以比较真实搜索的失败与缓存语义。
      (global.fetch as jest.Mock).mockImplementation(
        async (url: string) =>
          new Response(
            url.includes('/account/login')
              ? JSON.stringify({
                  code: 'ok',
                  data: { token: 'fake-search-test-token' },
                })
              : site.empty,
          ),
      );
      await searchFromXingya(site, 'warmup');
      (global.fetch as jest.Mock).mockReset();
    }
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    resetXgcartoonParser();
    jest.restoreAllMocks();
  });

  it.each(['http', 'network', 'timeout', 'parse'])(
    'reports %s failures and retries without a cached empty result',
    async (failure) => {
      const fetchMock = global.fetch as jest.Mock;
      switch (failure) {
        case 'http':
          fetchMock.mockImplementation(
            async () => new Response('', { status: 503 }),
          );
          break;
        case 'network':
          fetchMock.mockRejectedValue(new TypeError('network error'));
          break;
        case 'timeout':
          fetchMock.mockRejectedValue(
            new DOMException('timeout', 'AbortError'),
          );
          break;
        case 'parse':
          fetchMock.mockImplementation(async () => new Response('{'));
          if (site.key === 'xgcartoon') {
            (extractXgcartoonSearchResults as jest.Mock).mockImplementation(
              () => {
                throw new Error('invalid document');
              },
            );
          }
          break;
      }
      const onSourceError = jest.fn();
      await expect(
        collectSearchAggregation({ ...options, onSourceError }),
      ).resolves.toEqual({
        results: [],
        failedSources: [site.key],
      });
      expect(onSourceError).toHaveBeenCalledWith(
        site,
        expect.any(SearchSourceUnavailableError),
      );

      // 默认调用方继续降级为空结果，异常只在聚合显式请求时上报。
      await expect(searchFromApi(site, 'Anime')).resolves.toEqual([]);
      await expect(searchFirstPageFromApi(site, 'Anime')).resolves.toEqual([]);

      resetXgcartoonParser();
      fetchMock.mockImplementation(async () => new Response(site.full));
      const recovered = await collectSearchAggregation({
        ...options,
        retryFailed: true,
      });
      expect(recovered.failedSources).toEqual([]);
      expect(recovered.results).toEqual([
        expect.objectContaining({ source: site.key, title: 'Anime' }),
      ]);
      const callsAfterRecovery = fetchMock.mock.calls.length;
      expect(await searchFirstPageFromApi(site, 'Anime')).toEqual(
        recovered.results,
      );
      expect(fetchMock).toHaveBeenCalledTimes(callsAfterRecovery);
    },
  );

  it('keeps genuine empty results out of failedSources and the cache', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(async () => new Response(site.empty));
    await expect(collectSearchAggregation(options)).resolves.toEqual({
      results: [],
      failedSources: [],
    });
    fetchMock.mockImplementation(async () => new Response(site.full));
    const recovered = await collectSearchAggregation(options);
    expect(recovered.failedSources).toEqual([]);
    expect(recovered.results).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not report consumer cancellation as a source failure', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      collectSearchAggregation({ ...options, signal: controller.signal }),
    ).resolves.toEqual({
      results: [],
      failedSources: [],
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

it('星芽宽松命中的非相关标题由聚合层过滤', async () => {
  const site = sources.find((source) => source.key === 'xingya')!;
  clearSearchCachesForTests();
  global.fetch = jest.fn().mockImplementation(
    async (url: string) =>
      new Response(
        JSON.stringify(
          url.includes('/account/login')
            ? { code: 'ok', data: { token: 'fake-search-test-token' } }
            : {
                code: 'ok',
                data: {
                  theater: {
                    search_data: [
                      { id: 1, title: 'Anime' },
                      { id: 2, title: 'Unrelated' },
                    ],
                  },
                },
              },
        ),
      ),
  );
  try {
    const result = await collectSearchAggregation({
      apiSites: [site],
      query: 'Anime',
      maxSearchPages: 1,
      disableYellowFilter: true,
      sourceConcurrency: 1,
    });
    expect(result.failedSources).toEqual([]);
    expect(result.results.map((item) => item.title)).toEqual(['Anime']);
    expect(
      await validateSourceSearch(site, '不存在', new AbortController().signal),
    ).toBe('no_results');
  } finally {
    global.fetch = originalFetch;
    clearSearchCachesForTests();
  }
});

it('uses a successful xgcartoon fallback without reporting failure', async () => {
  const site = sources[1];
  clearSearchCachesForTests();
  clearSearchSourceFailureCooldownsForTests();
  global.fetch = jest
    .fn()
    .mockImplementationOnce(async () => new Response('', { status: 503 }))
    .mockImplementation(async () => new Response(site.full));
  try {
    const result = await collectSearchAggregation({
      apiSites: [site],
      query: 'Anime',
      maxSearchPages: 1,
      disableYellowFilter: true,
      sourceConcurrency: 1,
    });
    expect(result.failedSources).toEqual([]);
    expect(result.results).toHaveLength(1);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  } finally {
    global.fetch = originalFetch;
  }
});

describe('按片名回源，按完整季数匹配', () => {
  const site = sources[0];
  const signal = new AbortController().signal;
  const queries: string[] = [];
  const titles = ['庆余年第一季', '庆余年 第二季', '庆余年第二季'];

  beforeEach(() => {
    clearSearchCachesForTests();
    queries.length = 0;
    global.fetch = jest.fn(async (url) => {
      const keyword = new URL(String(url)).searchParams.get('vod_name')!;
      queries.push(keyword);
      const matches = keyword === '庆余年' ? titles : titles.slice(0, 1);
      const rows = matches.map((vod_name, i) => ({ vod_id: i + 1, vod_name }));
      return new Response(JSON.stringify({ code: 1, info: { rows } }));
    });
  });
  afterEach(() => {
    global.fetch = originalFetch;
    clearSearchCachesForTests();
  });

  it('两种标题都命中，片名和各季共用未过滤的缓存', async () => {
    const second = await searchFirstPageFromApi(site, '庆余年第二季');
    expect(second.map((item) => item.title)).toEqual(titles.slice(1));
    const first = await searchFromApi(site, '庆余年  第一季');
    expect(first.map((item) => item.title)).toEqual(titles.slice(0, 1));
    expect(await searchFromApi(site, '庆余年')).toHaveLength(3);
    expect(await searchFromApi(site, '庆余年第12季')).toEqual([]);
    expect(queries).toEqual(['庆余年']);
  });

  it('自定义精确匹配仍按完整标题过滤', async () => {
    const query = '庆余年第二季';
    const results = await searchFromApi(site, query, {
      isMatch: (item) => item.title === query,
    });
    expect(results.map((item) => item.title)).toEqual([query]);
    expect(queries).toEqual(['庆余年']);
  });

  it.each(['第二季', '庆余年第二季特别篇'])(
    '保留没有片名或季数不在末尾的原词：%s',
    async (query) => {
      await searchFromApi(site, query);
      expect(queries).toEqual([query]);
    },
  );

  it('繁体片名只命中其他季时，搜索和后台都只补查一次简体片名', async () => {
    const query = '慶餘年第二季';
    expect(await searchFromApi(site, query)).toHaveLength(2);
    expect(queries).toEqual(['慶餘年', '庆余年']);
    queries.length = 0;
    expect(await validateSourceSearch(site, query, signal)).toBe('valid');
    expect(queries).toEqual(['慶餘年', '庆余年']);
  });

  it('繁体已命中不补查，后台不把其他季当成有效结果', async () => {
    expect(await searchFromApi(site, '慶餘年第一季')).toHaveLength(1);
    expect(await validateSourceSearch(site, '庆余年 第三季', signal)).toBe(
      'no_results',
    );
    expect(queries).toEqual(['慶餘年', '庆余年']);
  });
});

it('简繁搜索在正常搜索与后台检测共用匹配，繁体无结果补查简体一次且失败不补查', async () => {
  const site = sources[1];
  const title = '海賊王';
  const html = `<a href="/detail/onepiece" class="topic-list-item"><div class="h3">${title}</div></a>`;
  const fetchMock = jest.fn();
  global.fetch = fetchMock;
  const reset = () => {
    clearSearchCachesForTests();
    fetchMock.mockReset();
  };
  try {
    for (const query of ['海贼王', '海賊王']) {
      reset();
      fetchMock.mockImplementation(async () => new Response(html));
      const result = await collectSearchAggregation({
        apiSites: [site],
        query,
        maxSearchPages: 1,
        disableYellowFilter: true,
        sourceConcurrency: 1,
      });
      expect(result.results.map((item) => item.title)).toEqual([title]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(
        filterSourcesForPlayback(result.results, {
          title: query,
          year: '',
          searchType: '',
        }),
      ).toHaveLength(1);
    }
    expect(normalizeWorkTitle(title)).toBe('海賊王');
    // 繁体输入无结果时补查简体；简体输入不补查繁体。
    reset();
    fetchMock.mockImplementation(
      async (url: string) =>
        new Response(
          new URL(url).searchParams.get('q') === '海賊王' ? site.empty : html,
        ),
    );
    expect(await searchFirstPageFromApi(site, '海賊王')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get('q')).toBe(
      '海贼王',
    );
    fetchMock.mockClear();
    expect(
      await validateSourceSearch(site, '海賊王', new AbortController().signal),
    ).toBe('valid');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    reset();
    fetchMock.mockImplementation(async () => new Response(site.empty));
    expect(await searchFirstPageFromApi(site, '海贼王')).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockClear();
    expect(
      await validateSourceSearch(site, '海贼王', new AbortController().signal),
    ).toBe('no_results');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    reset();
    fetchMock.mockImplementation(
      async () => new Response('<html>Invalid page</html>'),
    );
    await expect(
      validateSourceSearch(site, '海贼王', new AbortController().signal),
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    reset();
    fetchMock.mockImplementation(
      async () => new Response('<html>Invalid page</html>'),
    );
    await expect(
      searchFromApi(site, '海贼王', { reportFailure: true }),
    ).rejects.toThrow();
    // 页面异常只调用原关键词；域名回退属于源适配器自身行为。
    expect(
      fetchMock.mock.calls.every(
        ([url]) => new URL(url).searchParams.get('q') === '海贼王',
      ),
    ).toBe(true);
  } finally {
    global.fetch = originalFetch;
    clearSearchCachesForTests();
  }
});
