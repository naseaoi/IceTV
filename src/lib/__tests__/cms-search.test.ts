/** @jest-environment node */

import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import { validateSourceSearch } from '@/features/admin/lib/source-search-validation.server';
import { buildCmsSearchUrl } from '@/lib/cms-search.server';
import { clearCmsSearchPreferencesForTests } from '@/lib/cms-search-page.server';
import { probeSourceSearch, searchFromApi } from '@/lib/downstream';
import {
  acquireUpstreamSearchSlot,
  clearSearchCachesForTests,
  getCachedSearchPage,
  getUpstreamSearchGateStats,
  peekCachedSearchPage,
  setCachedSearchPage,
  setUpstreamSearchConcurrency,
} from '@/lib/search-cache';
import { SearchSourceUnavailableError } from '@/lib/search-source-error';
import { simplifySearchText } from '@/lib/search-text';
import { getSourceCacheKey } from '@/lib/source-cache-key';
import { recordSourceSearchOutcome } from '@/lib/source-health.server';

jest.mock('@/lib/config', () => ({
  API_CONFIG: { search: { headers: {} }, detail: { headers: {} } },
  getConfigForRead: jest.fn().mockResolvedValue({ SiteConfig: {} }),
}));
jest.mock('@/lib/source-health.server', () => ({
  recordSourceSearchOutcome: jest.fn(),
}));
jest.mock('@/lib/url-guard', () => ({
  UrlValidationError: jest.requireActual('@/lib/url-guard').UrlValidationError,
  fetchWithUrlGuard: (url: string, init: RequestInit) => fetch(url, init),
  validateProxyUrlForRequest: async (url: string) => ({ ok: true, url }),
}));

installStreamPolyfills();
const originalFetch = global.fetch;
const site = {
  key: 'cms',
  name: 'CMS',
  api: 'https://example.com/api?token=demo',
};
const item = {
  vod_id: 1,
  vod_name: '龙珠',
  vod_pic: '',
  vod_play_url: '1$https://example.com/1.m3u8',
};
function response(data: unknown) {
  return new Response(JSON.stringify(data));
}

beforeEach(() => {
  clearCmsSearchPreferencesForTests();
  clearSearchCachesForTests();
  jest.clearAllMocks();
  global.fetch = jest.fn();
});
afterEach(() => {
  global.fetch = originalFetch;
  clearSearchCachesForTests();
  jest.restoreAllMocks();
});

it('页缓存命中和等待同一 loader 均不占额外回源槽', async () => {
  setUpstreamSearchConcurrency(1);
  const release = await acquireUpstreamSearchSlot();
  setCachedSearchPage(getSourceCacheKey(site), 'cached', 1, 'ok', [], 1);
  try {
    await expect(searchFromApi(site, 'cached')).resolves.toEqual([]);
    expect(getUpstreamSearchGateStats()).toMatchObject({
      active: 1,
      waiting: 0,
    });
    expect(global.fetch).not.toHaveBeenCalled();
  } finally {
    release();
  }

  let finish!: (response: Response) => void;
  (global.fetch as jest.Mock).mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const first = searchFromApi(site, '龙珠');
  const second = searchFromApi(site, '龙珠');
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(getUpstreamSearchGateStats()).toMatchObject({ active: 1, waiting: 0 });
  finish(response({ list: [item], pagecount: 1 }));
  const [left, right] = await Promise.all([first, second]);
  expect(left).toEqual(right);
  expect(getUpstreamSearchGateStats()).toMatchObject({ active: 0, waiting: 0 });
  setUpstreamSearchConcurrency(12);
});

it('检测、第一页与健康探测使用一致的 URL，分页保留源参数与关键词编码', async () => {
  const query = "Movie A+B!'()*";
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockImplementation(async () =>
    response({
      list: [{ ...item, vod_name: query }],
      pagecount: 2,
    }),
  );
  await validateSourceSearch(site, query, new AbortController().signal);
  await searchFromApi(site, query, { maxSearchPages: 2 });
  await probeSourceSearch(site, query);
  const firstUrl = `https://example.com/api?token=demo&ac=videolist&wd=${encodeURIComponent(query)}`;
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    firstUrl,
    firstUrl,
    `${firstUrl}&pg=2`,
    firstUrl,
  ]);
  const overridden = new URL(
    buildCmsSearchUrl(`${site.api}&pg=9&wd=old&ac=list`, query),
  );
  expect(Object.fromEntries(overridden.searchParams)).toEqual({
    token: 'demo',
    ac: 'videolist',
    wd: query,
  });
});

