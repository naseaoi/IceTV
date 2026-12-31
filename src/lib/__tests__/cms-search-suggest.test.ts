/** @jest-environment node */

import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import { validateSourceSearch } from '@/features/admin/lib/source-search-validation.server';
import {
  clearCmsSearchPreferencesForTests,
  loadCmsSearchPage,
} from '@/lib/cms-search-page.server';
import { getAvailableApiSites } from '@/lib/config';
import { getCachedDetail } from '@/lib/detail-cache';
import { probeSourceSearch, searchFromApi } from '@/lib/downstream';
import { resolvePlayableSourceForUser } from '@/lib/quick-search.server';
import {
  clearSearchCachesForTests,
  getCachedSearchPage,
  getUpstreamSearchGateStats,
} from '@/lib/search-cache';
import { SearchSourceUnavailableError } from '@/lib/search-source-error';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import { getSourceCacheKey } from '@/lib/source-cache-key';
import { recordSourceSearchOutcome } from '@/lib/source-health.server';
import { fetchUpstream } from '@/lib/upstream-fetch.server';

jest.mock('@/lib/config', () => ({
  API_CONFIG: { search: { headers: {} }, detail: { headers: {} } },
  getAvailableApiSites: jest.fn(),
  getConfigForRead: async () => ({
    SiteConfig: { SearchRequestTimeoutSeconds: 8 },
    SourceConfig: [],
  }),
}));
jest.mock('@/lib/detail-cache', () => ({ getCachedDetail: jest.fn() }));
jest.mock('@/lib/source-health.server', () => ({
  recordSourceSearchOutcome: jest.fn(),
  getSourceHealthTiers: async () => new Map(),
}));
jest.mock('@/lib/upstream-fetch.server', () => ({ fetchUpstream: jest.fn() }));

installStreamPolyfills();
const request = fetchUpstream as jest.Mock;
const site = {
  key: 'cms',
  name: 'CMS',
  api: 'https://api.example/api?token=keep&wd=old&pg=3',
};
const item = {
  vod_id: 1,
  vod_name: '龙珠',
  vod_year: '2026',
  vod_pic: 'https://img.example/a.jpg',
  vod_play_url: '正片$https://cdn.example/1.m3u8',
};
const hit = { id: 1, name: '龍珠' };
const json = (data: unknown) => new Response(JSON.stringify(data));
const suggest = (list: unknown[]) => json({ code: 1, total: 0, list });
const disabled = () => json({ code: 1002, list: [] });
const forbidden = () => new Response('', { status: 403 });
const polluted = () =>
  json({
    total: '10000',
    list: [{ ...item, vod_name: '其他' }],
    pagecount: 500,
  });
const load = () =>
  loadCmsSearchPage(site, '龙珠', 1, new AbortController().signal);

beforeEach(() => {
  jest.clearAllMocks();
  request.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  clearCmsSearchPreferencesForTests();
  clearSearchCachesForTests();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it.each([
  ['文本', () => new Response('暂不支持搜索')],
  ['业务错误', disabled],
  ['403', forbidden],
  ['全库污染', polluted],
] as const)('%s 走单页兜底、只采样一次并复用页缓存', async (_, first) => {
  request
    .mockResolvedValueOnce(first())
    .mockResolvedValueOnce(suggest([hit]))
    .mockImplementationOnce(async () => {
      expect(getUpstreamSearchGateStats().active).toBe(1);
      return json({ list: [item], pagecount: 9 });
    });
  const result = await searchFromApi(site, '龙珠', {
    maxSearchPages: 3,
    reportFailure: true,
  });
  expect(result).toEqual([
    expect.objectContaining({
      id: '1',
      episodes: ['https://cdn.example/1.m3u8'],
    }),
  ]);
  expect(await searchFromApi(site, '龙珠')).toEqual(result);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[1][0]).toBe(
    `https://api.example/index.php/ajax/suggest?mid=1&limit=100&wd=${encodeURIComponent('龙珠')}`,
  );
  expect(
    Object.fromEntries(new URL(request.mock.calls[2][0]).searchParams),
  ).toEqual({ token: 'keep', ac: 'detail', ids: '1' });
  expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
  expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
    'cms',
    'ok',
    expect.any(Number),
  );
  expect(console.warn).not.toHaveBeenCalled();
});

