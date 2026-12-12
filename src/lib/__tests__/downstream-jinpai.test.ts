/** @jest-environment node */

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import type { ApiSite } from '@/lib/config';
import {
  getDetailFromJinpai,
  isJinpaiSource,
  resolveJinpaiEpisodeUrlByPath,
  searchFromJinpai,
} from '@/lib/downstream-sources/jinpai';
import { NoPlayableEpisodesError } from '@/lib/downstream-sources/shared';
import { parseLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { ResourceLimitError } from '@/lib/server-resource-errors';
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
  key: 'custom-jinpai',
  name: '金牌影视',
  api: 'https://y2s52n7.com/configured/path?ignored=1',
};
// 2026-12-04 实测响应的精简字段；媒体签名为测试值。
const item = {
  vodId: 143020,
  vodName: '逐玉',
  vodPic: 'https://obs.3688baihuo.com/upload/movie/20260306/vod36554061.webp',
  vodClass: '剧情,爱情,古装',
  vodYear: '2026',
  vodBlurb: '该剧改编自小说《逐玉》。',
  vodRemarks: '(40全)',
  vodIsend: 1,
};
const episode = { nid: 1269857, name: '1', playUrl: null, sort: 1 };
const detail = {
  ...item,
  episodeList: [{ ...episode, nid: 1269858, name: '2', sort: 2 }, episode],
};
const path = '/vod/143020/episode/1269857';
const mediaUrl =
  'https://ppvod01.kqgfbs.com/splitOut/test/index.m3u8?t=6b1283c6&whip=test&sign=test';
const response = (data: unknown) => new Response(JSON.stringify(data));
const payload = (data: unknown) => ({ code: 200, msg: '成功', data });
const searchPayload = (list: unknown) => payload({ result: { list } });
const playerPayload = (url: unknown = mediaUrl) =>
  payload({ list: [{ flag: false, needLogin: true, resolution: 1080, url }] });
let fetchMock: jest.Mock;

