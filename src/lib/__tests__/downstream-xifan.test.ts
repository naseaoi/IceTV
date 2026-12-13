import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import type { ApiSite } from '@/lib/config';
import { getDetailFromApi, searchFirstPageFromApi } from '@/lib/downstream';
import { NoPlayableEpisodesError } from '@/lib/downstream-sources/shared';
import {
  isXifanSource,
  resolveXifanEpisodeUrlByPath,
  searchFromXifan,
} from '@/lib/downstream-sources/xifan';
import { parseLazyEpisodeUrl } from '@/lib/lazy-episodes';

jest.mock('@/lib/config', () => ({
  API_CONFIG: { search: { headers: {} }, detail: { headers: {} } },
  getConfigForRead: jest.fn().mockResolvedValue({
    SiteConfig: require('@/lib/runtime-params').DEFAULT_RUNTIME_PARAMS,
  }),
}));
jest.mock('@/lib/url-guard', () => ({
  validateProxyUrlForRequest: async (url: string) => ({ ok: true, url }),
}));

installStreamPolyfills();
const originalFetch = global.fetch;
const site: ApiSite = {
  key: 'xifan',
  name: '稀饭动漫',
  api: 'https://next.xifanacg.com',
};
const anime = {
  id: 26,
  title: '葬送的芙莉莲',
  cover_url: 'https://img.example/26.jpg',
  release_year: 2023,
  is_finished: true,
};
const episode = { id: 329, kind: 'main', episode_number: 1, title: '冒险结束' };
const lazyPath = '/anime/26/episode/329/source/2';

function response(data: unknown) {
  return new Response(JSON.stringify(data));
}

beforeEach(() => {
  global.fetch = jest.fn();
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
  jest.clearAllMocks();
});

it('非 2xx 响应取消正文并保留 HTTP 状态码', async () => {
  const cancel = jest.fn().mockResolvedValue(undefined);
  (global.fetch as jest.Mock).mockResolvedValue({
    ok: false,
    status: 503,
    body: { cancel },
  });
  await expect(searchFromXifan(site, '葬送')).rejects.toThrow(
    '稀饭请求失败 (503)',
  );
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('请求超时给出明确原因', async () => {
  jest.useFakeTimers();
  (global.fetch as jest.Mock).mockImplementation(
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason),
        );
      }),
  );
  const assertion = expect(searchFromXifan(site, '葬送')).rejects.toThrow(
    '稀饭请求超时',
  );
  jest.advanceTimersByTime(10000);
  await assertion;
});

it('网络异常在统一文案中保留原有类型与 cause', async () => {
  const error = Object.assign(new TypeError('fetch failed'), {
    cause: { code: 'ECONNRESET' },
  });
  (global.fetch as jest.Mock).mockRejectedValue(error);
  await expect(searchFromXifan(site, '葬送')).rejects.toMatchObject({
    message: '稀饭请求失败 (TypeError:ECONNRESET)',
    cause: error,
  });
});

it('父级先取消后清理超过超时时间，仍保留取消错误', async () => {
  jest.useFakeTimers();
  const controller = new AbortController();
  const reason = new DOMException('parent cancelled', 'AbortError');
  (global.fetch as jest.Mock).mockImplementation(
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          setTimeout(() => reject(reason), 11000);
        });
      }),
  );
  const assertion = expect(
    searchFromXifan(site, '葬送', controller.signal),
  ).rejects.toBe(reason);
  controller.abort(reason);
  jest.advanceTimersByTime(11000);
  await assertion;
});