it.each([429, 500, 503, 404])(
  'HTTP %i 保持原失败且只请求一次',
  async (status) => {
    request.mockResolvedValueOnce(new Response('', { status }));
    await expect(load()).resolves.toEqual({ failed: true, status });
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it.each([
  new TypeError('network'),
  new Error('timeout'),
  new ResourceLimitError(),
])('直接透传 %p', async (error) => {
  request.mockRejectedValueOnce(error);
  await expect(load()).rejects.toBe(error);
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  [1000, '别名'],
  [128000, '龍珠超'],
] as const)('正常搜索 total=%i，标题 %s', async (total, vod_name) => {
  request.mockResolvedValueOnce(
    json({ total, list: [{ ...item, vod_name }], pagecount: 5 }),
  );
  await expect(load()).resolves.toMatchObject({
    pageCount: 5,
    results: [{ title: vod_name }],
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it('按归一化标题稳定排序、去重后只取前 20 条，按建议顺序还原并过滤无剧集项', async () => {
  const others = Array.from({ length: 25 }, (_, i) => ({
    id: i + 5,
    name: '其他',
  }));
  const list = [
    null,
    { id: '1,3', name: '龙珠' },
    ...others,
    { id: '4', name: '新龙珠' },
    { id: 3, name: '龙珠超' },
    { id: 2, name: '龙珠传' },
    hit,
    hit,
  ];
  const ids = [1, 3, 2, 4, ...others.slice(0, 16).map(({ id }) => id)];
  request
    .mockResolvedValueOnce(disabled())
    .mockResolvedValueOnce(suggest(list))
    .mockResolvedValueOnce(
      json({
        list: [...ids, 99].reverse().map((id) => ({
          ...item,
          vod_id: id,
          vod_play_url: id === 3 ? '' : item.vod_play_url,
        })),
      }),
    );
  const result = await load();
  expect(new URL(request.mock.calls[2][0]).searchParams.get('ids')).toBe(
    ids.join(','),
  );
  expect(result).toMatchObject({
    results: ids.filter((id) => id !== 3).map((id) => ({ id: String(id) })),
  });
  expect(request).toHaveBeenCalledTimes(3);
});

it('后台检测回退到官网，探测直接复用官网入口，一小时后普通搜索恢复', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
  const configured = { ...site, detail: 'https://www.example/index.php' };
  request
    .mockResolvedValueOnce(forbidden())
    .mockResolvedValueOnce(forbidden())
    .mockResolvedValueOnce(suggest([hit]))
    .mockResolvedValueOnce(json({ list: [item] }))
    .mockResolvedValueOnce(suggest([]))
    .mockResolvedValueOnce(json({ list: [item] }));
  await expect(
    validateSourceSearch(configured, '龙珠', new AbortController().signal),
  ).resolves.toBe('valid');
  expect(new URL(request.mock.calls[3][0]).origin).toBe('https://api.example');
  clock.mockReturnValue(3_599_999);
  await probeSourceSearch(configured, '空');
  expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
    'cms',
    'empty',
    expect.any(Number),
  );
  clock.mockReturnValue(3_600_001);
  await probeSourceSearch(configured, '龙珠');
  expect(request.mock.calls.map(([url]) => new URL(url).hostname)).toEqual([
    'api.example',
    'api.example',
    'www.example',
    'api.example',
    'www.example',
    'api.example',
  ]);
  expect(request.mock.calls[5][0]).toContain('ac=videolist');
});

it('记忆入口失败时清除，下次重试普通搜索', async () => {
  request
    .mockResolvedValueOnce(forbidden())
    .mockResolvedValueOnce(suggest([]))
    .mockResolvedValueOnce(forbidden())
    .mockResolvedValueOnce(json({ list: [item] }));
  await expect(load()).resolves.toMatchObject({ results: [] });
  await expect(load()).resolves.toEqual({ failed: true, status: 403 });
  await expect(load()).resolves.toMatchObject({ results: [{ id: '1' }] });
  expect(request.mock.calls[3][0]).toContain('ac=videolist');
});

it('明确缺少建议接口时十分钟内只查普通搜索', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
  request
    .mockResolvedValueOnce(disabled())
    .mockResolvedValueOnce(new Response('', { status: 404 }))
    .mockResolvedValueOnce(disabled())
    .mockResolvedValueOnce(disabled())
    .mockResolvedValueOnce(suggest([]));
  await expect(load()).resolves.toEqual({ failed: true });
  clock.mockReturnValue(599_999);
  await expect(load()).resolves.toEqual({ failed: true });
  expect(request).toHaveBeenCalledTimes(3);
  clock.mockReturnValue(600_001);
  await expect(load()).resolves.toMatchObject({ results: [] });
  expect(request).toHaveBeenCalledTimes(5);
});

it.each([
  [forbidden, 'forbidden'],
  [polluted, 'invalid'],
  [disabled, 'invalid'],
] as const)(
  '详情错配保留原失败 %p，缓存 %s 且不负缓存接口',
  async (first, status) => {
    request
      .mockResolvedValueOnce(first())
      .mockResolvedValueOnce(suggest([hit]))
      .mockResolvedValueOnce(json({ list: [{ ...item, vod_id: 2 }] }))
      .mockResolvedValueOnce(disabled())
      .mockResolvedValueOnce(suggest([]));
    await expect(
      searchFromApi(site, '龙珠', { reportFailure: true }),
    ).rejects.toBeInstanceOf(SearchSourceUnavailableError);
    expect(
      getCachedSearchPage(getSourceCacheKey(site), '龙珠', 1)?.status,
    ).toBe(status);
    expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
    expect(recordSourceSearchOutcome).toHaveBeenCalledWith(
      'cms',
      'error',
      expect.any(Number),
    );
    expect(JSON.stringify(jest.mocked(console.warn).mock.calls)).not.toMatch(
      /龙珠|api\.example/,
    );
    await expect(load()).resolves.toMatchObject({ results: [] });
  },
);

it('匹配详情全部无剧集属于空结果', async () => {
  request
    .mockResolvedValueOnce(disabled())
    .mockResolvedValueOnce(suggest([hit]))
    .mockResolvedValueOnce(json({ list: [{ ...item, vod_play_url: '' }] }));
  await expect(load()).resolves.toMatchObject({ results: [], hasItems: false });
});

it('兜底遇资源限额直接透传，不计样本', async () => {
  const error = new ResourceLimitError();
  request.mockResolvedValueOnce(disabled()).mockRejectedValueOnce(error);
  await expect(
    searchFromApi({ ...site, detail: 'https://www.example' }, '龙珠'),
  ).rejects.toBe(error);
  expect(request).toHaveBeenCalledTimes(2);
  expect(recordSourceSearchOutcome).not.toHaveBeenCalled();
});

it.each(['timeout', 'cancel'])(
  '普通、建议与详情共用首页预算：%s',
  async (mode) => {
    jest.useFakeTimers();
    const parent = new AbortController();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    request
      .mockImplementationOnce(async () => {
        jest.advanceTimersByTime(4000);
        return new Response(null, { status: 403 });
      })
      .mockImplementationOnce(async () => {
        jest.advanceTimersByTime(3000);
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  JSON.stringify({ code: 1, list: [hit] }),
                ),
              );
              controller.close();
            },
          }),
        );
      })
      .mockImplementationOnce(
        (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
            started();
          }),
      );
    const pending = probeSourceSearch(site, '龙珠', parent.signal);
    await ready;
    jest.advanceTimersByTime(999);
    expect(request.mock.calls[2][1].signal.aborted).toBe(false);
    const reason = new Error('cancel');
    if (mode === 'cancel') parent.abort(reason);
    else jest.advanceTimersByTime(1);
    await pending;
    const signal = request.mock.calls[2][1].signal;
    expect(signal.aborted).toBe(true);
    if (mode === 'cancel') {
      expect(signal.reason).toBe(reason);
      expect(recordSourceSearchOutcome).not.toHaveBeenCalled();
    } else {
      expect(
        getCachedSearchPage(getSourceCacheKey(site), '龙珠', 1)?.status,
      ).toBe('timeout');
      expect(recordSourceSearchOutcome).toHaveBeenCalledTimes(1);
    }
  },
);

