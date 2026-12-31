/** @jest-environment node */

import { constants, createDecipheriv, publicEncrypt } from 'node:crypto';

import type { ApiSite } from '@/lib/config';
import {
  requestSourceBytes,
  requestSourceJson,
} from '@/lib/downstream-sources/request.server';
import { buildLazyEpisodeUrl, parseLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { validateProxyUrlForRequest } from '@/lib/url-guard';

jest.mock('node:crypto', () => ({
  ...jest.requireActual('node:crypto'),
  randomInt: jest.fn(() => 0),
  randomUUID: jest.fn(() => '12345678-1234-1234-1234-123456789abc'),
  publicEncrypt: jest.fn(() => Buffer.alloc(128, 7)),
}));
jest.mock('@/lib/downstream-sources/request.server', () => ({
  requestSourceJson: jest.fn(),
  requestSourceBytes: jest.fn(),
}));
jest.mock('@/lib/url-guard', () => ({
  validateProxyUrlForRequest: jest.fn(),
}));

const site: ApiSite = {
  key: 'custom-ganfan',
  name: '干饭',
  api: 'https://xpgandroid03-1372779881.cos.ap-beijing.myqcloud.com/app_xpg_android.txt',
};
const origin = 'http://122.228.193.199:30399';
const now = 1796342400000;
const target = { vodPlayFrom: 'Ksvideo', playUrl: 'opaque-episode' };
const pathFor = (value: unknown) =>
  `/play/${Buffer.from(JSON.stringify(value)).toString('base64url')}`;
const lazyPath = pathFor(target);
const jsonMock = jest.mocked(requestSourceJson);
const bytesMock = jest.mocked(requestSourceBytes);
let adapter: typeof import('@/lib/downstream-sources/ganfan');
let NoPlayableEpisodesError: typeof import('@/lib/downstream-sources/shared').NoPlayableEpisodesError;
let ResourceLimit: typeof import('@/lib/server-resource-errors').ResourceLimitError;

function encode(
  fields: Parameters<typeof adapter.encodeGanfanProto>[0],
): Buffer {
  return adapter.encodeGanfanProto(fields);
}
function response(payload: Buffer): ArrayBuffer {
  return Uint8Array.from(
    encode([
      [1, 200n],
      [3, payload],
    ]),
  ).buffer;
}
function searchResponse(): ArrayBuffer {
  return response(
    encode([
      [
        1,
        encode([
          [1, '中国大陆'],
          [
            2,
            encode([
              [1, 'https://img.example/path.jpg'],
              [2, 'https://img.example/thumb.jpg'],
            ]),
          ],
          [3, 90185n],
          [4, '<p>逐玉简介</p>'],
          [5, '逐玉'],
          [13, '40集全'],
          [14, 2026n],
          [15, '古装,剧情,情,言情,国产,剧集'],
        ]),
      ],
    ]),
  );
}
function episode(
  title: string,
  source: string,
  label: string,
  path: string,
): Buffer {
  return encode([
    [2, title],
    [4, path],
    [9, source],
    [10, label],
  ]);
}
function detailResponse(
  entries = [
    episode('1', 'Ksvideo', '超级无敌4k', target.playUrl),
    episode('1', 'bfzym3u8', 'B超高清', 'https://cdn.example/one.m3u8'),
    episode('2', 'Ksvideo', '超级无敌4k', 'opaque-two'),
    episode(
      '2',
      'bfzym3u8',
      'B超高清',
      'https://cdn.example/two.mp4?quality=4k',
    ),
  ],
): ArrayBuffer {
  return response(
    encode([
      [1, '中国大陆'],
      [
        2,
        encode([
          [1, 'https://img.example/path.jpg'],
          [2, 'https://img.example/thumb.jpg'],
        ]),
      ],
      [6, '<p>逐玉剧情</p>'],
      [9, '逐玉'],
      [12, '曾庆杰'],
      [18, 2026n],
      [25, '田曦薇,张凌赫'],
      [26, '40集全'],
      ...entries.map((entry) => [29, entry] as const),
    ]),
  );
}
function decrypt(bytes: Buffer, key: string, cbc = false): string {
  const decipher = createDecipheriv(
    `aes-${key.length * 8}-${cbc ? 'cbc' : 'ecb'}`,
    Buffer.from(key),
    cbc ? Buffer.from(key) : null,
  );
  return Buffer.concat([decipher.update(bytes), decipher.final()]).toString(
    'utf8',
  );
}
function bodyParams(call = 0): string {
  const init = bytesMock.mock.calls[call][2]!;
  const fields = adapter.decodeGanfanProto(init.body as Uint8Array);
  const combined = String(fields.get(1)![0]) + String(fields.get(2)![0]);
  return decrypt(
    Buffer.from(combined.slice(8), 'base64'),
    'S0VNDTJHOFHHCNMRAW5IV2TOS2PBPQ==',
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.isolateModules(() => {
    adapter = require('@/lib/downstream-sources/ganfan');
    NoPlayableEpisodesError =
      require('@/lib/downstream-sources/shared').NoPlayableEpisodesError;
    ResourceLimit = require('@/lib/server-resource-errors').ResourceLimitError;
  });
  jest.spyOn(Date, 'now').mockReturnValue(now);
  jsonMock.mockResolvedValue({ domain: origin, enabled: true });
  jest
    .mocked(validateProxyUrlForRequest)
    .mockImplementation(async (url) => ({ ok: true, url }));
  bytesMock.mockResolvedValue(searchResponse());
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('Protobuf 对照字节向量编码并读取 varint、重复字段与 wire 0/1/2/5', () => {
  expect(
    encode([
      [1, 150n],
      [2, '玉'],
      [2, ''],
    ]).toString('hex'),
  ).toBe('0896011203e78e891200');
  const data = adapter.decodeGanfanProto(
    Buffer.from('0896011203e78e8912001901020304050607082501020304', 'hex'),
  );
  expect(data.get(1)).toEqual([150n]);
  expect(data.get(2)?.map(String)).toEqual(['玉', '']);
  expect(data.get(3)).toEqual([Buffer.from('0102030405060708', 'hex')]);
  expect(data.get(4)).toEqual([Buffer.from('01020304', 'hex')]);
  expect(
    adapter.decodeGanfanProto(encode([[1, 0xffffffffffffffffn]])).get(1),
  ).toEqual([0xffffffffffffffffn]);
});

it.each([
  '00',
  '08',
  '80',
  '1204ff',
  '19ff',
  '25ff',
  '0b',
  '08ffffffffffffffffff02',
  'ffffffffffffffffff01',
])('Protobuf 拒绝截断、非法 tag/wire 和溢出 (%s)', (hex) => {
  expect(() => adapter.decodeGanfanProto(Buffer.from(hex, 'hex'))).toThrow(
    '协议数据无效',
  );
});
it.each([-1n, 0x10000000000000000n])('编码拒绝 uint64 范围外值 %s', (value) => {
  expect(() => encode([[1, value]])).toThrow('协议数据无效');
});

it('固定时间随机值的 AES-ECB/CBC 向量、RSA 公钥加密及请求封装与 App 一致', async () => {
  await adapter.searchFromGanfan(site, '逐玉');
  const [label, url, init] = bytesMock.mock.calls[0];
  expect(label).toBe('干饭');
  expect(url).toBe(`${origin}/api/proto/v5/drama/search`);
  expect(init?.method).toBe('POST');
  const fields = adapter.decodeGanfanProto(init!.body as Uint8Array);
  expect([...fields.keys()]).toEqual([1, 2, 3, 4, 5]);
  expect(fields.get(1)![0].toString()).toHaveLength(20);
  expect(fields.get(3)![0].toString()).toBe('1111111111111111111=');
  expect(fields.get(4)).toEqual([BigInt(now)]);
  expect(fields.get(5)![0].toString()).toBe('1111111=');
  const encrypted = fields.get(1)![0].toString() + fields.get(2)![0].toString();
  expect(encrypted).toBe(
    '1111111=rCuQ84aqa6bKVCvbrC/czOpOkFXlPNQ9Ub4WBZlqBV9FOJCuAUgfh3ImWo3GhTvchvPaqBou45ZEEhlnnCJZRg==',
  );
  expect(bodyParams()).toBe(`searchKeys=逐玉&page=1&pagesize=21${now}`);
  const headers = init!.headers as Record<string, string>;
  expect(headers.Accept).toBe('application/x-protobuf');
  expect(headers['Content-Type']).toBe('application/x-protobuf');
  const hex = JSON.parse(headers.publicParams).paramsData;
  expect(hex.slice(0, 32)).toBe('5ea68e70413b0f5bcc3045fdd2546b09');
  const params = JSON.parse(
    decrypt(Buffer.from(hex, 'hex'), 'ed5fdsgucxumegqa', true),
  );
  expect(params).toMatchObject({
    country: 'CN',
    vName: '1.0.0.3',
    pkg: 'com.juechufsh.android.xpg1',
    appName: '小苹果',
    vApp: '1003',
    plat: 'android',
    timestamp: now,
    random_str: '111111111111111=',
    uuid: '12345678123412341234123456789ABC',
    udid: '12345678123412341234123456789ABC',
    androidID: '',
  });
  expect(params.sig2 + params.sig3).toBe(
    'xShcTFHCyz2v1d0ACEOGBWb/Y2knepwhTCDNkQMNBQ0=',
  );
  expect(
    decrypt(
      Buffer.from(params.sig2 + params.sig3, 'base64'),
      'OC1A06E197EF10CF3F6058CA7A803B5E',
    ),
  ).toBe(`${now}111111111111111=`);
  expect(publicEncrypt).toHaveBeenCalledWith(
    expect.objectContaining({
      key: expect.objectContaining({
        type: 'public',
        asymmetricKeyType: 'rsa',
      }),
      padding: constants.RSA_PKCS1_PADDING,
    }),
    Buffer.from(`${now}111111111111111=1003`),
  );
});

it('搜索只取第一页，映射数字年份与封面缩略图，复用发布地址', async () => {
  expect(await adapter.searchFromGanfan(site, '逐玉')).toEqual([
    expect.objectContaining({
      id: '90185',
      title: '逐玉',
      desc: '逐玉简介',
      class: '古装,剧情,情,言情,国产,剧集',
      year: '2026',
      poster: 'https://img.example/thumb.jpg',
      series_status: 'ended',
      source: site.key,
      source_name: site.name,
      episodes: [],
      episodes_titles: [],
    }),
  ]);
  await adapter.searchFromGanfan(site, '逐玉');
  expect(jsonMock).toHaveBeenCalledTimes(1);
  expect(bytesMock).toHaveBeenCalledTimes(2);
  expect(jsonMock).toHaveBeenCalledWith(
    '干饭发布地址',
    site.api,
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});

it('搜索图片缺少缩略图时回落原图，空结果与无效非空响应分别处理', async () => {
  bytesMock.mockResolvedValueOnce(
    response(
      encode([
        [
          1,
          encode([
            [3, 1n],
            [5, '作品'],
            [2, encode([[1, 'https://img.example/a.jpg']])],
          ]),
        ],
      ]),
    ),
  );
  expect((await adapter.searchFromGanfan(site, '作品'))[0].poster).toBe(
    'https://img.example/a.jpg',
  );
  bytesMock.mockResolvedValueOnce(response(encode([])));
  await expect(adapter.searchFromGanfan(site, '无结果')).resolves.toEqual([]);
  bytesMock.mockResolvedValueOnce(
    response(encode([[1, encode([[5, '缺少编号']])]])),
  );
  await expect(adapter.searchFromGanfan(site, '缺少编号')).rejects.toThrow(
    '搜索响应无效',
  );
});

it('详情按 source_cn 分组保留线路和集序，m3u8/mp4 直出，其余按集懒解析', async () => {
  bytesMock.mockResolvedValue(detailResponse());
  const detail = await adapter.getDetailFromGanfan(site, '90185');
  expect(bodyParams()).toBe(`id=90185${now}`);
  expect(detail).toMatchObject({
    id: '90185',
    title: '逐玉',
    year: '2026',
    desc: '逐玉剧情',
    poster: 'https://img.example/path.jpg',
  });
  expect(detail.class).toBeUndefined();
  expect(detail.episode_groups).toEqual([
    { label: '超级无敌4k', count: 2 },
    { label: 'B超高清', count: 2 },
  ]);
  expect(detail.episodes_titles).toEqual(['1', '2', '1', '2']);
  expect(detail.episodes.slice(2)).toEqual([
    'https://cdn.example/one.m3u8',
    'https://cdn.example/two.mp4?quality=4k',
  ]);
  const parsed = parseLazyEpisodeUrl(detail.episodes[0]);
  expect(parsed).toEqual({ kind: 'ganfan', path: lazyPath });
  expect(
    JSON.parse(Buffer.from(parsed!.path.slice(6), 'base64url').toString()),
  ).toEqual(target);
  expect(bytesMock).toHaveBeenCalledTimes(1);
});

it('详情跳过云盘整条线路，其他线路与分组计数保持一致', async () => {
  bytesMock.mockResolvedValue(
    detailResponse([
      episode('1', 'yunpan', 'P蓝光', 'opaque-cloud-one'),
      episode('1', 'Ksvideo', '超级无敌4k', target.playUrl),
      episode('2', 'yunpan', 'P蓝光', 'opaque-cloud-two'),
    ]),
  );
  const detail = await adapter.getDetailFromGanfan(site, '90185');
  expect(detail.episode_groups).toEqual([{ label: '超级无敌4k', count: 1 }]);
  expect(detail.episodes).toEqual([buildLazyEpisodeUrl('ganfan', lazyPath)]);
  expect(detail.episodes_titles).toEqual(['1']);
  expect(bytesMock).toHaveBeenCalledTimes(1);
});

it.each(['hongguo', 'duanju'])(
  '只有 %s 懒解析条目时报告无可用剧集',
  async (source) => {
    bytesMock.mockResolvedValue(
      detailResponse([episode('1', source, source, 'opaque')]),
    );
    const result = adapter.getDetailFromGanfan(site, '90185');
    await expect(result).rejects.toBeInstanceOf(NoPlayableEpisodesError);
    await expect(result).rejects.toThrow('干饭暂无可用剧集');
  },
);

it.each([
  ['hongguo', 'duanju'],
  ['duanju', 'hongguo'],
])('%s 混合线路整条跳过，%s 纯直链按原集序保留', async (mixed, direct) => {
  const mp4 = 'https://cdn.example/one.mp4?quality=4k';
  const hls = 'http://cdn.example/two.m3u8';
  bytesMock.mockResolvedValue(
    detailResponse([
      episode('1', mixed, '混合线路', mp4),
      episode('2', mixed, '别名', 'https://cdn.example/resolve?id=1'),
      episode('3', mixed, '混合线路', hls),
      episode('2', direct, '直链', hls),
      episode('3', direct, '直链', ''),
      episode('1', direct, '直链', mp4),
      episode('1', 'yunpan', 'P蓝光', mp4),
    ]),
  );
  const detail = await adapter.getDetailFromGanfan(site, '90185');
  expect(detail.episode_groups).toEqual([{ label: '直链', count: 2 }]);
  expect(detail.episodes).toEqual([hls, mp4]);
  expect(detail.episodes_titles).toEqual(['2', '1']);
});

it('仅含云盘或明确空地址时报告无可用剧集', async () => {
  bytesMock.mockResolvedValue(
    detailResponse([
      episode('1', 'yunpan', 'P蓝光', 'opaque-cloud'),
      episode('1', 'Ksvideo', '超级无敌4k', ''),
    ]),
  );
  const result = adapter.getDetailFromGanfan(site, '90185');
  await expect(result).rejects.toBeInstanceOf(NoPlayableEpisodesError);
  await expect(result).rejects.toThrow('干饭暂无可用剧集');
});

it.each([
  () => [
    encode([
      [2, '1'],
      [9, 'Ksvideo'],
    ]),
  ],
  () => [
    encode([
      [2, '1'],
      [4, 1n],
      [9, 'Ksvideo'],
    ]),
  ],
  () => [episode('1', 'Ksvideo', '超级无敌4k', 'x'.repeat(6001))],
  () => [
    episode('1', 'yunpan', 'P蓝光', 'opaque-cloud'),
    episode('1', 'source.with.dot', '超级无敌4k', 'opaque'),
  ],
])('剧集字段或取址目标异常且无可用条目时报告上游错误 %#', async (entries) => {
  bytesMock.mockResolvedValue(detailResponse(entries()));
  const result = adapter.getDetailFromGanfan(site, '90185');
  await expect(result).rejects.toThrow('干饭剧集响应无效');
  await expect(result).rejects.not.toBeInstanceOf(NoPlayableEpisodesError);
});

it('跳过红果和短剧懒地址，RRSP 与单集直链排后，组内集序保持原样', async () => {
  bytesMock.mockResolvedValue(
    detailResponse([
      episode('1', 'bfzym3u8', 'B超高清', 'https://cdn.example/one.m3u8'),
      episode('2', 'RRSP', '人人', 'rrsp-two'),
      episode('1', 'Ksvideo', '超级无敌4k', target.playUrl),
      episode('1', 'hongguo', '蓝光原画', 'hongguo-one'),
      episode('1', 'RRSP', '人人', 'rrsp-one'),
      episode('2', 'Ksvideo', '超级无敌4k', 'opaque-two'),
      episode('2', 'duanju', '短剧', 'duanju-two'),
      episode('9', 'zijianm3u8', '自建', 'self-hosted-nine'),
    ]),
  );
  const detail = await adapter.getDetailFromGanfan(site, '90185');
  expect(detail.episode_group_kind).toBe('lines');
  expect(detail.episode_groups).toEqual([
    { label: '超级无敌4k', count: 2 },
    { label: '自建', count: 1 },
    { label: '人人', count: 2 },
    { label: 'B超高清', count: 1 },
  ]);
  expect(detail.episodes_titles).toEqual(['1', '2', '9', '2', '1', '1']);
  expect(
    detail.episodes.slice(0, -1).map((url) => {
      const path = parseLazyEpisodeUrl(url)!.path;
      return JSON.parse(Buffer.from(path.slice(6), 'base64url').toString())
        .playUrl;
    }),
  ).toEqual([
    target.playUrl,
    'opaque-two',
    'self-hosted-nine',
    'rrsp-two',
    'rrsp-one',
  ]);
  expect(detail.episodes.at(-1)).toBe('https://cdn.example/one.m3u8');
});

it('仅有单集直链组时保留该组', async () => {
  bytesMock.mockResolvedValue(
    detailResponse([
      episode('1', 'bfzym3u8', 'B超高清', 'https://cdn.example/one.m3u8'),
      episode('1', 'yunpan', 'P蓝光', 'opaque-cloud'),
    ]),
  );
  const detail = await adapter.getDetailFromGanfan(site, '90185');
  expect(detail.episode_groups).toEqual([{ label: 'B超高清', count: 1 }]);
  expect(detail.episodes).toEqual(['https://cdn.example/one.m3u8']);
});

it('单集作品的直链组保持上游顺序', async () => {
  bytesMock.mockResolvedValue(
    detailResponse([
      episode('正片', 'bfzym3u8', 'B超高清', 'https://cdn.example/one.m3u8'),
      episode('正片', 'Ksvideo', '超级无敌4k', target.playUrl),
    ]),
  );
  const detail = await adapter.getDetailFromGanfan(site, '90185');
  expect(detail.episode_groups).toEqual([
    { label: 'B超高清', count: 1 },
    { label: '超级无敌4k', count: 1 },
  ]);
  expect(detail.episodes[0]).toBe('https://cdn.example/one.m3u8');
});

it('详情跳过无法取址的剧集，交付的每个懒地址都能被解析', async () => {
  bytesMock.mockResolvedValue(
    detailResponse([
      episode('1', 'Ksvideo', '超级无敌4k', target.playUrl),
      episode('2', 'Ksvideo', '超级无敌4k', 'x'.repeat(6001)),
      episode('3', 'source.with.dot', '超级无敌4k', 'opaque-three'),
    ]),
  );
  const detail = await adapter.getDetailFromGanfan(site, '90185');
  expect(detail.episodes_titles).toEqual(['1']);
  expect(detail.episode_groups).toEqual([{ label: '超级无敌4k', count: 1 }]);
  bytesMock.mockResolvedValue(
    response(encode([[1, 'https://cdn.example/episode.m3u8']])),
  );
  for (const url of detail.episodes) {
    await expect(
      adapter.resolveGanfanEpisodeUrlByPath(
        site,
        parseLazyEpisodeUrl(url)!.path,
      ),
    ).resolves.toBe('https://cdn.example/episode.m3u8');
  }
});

it('详情缺失标题、剧集或作品编号时明确失败', async () => {
  await expect(adapter.getDetailFromGanfan(site, '../1')).rejects.toThrow(
    '作品编号',
  );
  expect(bytesMock).not.toHaveBeenCalled();
  bytesMock.mockResolvedValueOnce(response(encode([])));
  const invalid = adapter.getDetailFromGanfan(site, '90185');
  await expect(invalid).rejects.toThrow('详情响应无效');
  await expect(invalid).rejects.not.toBeInstanceOf(NoPlayableEpisodesError);
  bytesMock.mockResolvedValueOnce(detailResponse([]));
  await expect(
    adapter.getDetailFromGanfan(site, '90185'),
  ).rejects.toBeInstanceOf(NoPlayableEpisodesError);
});

it('懒路径白名单拒绝越界长度、转义、填充和路径分隔符', () => {
  expect(parseLazyEpisodeUrl(buildLazyEpisodeUrl('ganfan', lazyPath))).toEqual({
    kind: 'ganfan',
    path: lazyPath,
  });
  for (const suffix of [
    '',
    'a='.repeat(3),
    'a/b',
    'a+b',
    '%20',
    'a?b',
    'a#b',
    'a'.repeat(8193),
  ]) {
    expect(
      parseLazyEpisodeUrl(buildLazyEpisodeUrl('ganfan', `/play/${suffix}`)),
    ).toBeNull();
  }
});

it.each([
  null,
  [],
  {},
  { vodPlayFrom: 'Ksvideo', playUrl: 1 },
  { vodPlayFrom: 'x&y', playUrl: 'id' },
  { ...target, extra: 1 },
  { ...target, playUrl: '' },
  { ...target, playUrl: '\u0000' },
])('解析前严格校验 JSON 字段 (%j)', async (value) => {
  await expect(
    adapter.resolveGanfanEpisodeUrlByPath(site, pathFor(value)),
  ).rejects.toThrow('集数地址');
  expect(jsonMock).not.toHaveBeenCalled();
  expect(bytesMock).not.toHaveBeenCalled();
});
it.each(['/play/a', '/play/!!!!', '/play/bm90LWpzb24'])(
  '拒绝非法编码与 JSON (%s)',
  async (path) => {
    await expect(
      adapter.resolveGanfanEpisodeUrlByPath(site, path),
    ).rejects.toThrow('集数地址');
  },
);

it('同集并发取址合并，仅合并在途请求，成功返回签名 HTTP(S) 地址', async () => {
  const url = 'https://cdn.example/episode.m3u8?pkey=redacted';
  bytesMock.mockResolvedValue(response(encode([[1, url]])));
  expect(
    await Promise.all([
      adapter.resolveGanfanEpisodeUrlByPath(site, lazyPath),
      adapter.resolveGanfanEpisodeUrlByPath(site, lazyPath),
    ]),
  ).toEqual([url, url]);
  expect(bytesMock).toHaveBeenCalledTimes(1);
  expect(bodyParams()).toBe(`vodPlayFrom=Ksvideo&playUrl=opaque-episode${now}`);
  // 只读查询，出口建连后断开时允许换出口重放二进制正文
  expect(bytesMock.mock.calls[0][2]).toMatchObject({
    retrySafeReadOnlyBody: true,
  });
  expect(validateProxyUrlForRequest).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  await adapter.resolveGanfanEpisodeUrlByPath(site, lazyPath);
  expect(bytesMock).toHaveBeenCalledTimes(2);
});

it('取址响应含媒体请求头时记录线路和头名，不记录令牌值', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  bytesMock.mockResolvedValue(
    response(
      encode([
        [1, 'https://cdn.example/1.m3u8'],
        [
          6,
          encode([
            [1, 'Authorization'],
            [2, 'secret-token'],
          ]),
        ],
      ]),
    ),
  );
  await adapter.resolveGanfanEpisodeUrlByPath(site, lazyPath);
  expect(warn).toHaveBeenCalledWith('[ganfan.playback-headers]', {
    source: 'Ksvideo',
    names: ['Authorization'],
  });
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-token');
});

it.each([
  '',
  'opaque-id',
  'javascript:alert(1)',
  'ftp://example.com/a.mp4',
  'https://user:pass@cdn.example/a.mp4',
])('取址拒绝非 HTTP(S) 或带凭据地址 (%s)', async (url) => {
  bytesMock.mockResolvedValue(response(encode([[1, url]])));
  await expect(
    adapter.resolveGanfanEpisodeUrlByPath(site, lazyPath),
  ).rejects.toThrow('播放地址无效');
});

it('最终播放地址沿用 SSRF 校验', async () => {
  bytesMock.mockResolvedValue(
    response(encode([[1, 'http://127.0.0.1/video.m3u8']])),
  );
  jest
    .mocked(validateProxyUrlForRequest)
    .mockImplementation(async (url) =>
      url.includes('127.0.0.1')
        ? { ok: false, reason: 'Blocked destination' }
        : { ok: true, url },
    );
  await expect(
    adapter.resolveGanfanEpisodeUrlByPath(site, lazyPath),
  ).rejects.toThrow('播放地址不可用');
});

it.each([
  null,
  {},
  { domain: 1 },
  { domain: 'file:///root' },
  { domain: 'https://example.com/path' },
  { domain: 'https://example.com?x=1' },
  { domain: 'https://user:pass@example.com' },
  { domain: 'not-a-url' },
])('发布地址只接受无路径与凭据的 HTTP(S) origin (%j)', async (data) => {
  jsonMock.mockResolvedValue(data);
  await expect(adapter.searchFromGanfan(site, '逐玉')).rejects.toThrow(
    '发布地址返回的域名无效',
  );
  expect(bytesMock).not.toHaveBeenCalled();
});
it('发布地址的公网目标校验失败时停止业务请求', async () => {
  jest
    .mocked(validateProxyUrlForRequest)
    .mockResolvedValue({ ok: false, reason: 'Blocked destination' });
  await expect(adapter.searchFromGanfan(site, '逐玉')).rejects.toThrow(
    '发布地址返回的域名不可用',
  );
  expect(bytesMock).not.toHaveBeenCalled();
});

it('并发首次搜索合并发布请求，十分钟后重新读取', async () => {
  await Promise.all([
    adapter.searchFromGanfan(site, '逐玉'),
    adapter.searchFromGanfan(site, '逐玉'),
  ]);
  expect(jsonMock).toHaveBeenCalledTimes(1);
  jest.spyOn(Date, 'now').mockReturnValue(now + 10 * 60 * 1000);
  await adapter.searchFromGanfan(site, '逐玉');
  expect(jsonMock).toHaveBeenCalledTimes(2);
});

it('首次读取发布地址超时原样失败，不发业务请求', async () => {
  const timeout = new Error('干饭发布地址请求超时');
  jsonMock.mockRejectedValueOnce(timeout);
  await expect(adapter.searchFromGanfan(site, '逐玉')).rejects.toBe(timeout);
  expect(bytesMock).not.toHaveBeenCalled();
});

describe('干饭发布地址过期刷新', () => {
  const expiredAt = now + 10 * 60 * 1000;

  beforeEach(async () => {
    await adapter.searchFromGanfan(site, '逐玉');
    jest.mocked(Date.now).mockReturnValue(expiredAt);
    jsonMock.mockClear();
    bytesMock.mockClear();
  });

  it('刷新超时用旧入口取详情，退避三十秒后恢复刷新并切换新入口', async () => {
    jsonMock
      .mockRejectedValueOnce(new Error('干饭发布地址请求超时'))
      .mockResolvedValueOnce({ domain: 'https://new-api.example' });
    bytesMock.mockResolvedValueOnce(detailResponse());
    await expect(
      adapter.getDetailFromGanfan(site, '90185'),
    ).resolves.toMatchObject({
      title: '逐玉',
    });
    jest.mocked(Date.now).mockReturnValue(expiredAt + 29_999);
    await adapter.searchFromGanfan(site, '逐玉');
    expect(jsonMock).toHaveBeenCalledTimes(1);
    jest.mocked(Date.now).mockReturnValue(expiredAt + 30_000);
    await adapter.searchFromGanfan(site, '逐玉');
    expect(jsonMock).toHaveBeenCalledTimes(2);
    expect(bytesMock.mock.calls.map((call) => call[1])).toEqual([
      `${origin}/api/proto/v5/drama/getDetail`,
      `${origin}/api/proto/v5/drama/search`,
      'https://new-api.example/api/proto/v5/drama/search',
    ]);
  });

  it.each(['无效', '不可用'])('刷新返回%s域名时只请求旧入口', async (kind) => {
    if (kind === '无效') {
      jsonMock.mockResolvedValueOnce({ domain: 'not-a-url' });
    } else {
      jsonMock.mockResolvedValueOnce({ domain: 'http://127.0.0.1' });
      jest.mocked(validateProxyUrlForRequest).mockResolvedValueOnce({
        ok: false,
        reason: 'Blocked destination',
      });
    }
    await expect(adapter.searchFromGanfan(site, '逐玉')).resolves.toHaveLength(
      1,
    );
    expect(jsonMock).toHaveBeenCalledTimes(1);
    expect(bytesMock.mock.calls[0][1]).toBe(
      `${origin}/api/proto/v5/drama/search`,
    );
  });

  it('连续失败与退避均不能延长一小时的陈旧上限', async () => {
    const failure = new Error('干饭发布地址请求失败 (ECONNRESET)');
    jsonMock.mockRejectedValue(failure);
    await adapter.searchFromGanfan(site, '逐玉');
    const staleUntil = expiredAt + 60 * 60 * 1000;
    jest.mocked(Date.now).mockReturnValue(staleUntil - 1);
    await adapter.searchFromGanfan(site, '逐玉');
    jest.mocked(Date.now).mockReturnValue(staleUntil);
    await expect(adapter.searchFromGanfan(site, '逐玉')).rejects.toBe(failure);
    expect(jsonMock).toHaveBeenCalledTimes(3);
    expect(bytesMock).toHaveBeenCalledTimes(2);
  });

  it('发布与业务各耗时十秒后总预算耗尽，停止刷新和重试', async () => {
    jest.mocked(Date.now).mockRestore();
    jest.useFakeTimers().setSystemTime(expiredAt);
    jsonMock.mockImplementationOnce(async () => {
      jest.advanceTimersByTime(10_000);
      throw new Error('干饭发布地址请求超时');
    });
    bytesMock.mockImplementationOnce(async () => {
      jest.advanceTimersByTime(10_000);
      throw new Error('干饭请求超时');
    });
    await expect(adapter.searchFromGanfan(site, '逐玉')).rejects.toThrow(
      '干饭请求超时',
    );
    expect(bytesMock.mock.calls[0][2]?.signal?.aborted).toBe(true);
    expect(jsonMock).toHaveBeenCalledTimes(1);
    expect(bytesMock).toHaveBeenCalledTimes(1);
  });

  it('陈旧入口业务失败时跳过退避重读，重读失败沿用旧入口重试', async () => {
    jsonMock.mockRejectedValue(new Error('干饭发布地址请求失败 (ECONNRESET)'));
    bytesMock.mockRejectedValueOnce(new Error('干饭请求失败 (502)'));
    const results = await adapter.searchFromGanfan(site, '逐玉');
    expect(results).toHaveLength(1);
    expect(bytesMock.mock.calls.map((call) => call[1])).toEqual([
      `${origin}/api/proto/v5/drama/search`,
      `${origin}/api/proto/v5/drama/search`,
    ]);
    jest.mocked(Date.now).mockReturnValue(expiredAt + 29_999);
    await adapter.searchFromGanfan(site, '逐玉');
    expect(jsonMock).toHaveBeenCalledTimes(2);
  });

  it('陈旧入口业务失败时跳过退避重读，重读成功用新入口重试', async () => {
    jsonMock
      .mockRejectedValueOnce(new Error('干饭发布地址请求超时'))
      .mockResolvedValueOnce({ domain: 'https://new-api.example' });
    bytesMock.mockRejectedValueOnce(new Error('干饭请求失败 (502)'));
    await adapter.searchFromGanfan(site, '逐玉');
    expect(jsonMock).toHaveBeenCalledTimes(2);
    expect(bytesMock.mock.calls.map((call) => call[1])).toEqual([
      `${origin}/api/proto/v5/drama/search`,
      'https://new-api.example/api/proto/v5/drama/search',
    ]);
  });

  it('发布请求触发资源限额时原样抛出，不回退也不退避', async () => {
    const limit = new ResourceLimit();
    jsonMock.mockRejectedValueOnce(limit);
    await expect(adapter.searchFromGanfan(site, '逐玉')).rejects.toBe(limit);
    expect(bytesMock).not.toHaveBeenCalled();
    await adapter.searchFromGanfan(site, '逐玉');
    expect(jsonMock).toHaveBeenCalledTimes(2);
  });

  it('取消只退出当前等待，其他消费者仍共享本次刷新和回退', async () => {
    jsonMock.mockRejectedValueOnce(new Error('干饭发布地址请求超时'));
    const parent = new AbortController();
    const first = adapter.searchFromGanfan(site, '逐玉', parent.signal);
    const second = adapter.searchFromGanfan(site, '逐玉');
    const reason = new Error('cancelled');
    parent.abort(reason);
    await expect(first).rejects.toBe(reason);
    await expect(second).resolves.toHaveLength(1);
    expect(jsonMock).toHaveBeenCalledTimes(1);
    expect(jsonMock.mock.calls[0][2]?.signal?.aborted).toBe(false);
    expect(bytesMock).toHaveBeenCalledTimes(1);
  });
});

it('业务请求失败强制刷新发布地址，重新读取根地址后最多重试一次', async () => {
  jsonMock
    .mockResolvedValueOnce({ domain: origin })
    .mockResolvedValueOnce({ domain: 'https://new-api.example' });
  bytesMock
    .mockRejectedValueOnce(new Error('干饭请求失败 (503)'))
    .mockResolvedValueOnce(searchResponse());
  await expect(adapter.searchFromGanfan(site, '逐玉')).resolves.toHaveLength(1);
  expect(jsonMock).toHaveBeenCalledTimes(2);
  expect(bytesMock.mock.calls.map((call) => call[1])).toEqual([
    `${origin}/api/proto/v5/drama/search`,
    'https://new-api.example/api/proto/v5/drama/search',
  ]);
  bytesMock.mockRejectedValue(new Error('干饭请求失败 (502)'));
  await expect(adapter.searchFromGanfan(site, '逐玉')).rejects.toThrow('(502)');
  expect(bytesMock).toHaveBeenCalledTimes(4);
});

it('成功搜索省略 field3 时返回空结果，不重试且保留发布缓存', async () => {
  bytesMock.mockResolvedValue(Uint8Array.from(encode([[1, 200n]])).buffer);
  await expect(adapter.searchFromGanfan(site, '无结果')).resolves.toEqual([]);
  expect(bytesMock).toHaveBeenCalledTimes(1);
  expect(jsonMock).toHaveBeenCalledTimes(1);

  bytesMock.mockResolvedValue(searchResponse());
  await expect(adapter.searchFromGanfan(site, '逐玉')).resolves.toHaveLength(1);
  expect(bytesMock).toHaveBeenCalledTimes(2);
  expect(jsonMock).toHaveBeenCalledTimes(1);
});

it.each(['detail', 'episode'] as const)(
  '%s 缺失外层 field3 明确失败并仅重试一次',
  async (entry) => {
    bytesMock.mockResolvedValue(Uint8Array.from(encode([[1, 200n]])).buffer);
    const pending =
      entry === 'detail'
        ? adapter.getDetailFromGanfan(site, '90185')
        : adapter.resolveGanfanEpisodeUrlByPath(site, lazyPath);
    await expect(pending).rejects.toThrow('接口响应无效');
    expect(bytesMock).toHaveBeenCalledTimes(2);
  },
);

it('搜索的 field3 类型错误仍明确失败', async () => {
  bytesMock.mockResolvedValue(
    Uint8Array.from(
      encode([
        [1, 200n],
        [3, 0n],
      ]),
    ).buffer,
  );
  await expect(adapter.searchFromGanfan(site, '逐玉')).rejects.toThrow(
    '接口响应无效',
  );
  expect(bytesMock).toHaveBeenCalledTimes(2);
});

it('业务状态失败不会作为空搜索结果返回，重新发布后仍失败则报错', async () => {
  bytesMock.mockResolvedValue(
    Uint8Array.from(
      encode([
        [1, 500n],
        [2, 'sensitive-body'],
        [3, Buffer.alloc(0)],
      ]),
    ).buffer,
  );
  await expect(adapter.searchFromGanfan(site, '逐玉')).rejects.toThrow(
    '干饭接口响应失败',
  );
  expect(jsonMock).toHaveBeenCalledTimes(2);
  expect(bytesMock).toHaveBeenCalledTimes(2);
});

it('资源限额原样抛出且保持域名缓存', async () => {
  const limit = new ResourceLimit();
  bytesMock.mockRejectedValueOnce(limit);
  await expect(adapter.searchFromGanfan(site, '逐玉')).rejects.toBe(limit);
  expect(bytesMock).toHaveBeenCalledTimes(1);
  bytesMock.mockResolvedValue(searchResponse());
  await adapter.searchFromGanfan(site, '逐玉');
  expect(jsonMock).toHaveBeenCalledTimes(1);
});

it('消费者取消不取消另一个消费者共享的逐集回源', async () => {
  let finish!: (value: ArrayBuffer) => void;
  const loaded = new Promise<ArrayBuffer>((resolve) => {
    finish = resolve;
  });
  bytesMock.mockReturnValue(loaded);
  const parent = new AbortController();
  const first = adapter.resolveGanfanEpisodeUrlByPath(
    site,
    lazyPath,
    parent.signal,
  );
  const second = adapter.resolveGanfanEpisodeUrlByPath(site, lazyPath);
  const reason = new Error('cancelled');
  const assertion = expect(first).rejects.toBe(reason);
  parent.abort(reason);
  await assertion;
  finish(response(encode([[1, 'https://cdn.example/1.mp4']])));
  await expect(second).resolves.toBe('https://cdn.example/1.mp4');
  expect(bytesMock).toHaveBeenCalledTimes(1);
  expect(bytesMock.mock.calls[0][2]?.signal?.aborted).toBe(false);
});