it('通过统一搜索入口读取游客 API 并区分空结果与错误响应', async () => {
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockResolvedValueOnce(response([anime]));
  const results = await searchFirstPageFromApi(site, '葬送');
  expect(results).toEqual([
    expect.objectContaining({
      id: '26',
      title: anime.title,
      year: '2023',
      episodes: [],
      series_status: 'ended',
    }),
  ]);
  expect(fetchMock).toHaveBeenCalledWith(
    'https://api.xifanacg.com/rest/v1/rpc/search_animes',
    expect.objectContaining({
      method: 'POST',
      retrySafeReadOnlyBody: true,
      body: JSON.stringify({
        search_term: '葬送',
        page_number: 1,
        items_per_page: 24,
      }),
    }),
  );
  fetchMock.mockResolvedValueOnce(response([]));
  await expect(searchFromXifan(site, '不存在')).resolves.toEqual([]);
  fetchMock.mockResolvedValueOnce(response({ error: 'unavailable' }));
  await expect(searchFromXifan(site, '不存在')).rejects.toThrow('搜索响应无效');
  expect(
    isXifanSource({ ...site, api: 'https://next.xifanacg.com.attacker.test' }),
  ).toBe(false);
});

it('详情优先备用线路并生成带集号的懒地址，不提前取播放地址', async () => {
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockResolvedValueOnce(
    response({
      anime,
      sources: [
        { id: 1, code: 'AL', episodes: [episode] },
        { id: 4, code: 'xfxf1', episodes: [episode] },
        { id: 5, code: 'xfy2', episodes: [episode, { ...episode, id: 999 }] },
        { id: 2, code: 'CS', episodes: [episode] },
      ],
    }),
  );
  const detail = await getDetailFromApi(site, '26');
  expect(detail.episodes).toEqual([`icetv-lazy://xifan${lazyPath}`]);
  expect(detail.episodes_titles).toEqual(['第1集']);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    'https://api.xifanacg.com/rest/v1/rpc/get_anime_detail',
    expect.objectContaining({ retrySafeReadOnlyBody: true }),
  );
  expect(parseLazyEpisodeUrl(detail.episodes[0])).toEqual({
    kind: 'xifan',
    path: lazyPath,
  });
  expect(parseLazyEpisodeUrl(`${detail.episodes[0]}/../5`)).toBeNull();
});