beforeEach(() => {
  fetchMock = jest.fn();
  global.fetch = fetchMock;
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it.each([
  ['https://y2s52n7.com', true],
  ['https://sub.y2s52n7.com/api', true],
  ['https://www.hkybqufgh.com', true],
  ['https://hkybqufgh.com', true],
  ['https://www.ghw9zwp5.com', false],
  ['https://y2s52n7.com.attacker.test', false],
  ['https://noty2s52n7.com', false],
  ['https://cms.example/y2s52n7.com?ref=hkybqufgh.com', false],
  ['invalid', false],
])('只按已知主机识别 %s', (api, expected) => {
  expect(isJinpaiSource({ ...site, api })).toBe(expected);
});

it('签名匹配独立脚本的固定时间向量，参数顺序固定且搜索词只在 URL 编码', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(1796371200000);
  fetchMock
    .mockResolvedValueOnce(response(searchPayload([item])))
    .mockResolvedValueOnce(response(payload(detail)))
    .mockResolvedValueOnce(response(playerPayload()));
  await searchFromJinpai(site, '逐玉');
  await getDetailFromJinpai(site, '143020');
  await resolveJinpaiEpisodeUrlByPath(site, path);
  expect(fetchMock.mock.calls.map(([, init]) => init.headers.sign)).toEqual([
    '40e31c067c82a8fcdb93e0c036d99c14a093409a',
    '06ff56f655c62a5da25edaf4bcfcc1836296980c',
    'cad77609af1ceaa986f081df1ac2cba7185bcfb3',
  ]);
  for (const [url, init] of fetchMock.mock.calls) {
    expect(new URL(url).origin).toBe('https://y2s52n7.com');
    expect(init.headers).toMatchObject({
      T: '1796371200000',
      Deviceid: 'Deviceid',
      'User-Agent': 'okhttp/3.12.1',
    });
    expect(url).not.toContain('key=');
  }
  expect(fetchMock.mock.calls[0][0]).toBe(
    'https://y2s52n7.com/api/mw-movie/anonymous/video/searchByWord?keyword=%E9%80%90%E7%8E%89&pageNum=1&pageSize=8',
  );
  expect(fetchMock.mock.calls[1][0]).toContain('/video/detail?id=143020');
  expect(fetchMock.mock.calls[2][0]).toContain(
    '/v2/video/episode/url?id=143020&nid=1269857',
  );
  now.mockReturnValue(1796371200001);
  fetchMock.mockResolvedValueOnce(response(searchPayload([])));
  await searchFromJinpai(site, '逐玉');
  expect(fetchMock.mock.calls[3][1].headers.sign).not.toBe(
    fetchMock.mock.calls[0][1].headers.sign,
  );
});

it('搜索映射字段、过滤含伦理分类和残缺条目，仅取第一页', async () => {
  fetchMock.mockResolvedValue(
    response(
      searchPayload([
        null,
        { ...item, vodId: 0 },
        { ...item, vodName: ' ' },
        { ...item, vodId: 1, vodClass: '剧情,伦理' },
        { ...item, vodId: 2, vodClass: '伦理' },
        item,
      ]),
    ),
  );
  await expect(searchFromJinpai(site, '逐玉')).resolves.toEqual([
    {
      id: '143020',
      title: '逐玉',
      poster: item.vodPic,
      episodes: [],
      episodes_titles: [],
      source: site.key,
      source_name: site.name,
      year: '2026',
      desc: item.vodBlurb,
      type_name: item.vodClass,
      class: item.vodClass,
      series_status: 'ended',
      douban_id: 0,
    },
  ]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  [
    { vodRemarks: '(3/8)', vodIsend: 0, vodTotal: 8, vodSerial: '3' },
    'ongoing',
  ],
  [
    { vodRemarks: '(1180集)', vodIsend: 0, vodTotal: 0, vodSerial: '1180' },
    'ongoing',
  ],
  [
    { vodRemarks: '(40全)', vodIsend: 1, vodTotal: 40, vodSerial: '40' },
    'ended',
  ],
])('按 vodIsend 与备注映射连载状态 %j', async (fields, status) => {
  fetchMock.mockResolvedValue(
    response(searchPayload([{ ...item, ...fields }])),
  );
  const [result] = await searchFromJinpai(site, '逐玉');
  expect(result.series_status).toBe(status);
});

it.each([{ list: [] }, { list: [{ ...item, vodClass: '伦理,爱情' }] }])(
  '空列表与全部过滤条目返回空数组 %j',
  async ({ list }) => {
    fetchMock.mockResolvedValue(response(searchPayload(list)));
    await expect(searchFromJinpai(site, '逐玉')).resolves.toEqual([]);
  },
);

it.each([
  { list: null },
  { list: {} },
  { list: [null, {}, { ...item, vodId: '9007199254740992' }] },
])('无效列表或全脏条目明确失败 %j', async ({ list }) => {
  fetchMock.mockResolvedValue(response(searchPayload(list)));
  await expect(searchFromJinpai(site, '逐玉')).rejects.toThrow('搜索响应无效');
});

it('可选字段类型异常时保留占位，不把对象转换为文本', async () => {
  fetchMock.mockResolvedValue(
    response(
      searchPayload([
        {
          ...item,
          vodPic: {},
          vodYear: {},
          vodBlurb: {},
          vodContent: '<p>简介</p>',
        },
      ]),
    ),
  );
  expect((await searchFromJinpai(site, '逐玉'))[0]).toMatchObject({
    poster: '',
    year: 'unknown',
    desc: '简介',
  });
});

it('详情按 sort 排序、保留特辑名、补数字集名且只返回一条懒解析线路', async () => {
  fetchMock.mockResolvedValue(
    response(
      payload({
        ...detail,
        episodeList: [
          ...detail.episodeList,
          null,
          { ...episode, nid: 0 },
          { ...episode, nid: 10, name: '' },
          { ...episode, nid: 11, sort: '3' },
          { ...episode, nid: 12, name: '特别篇', sort: 3 },
        ],
      }),
    ),
  );
  const result = await getDetailFromJinpai(site, '143020');
  expect(result.episodes).toEqual([
    `icetv-lazy://jinpai${path}`,
    'icetv-lazy://jinpai/vod/143020/episode/1269858',
    'icetv-lazy://jinpai/vod/143020/episode/12',
  ]);
  expect(result.episodes_titles).toEqual(['第1集', '第2集', '特别篇']);
  expect(result.episode_groups).toEqual([{ label: '在线播放', count: 3 }]);
  expect(parseLazyEpisodeUrl(result.episodes[0])).toEqual({
    kind: 'jinpai',
    path,
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('详情剧集列表为空时报告无剧集', async () => {
  fetchMock.mockResolvedValue(
    response(payload({ ...detail, episodeList: [] })),
  );
  await expect(getDetailFromJinpai(site, '143020')).rejects.toBeInstanceOf(
    NoPlayableEpisodesError,
  );
});

it.each([
  { ...detail, vodId: 3, episodeList: [] },
  { ...detail, vodName: '' },
  { ...detail, episodeList: null },
  { ...detail, episodeList: [null, { ...episode, sort: -1 }] },
])('详情身份错误或剧集结构异常时报告上游错误 %#', async (data) => {
  fetchMock.mockResolvedValue(response(payload(data)));
  const result = getDetailFromJinpai(site, '143020');
  await expect(result).rejects.toThrow('金牌');
  await expect(result).rejects.not.toBeInstanceOf(NoPlayableEpisodesError);
});

it('详情拒绝伦理分类', async () => {
  fetchMock.mockResolvedValue(
    response(payload({ ...detail, vodClass: '爱情,伦理' })),
  );
  await expect(getDetailFromJinpai(site, '143020')).rejects.toThrow(
    '作品不可用',
  );
});

it.each(['0', '01', '-1', '1/2', '9007199254740992'])(
  '非法作品编号回源前拒绝 %s',
  async (id) => {
    await expect(getDetailFromJinpai(site, id)).rejects.toThrow(
      '无效的金牌编号',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it.each([0, '200', 401, undefined])(
  '所有接口拒绝非成功业务码 %j',
  async (code) => {
    fetchMock.mockImplementation(async () =>
      response({ code, data: detail, msg: '敏感上游正文' }),
    );
    await expect(searchFromJinpai(site, '逐玉')).rejects.toThrow(
      '金牌接口响应失败',
    );
    await expect(getDetailFromJinpai(site, '143020')).rejects.toThrow(
      '金牌接口响应失败',
    );
    await expect(resolveJinpaiEpisodeUrlByPath(site, path)).rejects.toThrow(
      '金牌接口响应失败',
    );
  },
);

it('同集并发只取址一次，完成后再次回源，不在适配器缓存签名', async () => {
  fetchMock.mockImplementation(async () => response(playerPayload()));
  expect(
    await Promise.all([
      resolveJinpaiEpisodeUrlByPath(site, path),
      resolveJinpaiEpisodeUrlByPath(site, path),
    ]),
  ).toEqual([mediaUrl, mediaUrl]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await resolveJinpaiEpisodeUrlByPath(site, path);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(validateProxyUrlForRequest).toHaveBeenCalledWith(mediaUrl, {
    signal: expect.any(AbortSignal),
  });
});

it('不同接口 origin 与不同集分别回源', async () => {
  fetchMock.mockImplementation(async () => response(playerPayload()));
  await Promise.all([
    resolveJinpaiEpisodeUrlByPath(site, path),
    resolveJinpaiEpisodeUrlByPath(
      { ...site, api: 'https://www.hkybqufgh.com' },
      path,
    ),
    resolveJinpaiEpisodeUrlByPath(site, '/vod/143020/episode/1269858'),
  ]);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('取消一个消费者保留其他消费者的共享取址', async () => {
  let finish!: (value: Response) => void;
  fetchMock.mockReturnValue(
    new Promise<Response>((resolve) => {
      finish = resolve;
    }),
  );
  const controller = new AbortController();
  const first = resolveJinpaiEpisodeUrlByPath(site, path, controller.signal);
  const second = resolveJinpaiEpisodeUrlByPath(site, path);
  const reason = new Error('取消等待');
  const assertion = expect(first).rejects.toBe(reason);
  controller.abort(reason);
  await assertion;
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(false);
  finish(response(playerPayload()));
  await expect(second).resolves.toBe(mediaUrl);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('失败清理在途表，下次可重试', async () => {
  fetchMock
    .mockResolvedValueOnce(response({ code: 500 }))
    .mockResolvedValueOnce(response(playerPayload()));
  await expect(resolveJinpaiEpisodeUrlByPath(site, path)).rejects.toThrow();
  await expect(resolveJinpaiEpisodeUrlByPath(site, path)).resolves.toBe(
    mediaUrl,
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([payload({ list: [] }), playerPayload(''), playerPayload(null)])(
  '无可用首项地址返回 null %#',
  async (data) => {
    fetchMock.mockResolvedValue(response(data));
    await expect(resolveJinpaiEpisodeUrlByPath(site, path)).resolves.toBeNull();
  },
);

it.each([
  'javascript:alert(1)',
  'file:///video.mp4',
  '/video.m3u8',
  'invalid',
  'https://user:pass@cdn.example/1.m3u8',
  1,
])('拒绝非法媒体地址 %j', async (url) => {
  fetchMock.mockResolvedValue(response(playerPayload(url)));
  await expect(resolveJinpaiEpisodeUrlByPath(site, path)).rejects.toThrow(
    '播放地址无效',
  );
});

it.each([null, {}, { list: null }])('拒绝残缺取址响应 %j', async (data) => {
  fetchMock.mockResolvedValue(response(payload(data)));
  await expect(resolveJinpaiEpisodeUrlByPath(site, path)).rejects.toThrow();
});

it('拒绝 URL guard 判定的非公开地址', async () => {
  jest
    .mocked(validateProxyUrlForRequest)
    .mockResolvedValueOnce({ ok: false, reason: 'Blocked destination' });
  fetchMock.mockResolvedValue(response(playerPayload()));
  await expect(resolveJinpaiEpisodeUrlByPath(site, path)).rejects.toThrow(
    '播放地址不可用',
  );
});

it.each([
  '/vod/0/episode/1',
  '/vod/1/episode/01',
  '/vod/-1/episode/1',
  '/vod/1/episode/1?x=1',
  '/vod/1/episode/1/../2',
  '/vod/a/episode/1',
])('非法懒路径回源前拒绝 %s', async (invalidPath) => {
  expect(parseLazyEpisodeUrl(`icetv-lazy://jinpai${invalidPath}`)).toBeNull();
  await expect(
    resolveJinpaiEpisodeUrlByPath(site, invalidPath),
  ).rejects.toThrow('无效的金牌集数地址');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('取址拒绝超过安全整数的编号', async () => {
  await expect(
    resolveJinpaiEpisodeUrlByPath(site, '/vod/9007199254740992/episode/1'),
  ).rejects.toThrow('无效的金牌集数地址');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('HTTP 错误保留状态码并取消正文', async () => {
  const cancel = jest.fn().mockResolvedValue(undefined);
  fetchMock.mockResolvedValue({ ok: false, status: 403, body: { cancel } });
  await expect(searchFromJinpai(site, '逐玉')).rejects.toThrow(
    '金牌请求失败 (403)',
  );
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('JSON 解析失败使用安全文案，资源限额错误保留原对象', async () => {
  fetchMock.mockResolvedValueOnce(new Response('敏感上游正文'));
  await expect(searchFromJinpai(site, '逐玉')).rejects.toThrow(
    '金牌请求失败 (SyntaxError)',
  );
  const error = new ResourceLimitError();
  fetchMock.mockRejectedValue(error);
  await expect(searchFromJinpai(site, '逐玉')).rejects.toBe(error);
  await expect(resolveJinpaiEpisodeUrlByPath(site, path)).rejects.toBe(error);
});