it.each([
  { code: 1002, list: [] },
  { success: false, list: [item] },
  { list: null },
  { list: [null, { vod_name: '龙珠' }, { vod_id: 2, vod_name: 12 }] },
])('无效载荷写短期失败页缓存且保持 error 健康样本：%j', async (data) => {
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockImplementation(async () => response(data));
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  const cacheKey = getSourceCacheKey(site);
  await expect(
    searchFromApi(site, '龙珠', { reportFailure: true }),
  ).rejects.toBeInstanceOf(SearchSourceUnavailableError);
  expect(getCachedSearchPage(cacheKey, '龙珠', 1)?.status).toBe('invalid');
  await expect(searchFromApi(site, '龙珠')).resolves.toEqual([]);
  await expect(
    searchFromApi(site, '龙珠', { reportFailure: true }),
  ).rejects.toBeInstanceOf(SearchSourceUnavailableError);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
  expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
    'cms',
    'error',
    expect.any(Number),
  );
  clock.mockReturnValue(now + 60_001);
  expect(getCachedSearchPage(cacheKey, '龙珠', 1)).toBeNull();
  expect(peekCachedSearchPage(cacheKey, '龙珠', 1)?.fresh).toBe(false);
  clock.mockReturnValue(now + 120_001);
  expect(peekCachedSearchPage(cacheKey, '龙珠', 1)).toBeNull();
  fetchMock.mockImplementation(async () => response({ list: [item] }));
  expect(await searchFromApi(site, '龙珠')).toHaveLength(1);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it.each([0, '0'])(
  'maccms 无结果的 list: null 且 total 为 %j 按空结果处理',
  async (total) => {
    (global.fetch as jest.Mock).mockImplementation(async () =>
      response({ code: 1, msg: '数据列表', pagecount: 0, total, list: null }),
    );
    await expect(
      searchFromApi(site, '龙珠', { reportFailure: true }),
    ).resolves.toEqual([]);
    expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
      'cms',
      'empty',
      expect.any(Number),
    );
    expect(
      getCachedSearchPage(getSourceCacheKey(site), '龙珠', 1)?.status,
    ).toBe('ok');
    await expect(
      validateSourceSearch(site, '龙珠', new AbortController().signal),
    ).resolves.toBe('no_results');
  },
);

it('混合有效和脏条目时只保留有效条目，检测与搜索均成功', async () => {
  (global.fetch as jest.Mock).mockImplementation(async () =>
    response({
      code: '200',
      list: [
        null,
        [],
        42,
        { vod_name: '龙珠' },
        { ...item, vod_id: null },
        item,
      ],
    }),
  );
  expect(
    await validateSourceSearch(site, '龙珠', new AbortController().signal),
  ).toBe('valid');
  expect(await searchFromApi(site, '龙珠')).toEqual([
    expect.objectContaining({ id: '1', title: '龙珠' }),
  ]);
  expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
    'cms',
    'ok',
    expect.any(Number),
  );
});

it('普通 CMS 搜索与后台检测保留完整季数', async () => {
  (global.fetch as jest.Mock).mockImplementation(async () =>
    response({ list: [], total: 0 }),
  );
  await searchFromApi(site, '庆余年第二季');
  await validateSourceSearch(
    site,
    '庆余年第二季',
    new AbortController().signal,
  );
  expect(
    (global.fetch as jest.Mock).mock.calls.map(([url]) =>
      new URL(url).searchParams.get('wd'),
    ),
  ).toEqual(['庆余年第二季', '庆余年第二季']);
});

it('原词按页数搜索，补查最多第一页，补查结果使用独立缓存', async () => {
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockImplementation(async (url: string) =>
    response({
      list:
        new URL(url).searchParams.get('wd') === '龙珠'
          ? [{ ...item, vod_name: '龙珠' }]
          : [],
      pagecount: 5,
    }),
  );
  const results = await searchFromApi(site, '龍珠', { maxSearchPages: 3 });
  expect(results.map((result) => result.title)).toEqual(['龙珠']);
  expect(
    fetchMock.mock.calls.map(([url]) => {
      const params = new URL(url).searchParams;
      return [params.get('wd'), params.get('pg')];
    }),
  ).toEqual([
    ['龍珠', null],
    ['龍珠', '2'],
    ['龍珠', '3'],
    ['龙珠', null],
  ]);
  expect(getCachedSearchPage(getSourceCacheKey(site), '龍珠', 1)?.data).toEqual(
    [],
  );
  expect(
    getCachedSearchPage(getSourceCacheKey(site), '龙珠', 1)?.data,
  ).toHaveLength(1);
  expect(await searchFromApi(site, '龍珠', { maxSearchPages: 3 })).toEqual(
    results,
  );
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it('默认子串命中保留龍珠超，精确判定继续补查简体龙珠', async () => {
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockImplementation(async (url: string) =>
    response({
      list: [
        {
          ...item,
          vod_name:
            new URL(url).searchParams.get('wd') === '龍珠' ? '龍珠超' : '龙珠',
        },
      ],
    }),
  );
  expect((await searchFromApi(site, '龍珠'))[0].title).toBe('龍珠超');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(
    (
      await searchFromApi(site, '龍珠', {
        isMatch: (result) => simplifySearchText(result.title) === '龙珠',
      })
    )[0].title,
  ).toBe('龙珠');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