it.each(
  [[], [{ id: 2, code: 'CS', episodes: [] }]].map((sources) => [sources]),
)('没有可用备用剧集时使用旧番主线 %j', async (otherSources) => {
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockResolvedValueOnce(
    response({
      anime,
      sources: [
        { id: 1, code: 'AL', episodes: [episode] },
        { id: 4, code: 'xfxf1', episodes: [episode] },
        ...otherSources,
        { id: 5, code: 'xfy2', episodes: [episode] },
      ],
    }),
  );
  const detail = await getDetailFromApi(site, '26');
  expect(detail.episodes).toEqual([
    'icetv-lazy://xifan/anime/26/episode/329/source/5',
  ]);
  expect(detail.episodes_titles).toEqual(['第1集']);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each(
  [
    [],
    [{ id: 1, code: 'AL', episodes: [] }],
    [{ id: 2, code: 'AL', episodes: [episode] }],
    [{ id: 2, code: 'CS', episodes: [] }],
    [{ id: 5, code: 'xfy2', episodes: [] }],
    [{ id: 5, code: 'CS', episodes: [episode] }],
  ].map((sources) => [sources]),
)('没有受支持线路的剧集时返回明确错误 %j', async (sources) => {
  (global.fetch as jest.Mock).mockResolvedValueOnce(
    response({ anime, sources }),
  );
  const detail = getDetailFromApi(site, '26');
  await expect(detail).rejects.toThrow(NoPlayableEpisodesError);
  await expect(detail).rejects.toThrow('稀饭暂无可用线路的剧集');
});

it.each([
  { anime: { ...anime, id: 27 }, sources: [] },
  { anime, sources: [{}] },
  { anime, sources: [{ id: 2, code: 'CS', episodes: null }] },
  { anime, sources: [{ id: 2, code: 'CS', episodes: [{}] }] },
  { anime, sources: [{ id: 2, code: '', episodes: [] }] },
  { anime, sources: [{ id: [], code: 'AL', episodes: [] }] },
])('作品编号错配或线路、剧集结构异常时报告上游错误 %#', async (data) => {
  (global.fetch as jest.Mock).mockResolvedValueOnce(response(data));
  const result = getDetailFromApi(site, '26');
  await expect(result).rejects.toThrow('稀饭');
  await expect(result).rejects.not.toBeInstanceOf(NoPlayableEpisodesError);
});

it('仅新番主线有剧集时生成该线路的懒地址', async () => {
  (global.fetch as jest.Mock).mockResolvedValueOnce(
    response({
      anime,
      sources: [
        { id: 1, code: 'AL', episodes: [episode] },
        { id: 2, code: 'CS', episodes: [] },
        { id: 5, code: 'xfy2', episodes: [] },
        { id: 4, code: 'xfxf1', episodes: [episode] },
      ],
    }),
  );
  const detail = await getDetailFromApi(site, '26');
  expect(detail.episodes).toEqual([
    'icetv-lazy://xifan/anime/26/episode/329/source/4',
  ]);
  expect(detail.episodes_titles).toEqual(['第1集']);
});

it.each([false, true])(
  '前三条线路均无剧集时才用 AL 兜底（保留空线路=%s）',
  async (includeEmpty) => {
    (global.fetch as jest.Mock).mockResolvedValueOnce(
      response({
        anime,
        sources: [
          { id: 1, code: 'AL', episodes: [episode] },
          ...(includeEmpty
            ? [
                { id: 2, code: 'CS', episodes: [] },
                { id: 5, code: 'xfy2', episodes: [] },
                { id: 4, code: 'xfxf1', episodes: [] },
              ]
            : []),
        ],
      }),
    );
    const detail = await getDetailFromApi(site, '26');
    expect(detail.episodes).toEqual([
      'icetv-lazy://xifan/anime/26/episode/329/source/1',
    ]);
    expect(detail.episodes_titles).toEqual(['第1集']);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  },
);

it('解析选择同一备用线路，拒绝上游自动回落到主线的地址', async () => {
  const fetchMock = global.fetch as jest.Mock;
  const primary = {
    source_id: 5,
    source_code: 'xfy2',
    url: 'https://main.example/1.mp4',
  };
  const backup = {
    source_id: 2,
    source_code: 'CS',
    url: 'https://dl.playxf.top/1.m3u8',
  };
  fetchMock.mockResolvedValueOnce(
    response({ ok: true, url: primary.url, candidates: [primary, backup] }),
  );
  await expect(resolveXifanEpisodeUrlByPath(site, lazyPath)).resolves.toBe(
    backup.url,
  );
  expect(fetchMock).toHaveBeenCalledWith(
    'https://api.xifanacg.com/functions/v1/issue-web-playback',
    expect.objectContaining({
      retrySafeReadOnlyBody: true,
      body: JSON.stringify({
        action: 'fallback',
        episode_id: 329,
        source_id: 2,
      }),
    }),
  );
  fetchMock.mockResolvedValueOnce(
    response({ ok: true, url: primary.url, candidates: [primary] }),
  );
  await expect(resolveXifanEpisodeUrlByPath(site, lazyPath)).rejects.toThrow(
    '所选线路的播放地址不可用',
  );
  const count = fetchMock.mock.calls.length;
  await expect(
    resolveXifanEpisodeUrlByPath(
      site,
      '/anime/26/episode/329/source/2?source=5',
    ),
  ).rejects.toThrow('无效的稀饭集数地址');
  expect(fetchMock).toHaveBeenCalledTimes(count);
});

it.each([
  [5, 'xfy2'],
  [4, 'xfxf1'],
  [1, 'AL'],
])(
  '解析签名线路 %s/%s 时保留签名，只接受编号与代码一致的候选',
  async (sourceId, sourceCode) => {
    const fetchMock = global.fetch as jest.Mock;
    const path = `/anime/26/episode/329/source/${sourceId}`;
    const primary = {
      source_id: sourceId,
      source_code: sourceCode,
      url: `https://play.xfvod.pro:8088/1.mp4?sign=example&t=${Math.floor(Date.now() / 1000) + 3600}`,
    };
    const backup = {
      source_id: 2,
      source_code: 'CS',
      url: 'https://dl.playxf.top/1.m3u8',
    };
    fetchMock.mockResolvedValueOnce(
      response({ ok: true, url: backup.url, candidates: [backup, primary] }),
    );
    await expect(resolveXifanEpisodeUrlByPath(site, path)).resolves.toBe(
      primary.url,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.xifanacg.com/functions/v1/issue-web-playback',
      expect.objectContaining({
        body: JSON.stringify({
          action: 'fallback',
          episode_id: 329,
          source_id: sourceId,
        }),
      }),
    );
    for (const candidate of [
      backup,
      { ...primary, source_id: 2 },
      { ...primary, source_code: 'CS' },
      { ...primary, source_code: sourceCode === 'xfy2' ? 'xfxf1' : 'xfy2' },
    ]) {
      fetchMock.mockResolvedValueOnce(
        response({ ok: true, url: primary.url, candidates: [candidate] }),
      );
      await expect(resolveXifanEpisodeUrlByPath(site, path)).rejects.toThrow(
        '所选线路的播放地址不可用',
      );
    }
  },
);

it.each([
  [5, 'xfy2', -60],
  [5, 'xfy2', 20],
  [1, 'AL', -60],
  [1, 'AL', 20],
])(
  '拒绝线路 %s/%s 已过期或剩余 %s 秒的地址',
  async (sourceId, sourceCode, remaining) => {
    (global.fetch as jest.Mock).mockResolvedValueOnce(
      response({
        ok: true,
        candidates: [
          {
            source_id: sourceId,
            source_code: sourceCode,
            url: `https://play.xfvod.pro:8088/1.mp4?sign=example&t=${Math.floor(Date.now() / 1000) + Number(remaining)}`,
          },
        ],
      }),
    );
    await expect(
      resolveXifanEpisodeUrlByPath(
        site,
        `/anime/26/episode/329/source/${sourceId}`,
      ),
    ).rejects.toThrow('播放地址即将过期');
  },
);

it('未接入的线路在回源前被拒绝', async () => {
  await expect(
    resolveXifanEpisodeUrlByPath(site, '/anime/26/episode/329/source/99'),
  ).rejects.toThrow('无效的稀饭播放线路');
  expect(global.fetch).not.toHaveBeenCalled();
});

it.each([
  null,
  { ...anime, id: 0 },
  { ...anime, id: { toString: 1 } },
  { ...anime, id: '9007199254740992' },
  { ...anime, title: '  ' },
])('搜索跳过脏条目 %j，全脏结果与详情保持失败', async (invalid) => {
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockResolvedValueOnce(response([invalid, anime]));
  expect(await searchFromXifan(site, '葬送')).toEqual([
    expect.objectContaining({ id: '26', title: anime.title }),
  ]);
  fetchMock.mockResolvedValueOnce(response([invalid]));
  await expect(searchFromXifan(site, '葬送')).rejects.toThrow('搜索响应无效');
  fetchMock.mockResolvedValueOnce(response({ anime: invalid, sources: [] }));
  await expect(getDetailFromApi(site, '26')).rejects.toThrow('详情响应无效');
});

it.each([
  '/anime/0/episode/329/source/2',
  '/anime/26/episode/329/source/02',
  '/anime/9007199254740992/episode/329/source/2',
  '/anime/26/episode/9007199254740992/source/2',
  '/anime/26/episode/329/source/9007199254740992',
  '/anime/26/episode/329/source/2/../5',
])('无效路径 %s 在请求前被拒绝', async (path) => {
  await expect(resolveXifanEpisodeUrlByPath(site, path)).rejects.toThrow(
    '无效的稀饭集数地址',
  );
  expect(global.fetch).not.toHaveBeenCalled();
});
