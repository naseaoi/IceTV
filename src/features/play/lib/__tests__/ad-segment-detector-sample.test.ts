import * as fs from 'fs';
import * as path from 'path';

import { filterM3U8AdsForSource } from '@/features/play/lib/ad-segment-detector';

const ORIGIN = 'https://cdn.ryplay.example/rycj/episode-8/2000k/hls/index.m3u8';

function fixturePath(name: string): string {
  return path.join(
    process.cwd(),
    'src',
    'features',
    'play',
    'lib',
    '__tests__',
    'fixtures',
    name,
  );
}

function sumExtinfDurations(content: string): number {
  return Array.from(content.matchAll(/^#EXTINF:([\d.]+),/gm)).reduce(
    (total, match) => total + Number.parseFloat(match[1]),
    0,
  );
}

describe('ad-segment-detector rycj 源站样本回归', () => {
  test('删除等长广告并保留全部正片和片尾分片', async () => {
    const m3u8 = fs.readFileSync(fixturePath('rycj-episode-8.m3u8'), 'utf8');
    const result = await filterM3U8AdsForSource(m3u8, ORIGIN, 'rycj');

    expect(m3u8.match(/ad_\d+\.ts/g)).toHaveLength(5);
    expect(result).not.toMatch(/ad_\d+\.ts/);
    expect(result.match(/content_\d+_\d+\.ts/g)).toHaveLength(40);

    for (let segment = 0; segment < 8; segment += 1) {
      for (let fragment = 0; fragment < 5; fragment += 1) {
        expect(result).toContain(`content_${segment}_${fragment}.ts`);
      }
    }

    expect(result).toContain('#EXTINF:0.834222,\ncontent_7_4.ts');
    expect(sumExtinfDurations(m3u8) - sumExtinfDurations(result)).toBeCloseTo(
      20,
      6,
    );
    expect(result).not.toContain('#EXT-X-DISCONTINUITY');
  });

  test('删除片尾 25fps 网格广告并保留最后一段正片', async () => {
    const m3u8 = fs.readFileSync(fixturePath('rycj-episode-12.m3u8'), 'utf8');
    const result = await filterM3U8AdsForSource(
      m3u8,
      ORIGIN.replace('episode-8', 'episode-12'),
      'rycj',
    );

    expect(m3u8.match(/tail_ad_\d+\.ts/g)).toHaveLength(3);
    expect(result).not.toMatch(/(mid|tail)_ad_\d+\.ts/);
    expect(result.match(/content_\d+_\d+\.ts/g)).toHaveLength(
      m3u8.match(/content_\d+_\d+\.ts/g)!.length,
    );
    expect(result).toContain(
      '#EXTINF:1.126200,\ncontent_72_3.ts\n#EXT-X-ENDLIST',
    );
    expect(sumExtinfDurations(m3u8) - sumExtinfDurations(result)).toBeCloseTo(
      33.16,
      6,
    );
    expect(result).not.toContain('#EXT-X-DISCONTINUITY');
  });

  test('25fps 正片只删已知广告模板，保留整秒切片的正片与片尾字幕', () => {
    const m3u8 = fs.readFileSync(
      fixturePath('rycj-episode-1-25fps.m3u8'),
      'utf8',
    );
    const result = filterM3U8AdsForSource(
      m3u8,
      ORIGIN.replace('episode-8', 'episode-1'),
      'rycj',
    );

    expect(m3u8.match(/(mid|tail)_ad_\d+\.ts/g)).toHaveLength(8);
    expect(result).not.toMatch(/(mid|tail)_ad_\d+\.ts/);
    expect(result.match(/content_\d+_\d+\.ts/g)).toHaveLength(
      m3u8.match(/content_\d+_\d+\.ts/g)!.length,
    );
    expect(result).not.toContain('#EXT-X-DISCONTINUITY');
  });

  test('块时长离散时删除中插与片尾网格广告，保留 23.976fps 整帧正片', () => {
    const m3u8 = fs.readFileSync(
      fixturePath('rycj-episode-11-irregular-blocks.m3u8'),
      'utf8',
    );
    const result = filterM3U8AdsForSource(
      m3u8,
      ORIGIN.replace('episode-8', 'episode-11'),
      'rycj',
    );

    expect(m3u8.match(/(mid|tail)_ad_\d+\.ts/g)).toHaveLength(8);
    expect(result).not.toMatch(/(mid|tail)_ad_\d+\.ts/);
    expect(result.match(/content_\d+_\d+\.ts/g)).toHaveLength(
      m3u8.match(/content_\d+_\d+\.ts/g)!.length,
    );
    expect(result).toContain('#EXTINF:4.004000,\ncontent_22_0.ts');
    expect(sumExtinfDurations(m3u8) - sumExtinfDurations(result)).toBeCloseTo(
      32.04,
      6,
    );
    expect(result).not.toContain('#EXT-X-DISCONTINUITY');
  });
});

describe('ad-segment-detector czzy 源站样本回归', () => {
  const origin = 'https://play.czzy.example/play/689/e2/index.m3u8';

  test('保留片头、片尾等全部短区间并重建为连续清单', () => {
    const m3u8 = fs.readFileSync(fixturePath('czzy-episode-2.m3u8'), 'utf8');
    const result = filterM3U8AdsForSource(m3u8, origin, 'czzy');

    expect(m3u8.match(/#EXT-X-DISCONTINUITY/g)).toHaveLength(57);
    expect(result).not.toContain('#EXT-X-DISCONTINUITY');
    expect(result.match(/^content_\d+_\d+\.ts$/gm)).toEqual(
      m3u8.match(/^content_\d+_\d+\.ts$/gm),
    );
    expect(sumExtinfDurations(result)).toBeCloseTo(sumExtinfDurations(m3u8), 6);
    expect(result).toContain('#EXT-X-ENDLIST');
  });

  test('区间稀少的清单原样返回，不删短区间也不移除 DISCONTINUITY', () => {
    const block = (name: string, count: number) =>
      [
        '#EXT-X-DISCONTINUITY',
        ...Array.from(
          { length: count },
          (_, index) => `#EXTINF:4.004000,\n${name}_${index}.ts`,
        ),
      ].join('\n');
    const m3u8 = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:7',
      block('head', 74),
      block('body', 300),
      block('tail', 11),
      '#EXT-X-ENDLIST',
    ].join('\n');

    expect(filterM3U8AdsForSource(m3u8, origin, 'czzy')).toBe(m3u8);
  });
});

describe('ad-segment-detector zuid 广州风云精简清单', () => {
  const origin = 'https://v15.zuidazym3u8.com/index.m3u8';
  const block = (name: string, count: number, last = 2, alternate = false) => {
    const host = alternate ? 'yyv15.qwe132456.cc' : 'snv15.tscjzy.com';
    return Array.from(
      { length: count },
      (_, i) =>
        `#EXTINF:${i === count - 1 ? last : 2},\nhttps://${host}/hls/${name}_${i}.ts`,
    ).join('\n');
  };
  const parts = [
    block('head', 1),
    block('body', 18),
    block('switch', 7, 2, true),
    block('insert', 15, 1.28, true),
    block('resume', 6, 2, true),
    block('end', 11),
    block('tail', 2, 0.96),
  ];
  const playlist = (blocks: string[]) =>
    `#EXTM3U\n${blocks.join('\n#EXT-X-DISCONTINUITY\n')}\n#EXT-X-ENDLIST`;
  const input = playlist(parts);

  test.each([false, true])(
    '只删 29.28 秒中插并移除随机断点，代理=%s',
    (proxy) => {
      const rewrite = (text: string) =>
        proxy
          ? text.replace(
              /^https:.*$/gm,
              (url) => `/api/proxy/segment?url=${encodeURIComponent(url)}`,
            )
          : text;
      const output = filterM3U8AdsForSource(rewrite(input), origin, 'zuid');
      const expected = playlist([parts.filter((_, i) => i !== 3).join('\n')]);
      expect(output).toBe(rewrite(expected));
      expect(
        sumExtinfDurations(input) - sumExtinfDurations(output),
      ).toBeCloseTo(29.28);
    },
  );

  test('字节范围分片保留原文，避免广告的范围标签落到下一片', () => {
    const text = input.replaceAll(
      '\nhttps://',
      '\n#EXT-X-BYTERANGE:100@0\nhttps://',
    );
    expect(filterM3U8AdsForSource(text, origin, 'zuid')).toBe(text);
  });

  test('切换初始化段时保留原始时间轴', () => {
    const text = playlist([
      `#EXT-X-MAP:URI="first.mp4"\n${parts[0]}`,
      `#EXT-X-MAP:URI="second.mp4"\n${parts[1]}`,
      ...parts.slice(2),
    ]);
    expect(filterM3U8AdsForSource(text, origin, 'zuid')).toBe(text);
  });

  test('亚毫秒舍入差不会把整段正片当成残片块删除', () => {
    const text = playlist([parts[0], block('body', 40, 1.999999), parts[6]]);
    expect(filterM3U8AdsForSource(text, origin, 'zuid')).toContain(
      'body_39.ts',
    );
  });

  test('无断点或固定切片布局不成立时保留原文', () => {
    for (const text of [
      playlist([parts.join('\n')]),
      input.replace(
        '2,\nhttps://snv15.tscjzy.com/hls/body_3',
        '1,\nhttps://snv15.tscjzy.com/hls/body_3',
      ),
      playlist([parts[0], parts[3], parts[6]]),
      playlist([parts[0], block('partial', 8, 1), ...parts.slice(1)]),
    ]) {
      expect(filterM3U8AdsForSource(text, origin, 'zuid')).toBe(text);
    }
  });
});

test('rycj 新聊斋仅删除中插，保留与模板重合的连续片尾字幕', () => {
  const block = (name: string, last: number) =>
    [4, 4, 4, 4, 4, last]
      .map((d, i) => `#EXTINF:${d},\n${name}_${i}.ts`)
      .join('\n');
  const input = [
    '#EXTM3U',
    [
      block('start', 3.04),
      block('insert', 1),
      ...Array.from({ length: 5 }, (_, i) => block(`credits${i}`, 4)),
      block('tail', 1),
    ].join('\n#EXT-X-DISCONTINUITY\n'),
    '#EXT-X-ENDLIST',
  ].join('\n');
  const result = filterM3U8AdsForSource(input, ORIGIN, 'rycj');
  expect(result).not.toContain('insert_');
  expect(result).toContain(block('tail', 1));
  expect(sumExtinfDurations(input) - sumExtinfDurations(result)).toBeCloseTo(
    21,
  );
});

test('通用策略按清单地址统一相对、绝对和代理分片目录', () => {
  const origin = 'https://cdn.example/hls/index.m3u8';
  const input = [
    '#EXTM3U',
    '#EXTINF:40,\nfirst.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:20,\n/hls/bridge.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:40,\nlast.ts',
  ].join('\n');
  const proxy = input.replace(
    /^[^#].*\.ts$/gm,
    (uri) =>
      `/api/proxy/segment?url=${encodeURIComponent(new URL(uri, origin).href)}`,
  );
  for (const text of [input, proxy])
    expect(filterM3U8AdsForSource(text, origin, 'other')).toBe(text);
});

test('rycj 重复模板片尾不会被帧网格再次删除', () => {
  const block = (name: string, durations: number[]) =>
    durations.map((d, i) => `#EXTINF:${d},\n${name}_${i}.ts`).join('\n');
  const template = [4, 4, 4, 4, 3.88];
  const input = [
    '#EXTM3U',
    [
      block('body', Array(30).fill(4.125)),
      block('insert', template),
      block('credits', Array(5).fill(4)),
      block('tail', template),
    ].join('\n#EXT-X-DISCONTINUITY\n'),
    '#EXT-X-ENDLIST',
  ].join('\n');
  const output = filterM3U8AdsForSource(input, ORIGIN, 'rycj');
  expect(output).not.toContain('insert_');
  expect(output).toContain(block('tail', template));
});