it.each(['电影', 1])(
  'quick 直接采用批量详情中的完整候选，后台仍补取详情（分类 %p）',
  async (type_name) => {
    jest.mocked(getAvailableApiSites).mockResolvedValue([site]);
    jest
      .mocked(getCachedDetail)
      .mockResolvedValue({ desc: '完整详情', episodes: ['other'] } as Awaited<
        ReturnType<typeof getCachedDetail>
      >);
    request
      .mockResolvedValueOnce(disabled())
      .mockResolvedValueOnce(suggest([hit]))
      .mockResolvedValueOnce(json({ list: [{ ...item, type_name }] }));
    const result = await resolvePlayableSourceForUser({
      user: { username: 'user', role: 'user', isOwner: false },
      query: '龙珠',
      year: '2026',
    });
    expect(result.detail?.episodes).toEqual(['https://cdn.example/1.m3u8']);
    expect(getCachedDetail).toHaveBeenCalledTimes(1);
  },
);

it.each(['普通搜索', '批量详情'])(
  '%s 的脏字段不影响可播条目与后台检测',
  async (stage) => {
    const data = () =>
      json({
        list: [
          { ...item, vod_id: 2, vod_play_url: [] },
          { ...item, vod_year: 2026, vod_content: {}, vod_pic: false },
        ],
      });
    if (stage === '批量详情') {
      request
        .mockResolvedValueOnce(disabled())
        .mockResolvedValueOnce(suggest([hit, { ...hit, id: 2 }]))
        .mockResolvedValueOnce(data())
        .mockResolvedValueOnce(suggest([hit]));
    }
    request.mockImplementation(async () => data());
    await expect(
      validateSourceSearch(site, '龙珠', new AbortController().signal),
    ).resolves.toBe('valid');
    await expect(load()).resolves.toMatchObject({
      results: [{ id: '1', year: '2026', desc: '', poster: '' }],
    });
  },
);

it.each(['普通搜索', '搜索建议', '批量详情'])(
  '%s 收尾时取消探测，不写页缓存与入口记忆',
  async (stage) => {
    const parent = new AbortController();
    if (stage !== '普通搜索') request.mockResolvedValueOnce(disabled());
    if (stage === '批量详情') request.mockResolvedValueOnce(suggest([hit]));
    request.mockImplementationOnce(async () => {
      parent.abort(new Error('cancel'));
      return stage === '搜索建议' ? disabled() : json({ list: [item] });
    });
    await probeSourceSearch(site, '龙珠', parent.signal);
    expect(recordSourceSearchOutcome).not.toHaveBeenCalled();
    expect(getCachedSearchPage(getSourceCacheKey(site), '龙珠', 1)).toBeNull();
    request
      .mockResolvedValueOnce(disabled())
      .mockResolvedValueOnce(suggest([]));
    await expect(load()).resolves.toMatchObject({ results: [] });
  },
);
