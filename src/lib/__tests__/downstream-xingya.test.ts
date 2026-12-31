/** @jest-environment node */

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import type { ApiSite } from '@/lib/config';
import { parseLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { validateProxyUrlForRequest } from '@/lib/url-guard';

jest.mock('@/lib/url-guard', () => ({
  validateProxyUrlForRequest: jest.fn(async (url: string) => ({
    ok: true,
    url,
  })),
}));

installCryptoPolyfill();
installStreamPolyfills();
const originalFetch = global.fetch;
const site: ApiSite = {
  key: 'custom-xingya',
  name: '星芽短剧',
  api: 'https://app.whjzjx.cn',
};
const loginUrl = 'https://u.shytkjgs.com/user/v1/account/login';
const drama = {
  id: 546,
  title: ' 回到古代当总裁  ',
  cover_url: 'https://qiniu.rongjuwh.cn/cover',
  introduction: '看我如何运用现代知识驰骋古代商场，成为第一富翁！',
  total: 2,
  classes: ['古装', '穿越', '历史'],
};
const lazyPath = '/drama/546/episode/103740';
const mediaUrl = `http://qcapp.xingya.com.cn/wz_mp40708fuweng1.mp4?sign=0123456789abcdef0123456789abcdef&t=${(Math.floor(Date.now() / 1000) + 48 * 3600).toString(16)}`;
const episode = {
  id: 103740,
  parent_id: 546,
  num: 1,
  son_title: '回到古代当富翁',
  son_video_url: mediaUrl,
};
const detail = {
  ...drama,
  class_two: [{ class_name: '古装' }],
  theaters: [{ ...episode, id: 103741, num: 2 }, episode],
};
let adapter: typeof import('@/lib/downstream-sources/xingya');
let NoPlayableEpisodesError: typeof import('@/lib/downstream-sources/shared').NoPlayableEpisodesError;
let fetchMock: jest.Mock;

function response(data: unknown) {
  return new Response(JSON.stringify(data));
}
function jwt(seconds = 15 * 24 * 3600, key = 'fake') {
  return `fake.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds, key })).toString('base64url')}.signature`;
}
function loginResponse(token = jwt()) {
  return response({ code: 'ok', data: { token } });
}
function searchResponse(entries: unknown[] = [drama]) {
  return response({
    code: 'ok',
    data: {
      theater: {
        search_data: entries,
        recommend_data: [drama],
        similar_data: [drama],
      },
    },
  });
}
function detailResponse(data: unknown = detail) {
  return response({ code: 'ok', data });
}
function unauthorized() {
  return response({ code: 'Unauthorized', data: null, msg: '令牌无效' });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  jest.isolateModules(() => {
    adapter = require('@/lib/downstream-sources/xingya');
    NoPlayableEpisodesError =
      require('@/lib/downstream-sources/shared').NoPlayableEpisodesError;
  });
  fetchMock = jest.fn();
  global.fetch = fetchMock;
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

it('首次匿名登录后复用 token，固定设备且鉴权不加 Bearer', async () => {
  const token = jwt();
  fetchMock
    .mockResolvedValueOnce(loginResponse(token))
    .mockImplementation(async () => searchResponse());
  const results = await adapter.searchFromXingya(site, '总裁');
  await adapter.searchFromXingya(site, '古代');
  expect(results).toEqual([
    expect.objectContaining({
      id: '546',
      title: '回到古代当总裁',
      poster: drama.cover_url,
      desc: drama.introduction,
      class: '古装,穿越,历史',
      type_name: '短剧',
      year: 'unknown',
      source: site.key,
      source_name: site.name,
      episodes: [],
      episodes_titles: [],
    }),
  ]);
  expect(results[0]).not.toHaveProperty('series_status');
  expect(JSON.stringify(results)).not.toContain(token);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe(loginUrl);
  expect(init.method).toBe('POST');
  expect(init.headers).toMatchObject({
    'Content-Type': 'application/x-www-form-urlencoded',
    'x-app-id': '7',
    platform: '1',
    'User-Agent': 'okhttp/4.10.0',
  });
  expect(init.headers.device_id).toMatch(/^[a-f0-9]{32}$/);
  expect(init.headers.uuid).toMatch(/^randomUUID_/);
  expect(new URLSearchParams(init.body).get('device')).toBe(
    init.headers.device_id,
  );
  expect(new URLSearchParams(init.body).get('install_first_open')).toBe(
    'false',
  );
  for (const [, request] of fetchMock.mock.calls.slice(1)) {
    expect(request.headers.authorization).toBe(token);
    expect(request.headers.device_id).toBe(init.headers.device_id);
  }
  expect(fetchMock.mock.calls[1][1].body).toBe(
    JSON.stringify({ text: '总裁' }),
  );
});

it('并发冷启动只登录一次，单个消费者取消保留其他消费者登录', async () => {
  const login = deferred<Response>();
  fetchMock
    .mockReturnValueOnce(login.promise)
    .mockImplementation(async () => searchResponse());
  const parent = new AbortController();
  const first = adapter.searchFromXingya(site, '总裁', parent.signal);
  const second = adapter.searchFromXingya(site, '古代');
  const reason = new Error('consumer cancelled');
  const assertion = expect(first).rejects.toBe(reason);
  parent.abort(reason);
  await assertion;
  expect(fetchMock).toHaveBeenCalledTimes(1);
  login.resolve(loginResponse());
  expect(await second).toHaveLength(1);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('JWT 临近到期五分钟时重登，设备 ID 保持不变', async () => {
  jest.useFakeTimers('legacy');
  fetchMock
    .mockResolvedValueOnce(loginResponse(jwt(360)))
    .mockResolvedValueOnce(searchResponse());
  await adapter.searchFromXingya(site, '总裁');
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
  fetchMock
    .mockResolvedValueOnce(loginResponse())
    .mockResolvedValueOnce(searchResponse());
  await adapter.searchFromXingya(site, '总裁');
  expect(fetchMock.mock.calls.filter(([url]) => url === loginUrl)).toHaveLength(
    2,
  );
  expect(fetchMock.mock.calls[2][1].headers.device_id).toBe(
    fetchMock.mock.calls[0][1].headers.device_id,
  );
});

it('无法解析 JWT 时使用一天有效期并提前刷新', async () => {
  jest.useFakeTimers('legacy');
  fetchMock
    .mockResolvedValueOnce(loginResponse('fake-token'))
    .mockResolvedValueOnce(searchResponse());
  await adapter.searchFromXingya(site, '总裁');
  fetchMock.mockResolvedValueOnce(searchResponse());
  await adapter.searchFromXingya(site, '总裁');
  expect(fetchMock).toHaveBeenCalledTimes(3);
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 3600_000);
  fetchMock
    .mockResolvedValueOnce(loginResponse())
    .mockResolvedValueOnce(searchResponse());
  await adapter.searchFromXingya(site, '总裁');
  expect(fetchMock.mock.calls.filter(([url]) => url === loginUrl)).toHaveLength(
    2,
  );
});

it.each([true, false])(
  'Unauthorized 只重登并重试一次，重试成功=%s',
  async (succeeds) => {
    const oldToken = jwt(3600, 'old');
    const newToken = jwt(3600, 'new');
    fetchMock
      .mockResolvedValueOnce(loginResponse(oldToken))
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(loginResponse(newToken))
      .mockResolvedValueOnce(succeeds ? searchResponse() : unauthorized());
    const result = adapter.searchFromXingya(site, '总裁');
    if (succeeds) expect(await result).toHaveLength(1);
    else await expect(result).rejects.toThrow('星芽登录状态失效');
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[1][1].headers.authorization).toBe(oldToken);
    expect(fetchMock.mock.calls[3][1].headers.authorization).toBe(newToken);
  },
);

it('旧 token 请求迟到失败时复用已刷新的 token，不再次登录', async () => {
  const oldToken = jwt(3600, 'old');
  const newToken = jwt(3600, 'new');
  fetchMock
    .mockResolvedValueOnce(loginResponse(oldToken))
    .mockResolvedValueOnce(searchResponse());
  await adapter.searchFromXingya(site, '总裁');
  const slow = deferred<Response>();
  const started = deferred<void>();
  fetchMock.mockImplementationOnce(() => {
    started.resolve();
    return slow.promise;
  });
  const late = adapter.searchFromXingya(site, '迟到');
  await started.promise;
  fetchMock
    .mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(loginResponse(newToken))
    .mockResolvedValueOnce(searchResponse());
  await adapter.searchFromXingya(site, '刷新');
  fetchMock.mockResolvedValueOnce(searchResponse());
  slow.resolve(unauthorized());
  await late;
  expect(fetchMock.mock.calls.filter(([url]) => url === loginUrl)).toHaveLength(
    2,
  );
  expect(fetchMock.mock.calls[6][1].headers.authorization).toBe(newToken);
});

it.each([null, {}, { token: '' }, { token: '  ' }, { token: 123 }])(
  '登录成功码但 token 无效 %j 时抛错且允许下次重试',
  async (data) => {
    fetchMock.mockResolvedValueOnce(response({ code: 'ok', data }));
    await expect(adapter.searchFromXingya(site, '总裁')).rejects.toThrow(
      '星芽匿名登录失败',
    );
    fetchMock
      .mockResolvedValueOnce(loginResponse())
      .mockResolvedValueOnce(searchResponse());
    expect(await adapter.searchFromXingya(site, '总裁')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  },
);

it('冷登录与业务请求共享十秒操作预算', async () => {
  jest.useFakeTimers('legacy');
  const login = deferred<Response>();
  const searching = deferred<void>();
  fetchMock
    .mockReturnValueOnce(login.promise)
    .mockImplementation((_url, init) => {
      searching.resolve();
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
    });
  const assertion = expect(
    adapter.searchFromXingya(site, '总裁'),
  ).rejects.toThrow('星芽请求超时');
  jest.advanceTimersByTime(8000);
  login.resolve(loginResponse());
  await searching.promise;
  jest.advanceTimersByTime(2000);
  await assertion;
  expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
});

it('合法空结果忽略推荐和相似作品，结构错误仍报错', async () => {
  fetchMock
    .mockResolvedValueOnce(loginResponse())
    .mockResolvedValueOnce(searchResponse([]));
  await expect(adapter.searchFromXingya(site, '不存在')).resolves.toEqual([]);
  for (const theater of [null, {}, { search_data: null }]) {
    fetchMock.mockResolvedValueOnce(
      response({ code: 'ok', data: { theater } }),
    );
    await expect(adapter.searchFromXingya(site, '不存在')).rejects.toThrow();
  }
});

it.each([
  null,
  {},
  { ...drama, id: 0 },
  { ...drama, title: ' ' },
  { ...drama, id: '9007199254740992' },
])('跳过脏条目 %j，全脏列表报错', async (invalid) => {
  fetchMock
    .mockResolvedValueOnce(loginResponse())
    .mockResolvedValueOnce(searchResponse([invalid, drama]));
  expect(await adapter.searchFromXingya(site, '总裁')).toHaveLength(1);
  fetchMock.mockResolvedValueOnce(searchResponse([invalid]));
  await expect(adapter.searchFromXingya(site, '总裁')).rejects.toThrow(
    '搜索响应无效',
  );
});

it('详情按集号排序，采用作品标题，仅返回懒地址而不泄露签名或 token', async () => {
  const token = jwt();
  fetchMock
    .mockResolvedValueOnce(loginResponse(token))
    .mockResolvedValueOnce(detailResponse());
  const result = await adapter.getDetailFromXingya(site, '546');
  expect(result.title).toBe('回到古代当总裁');
  expect(result.class).toBe('古装');
  expect(result.episodes).toEqual([
    `icetv-lazy://xingya${lazyPath}`,
    'icetv-lazy://xingya/drama/546/episode/103741',
  ]);
  expect(result.episodes_titles).toEqual(['第1集', '第2集']);
  expect(parseLazyEpisodeUrl(result.episodes[0])).toEqual({
    kind: 'xingya',
    path: lazyPath,
  });
  expect(JSON.stringify(result)).not.toContain('sign=');
  expect(JSON.stringify(result)).not.toContain(token);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  { ...detail, id: 123, theaters: [] },
  { ...detail, title: '' },
  { ...detail, theaters: null },
  { ...detail, theaters: [null] },
  { ...detail, theaters: [{ ...episode, parent_id: 123 }] },
  { ...detail, theaters: [{ ...episode, num: 0 }] },
  { ...detail, theaters: [{ ...episode, num: 1.5 }] },
  { ...detail, theaters: [episode, episode] },
  { ...detail, theaters: [episode, { ...episode, id: 103741 }] },
])('详情严格校验身份与剧集结构 %#', async (invalid) => {
  fetchMock
    .mockResolvedValueOnce(loginResponse())
    .mockResolvedValueOnce(detailResponse(invalid));
  const result = adapter.getDetailFromXingya(site, '546');
  await expect(result).rejects.toThrow('星芽');
  await expect(result).rejects.not.toBeInstanceOf(NoPlayableEpisodesError);
});

it('作品剧集列表为空时，详情与逐集取址均报告无可用剧集', async () => {
  fetchMock
    .mockResolvedValueOnce(loginResponse())
    .mockImplementation(async () =>
      detailResponse({ ...detail, theaters: [] }),
    );
  const result = adapter.getDetailFromXingya(site, '546');
  await expect(result).rejects.toBeInstanceOf(NoPlayableEpisodesError);
  await expect(result).rejects.toThrow('星芽暂无可用剧集');
  await expect(
    adapter.resolveXingyaEpisodeUrlByPath(site, lazyPath),
  ).rejects.toBeInstanceOf(NoPlayableEpisodesError);
});

it('同作品并发取址合并详情回源，HTTP 升级 HTTPS，后续调用重新获取签名', async () => {
  fetchMock
    .mockResolvedValueOnce(loginResponse())
    .mockImplementation(async () => detailResponse());
  const [first, second] = await Promise.all([
    adapter.resolveXingyaEpisodeUrlByPath(site, lazyPath),
    adapter.resolveXingyaEpisodeUrlByPath(site, '/drama/546/episode/103741'),
  ]);
  expect(first).toBe(mediaUrl.replace('http:', 'https:'));
  expect(second).toBe(first);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await adapter.resolveXingyaEpisodeUrlByPath(site, lazyPath);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it.each(['qiniu.jxkfxz.com', 'qcapp.xingya.com.cn'])(
  '%s 的 HTTP 地址升级 HTTPS，取址重新获取详情且有效期充足时返回',
  async (host) => {
    const url = mediaUrl.replace('qcapp.xingya.com.cn', host);
    fetchMock
      .mockResolvedValueOnce(loginResponse())
      .mockResolvedValueOnce(detailResponse())
      .mockResolvedValueOnce(
        detailResponse({
          ...detail,
          theaters: [
            {
              ...episode,
              son_video_url: url,
              video_expiry_time: Date.now() + 48 * 3600_000,
            },
          ],
        }),
      );
    await adapter.getDetailFromXingya(site, '546');
    await expect(
      adapter.resolveXingyaEpisodeUrlByPath(site, lazyPath),
    ).resolves.toBe(url.replace('http:', 'https:'));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  },
);

it.each([-1, 0, 599_999, 600_000, 600_001])(
  '按明确到期字段检查剩余 %s 毫秒的十分钟边界',
  async (remaining) => {
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now);
    fetchMock.mockResolvedValueOnce(loginResponse()).mockResolvedValueOnce(
      detailResponse({
        ...detail,
        theaters: [{ ...episode, video_expiry_time: String(now + remaining) }],
      }),
    );
    const result = adapter.resolveXingyaEpisodeUrlByPath(site, lazyPath);
    if (remaining < 600_000) {
      await expect(result).rejects.toThrow('星芽播放地址即将过期，请重试');
      expect(validateProxyUrlForRequest).not.toHaveBeenCalled();
    } else {
      await expect(result).resolves.toBe(mediaUrl.replace('http:', 'https:'));
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  },
);

it.each([undefined, null, '', 'invalid', '0x1234', -1, 1.5, {}, true])(
  '到期字段缺失或非法 %j 时仍正常返回',
  async (expiry) => {
    fetchMock.mockResolvedValueOnce(loginResponse()).mockResolvedValueOnce(
      detailResponse({
        ...detail,
        theaters: [{ ...episode, video_expiry_time: expiry }],
      }),
    );
    await expect(
      adapter.resolveXingyaEpisodeUrlByPath(site, lazyPath),
    ).resolves.toBe(mediaUrl.replace('http:', 'https:'));
  },
);

it('找不到集返回 null，已匹配集明确空地址报告无可用剧集', async () => {
  fetchMock
    .mockResolvedValueOnce(loginResponse())
    .mockResolvedValueOnce(detailResponse());
  await expect(
    adapter.resolveXingyaEpisodeUrlByPath(site, '/drama/546/episode/999'),
  ).resolves.toBeNull();
  fetchMock.mockResolvedValueOnce(
    detailResponse({
      ...detail,
      theaters: [{ ...episode, son_video_url: '' }],
    }),
  );
  await expect(
    adapter.resolveXingyaEpisodeUrlByPath(site, lazyPath),
  ).rejects.toBeInstanceOf(NoPlayableEpisodesError);
});

it.each([
  'file:///1.mp4',
  'https://user:password@qcapp.xingya.com.cn/1.mp4',
  'garbage',
  'https://qcapp.xingya.com.cn/1.html',
])('拒绝非法播放地址 %s', async (url) => {
  fetchMock.mockResolvedValueOnce(loginResponse()).mockResolvedValueOnce(
    detailResponse({
      ...detail,
      theaters: [{ ...episode, son_video_url: url }],
    }),
  );
  await expect(
    adapter.resolveXingyaEpisodeUrlByPath(site, lazyPath),
  ).rejects.toThrow('播放地址无效');
});

it('拒绝 URL guard 判定的非公开主机', async () => {
  jest
    .mocked(validateProxyUrlForRequest)
    .mockResolvedValueOnce({ ok: false, reason: 'Blocked destination' });
  fetchMock
    .mockResolvedValueOnce(loginResponse())
    .mockResolvedValueOnce(detailResponse());
  await expect(
    adapter.resolveXingyaEpisodeUrlByPath(site, lazyPath),
  ).rejects.toThrow('播放地址不可用');
});

it.each([
  '/drama/0/episode/1',
  '/drama/546/episode/01',
  '/drama/546/episode/1?token=x',
  '/drama/546/episode/1/../2',
  '/drama/a/episode/1',
])('非法懒路径 %s 在回源前拒绝', async (path) => {
  expect(parseLazyEpisodeUrl(`icetv-lazy://xingya${path}`)).toBeNull();
  await expect(
    adapter.resolveXingyaEpisodeUrlByPath(site, path),
  ).rejects.toThrow('无效的星芽集数地址');
  expect(fetchMock).not.toHaveBeenCalled();
});

describe('星芽目录', () => {
  it('只暴露稳定的虚拟分类，拒绝其他分类且不回源', async () => {
    expect(await adapter.listXingyaClasses()).toEqual([
      { id: adapter.XINGYA_DIRECTORY_CLASS_ID, pid: 0, name: '星芽目录' },
    ]);
    await expect(
      adapter.listXingyaCategoryPage(site, 5, 1),
    ).rejects.toMatchObject({
      status: 400,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('共用搜索身份和登录，规范字段、跳过残缺条目并按 ID 去重', async () => {
    fetchMock
      .mockResolvedValueOnce(loginResponse())
      .mockResolvedValueOnce(searchResponse());
    const [search] = await adapter.searchFromXingya(site, '总裁');
    fetchMock.mockResolvedValueOnce(
      response({
        code: 'ok',
        data: {
          is_end: false,
          total: 0,
          list: [
            null,
            {},
            { theater: { id: 1 } },
            { theater: { title: '缺编号' } },
            {
              theater: {
                ...drama,
                title: ' 回到古代当总裁&nbsp; ',
                total: '2',
              },
            },
            { theater: { ...drama, id: '546', title: '重复项' } },
            {
              theater: {
                id: 547,
                title: ' 其他\n作品 ',
                cover_url: 'javascript:alert(1)',
                total: -1,
              },
            },
          ],
        },
      }),
    );
    const page = await adapter.listXingyaCategoryPage(
      site,
      adapter.XINGYA_DIRECTORY_CLASS_ID,
      2,
    );
    expect(page).toEqual({
      page: 2,
      pageCount: 3,
      items: [
        {
          id: search.id,
          title: search.title,
          poster: drama.cover_url,
          year: '',
          episodes: 2,
          remarks: '',
        },
        {
          id: '547',
          title: '其他 作品',
          poster: '',
          year: '',
          episodes: 0,
          remarks: '',
        },
      ],
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2][0]).toBe(
      'https://app.whjzjx.cn/cloud/v2/theater/home_page?theater_class_id=1&type=1&class2_ids=0&page_num=2&page_size=24',
    );
    expect(fetchMock.mock.calls[2][1].headers.authorization).toBe(
      fetchMock.mock.calls[1][1].headers.authorization,
    );
  });

  it.each([
    { list: [{ theater: drama }], is_end: false, pageCount: 3 },
    { list: [{ theater: drama }], is_end: true, pageCount: 2 },
    { list: [], is_end: false, pageCount: 2 },
    { list: [], is_end: true, pageCount: 2 },
  ])(
    '按结束标记与空页决定终点 $is_end / $pageCount',
    async ({ list, is_end, pageCount }) => {
      fetchMock
        .mockResolvedValueOnce(loginResponse())
        .mockResolvedValueOnce(
          response({ code: 'ok', data: { list, is_end, total: 999999 } }),
        );
      expect(
        await adapter.listXingyaCategoryPage(
          site,
          adapter.XINGYA_DIRECTORY_CLASS_ID,
          2,
        ),
      ).toMatchObject({ page: 2, pageCount });
    },
  );

  it.each([
    {},
    { list: null, is_end: true },
    { list: [], is_end: 'false' },
    { list: [{ theater: { id: 0, title: '坏编号' } }], is_end: false },
    { list: [{ theater: { id: 1, title: ' ' } }], is_end: true },
  ])('异常载荷返回明确业务错误 %p', async (data) => {
    fetchMock
      .mockResolvedValueOnce(loginResponse())
      .mockResolvedValueOnce(response({ code: 'ok', data }));
    await expect(
      adapter.listXingyaCategoryPage(
        site,
        adapter.XINGYA_DIRECTORY_CLASS_ID,
        1,
      ),
    ).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining('星芽目录响应'),
    });
  });
});

it('超过安全整数的 ID 在回源前拒绝', async () => {
  await expect(
    adapter.resolveXingyaEpisodeUrlByPath(
      site,
      '/drama/9007199254740992/episode/1',
    ),
  ).rejects.toThrow('无效的星芽集数地址');
  expect(fetchMock).not.toHaveBeenCalled();
});
