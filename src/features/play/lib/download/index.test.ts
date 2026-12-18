/** @jest-environment node */

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { filterM3U8AdsForSource } from '@/features/play/lib/ad-segment-detector';
import { resolveSourcePlaybackRoute } from '@/lib/proxy-modes';

import {
  type DownloadOptions,
  downloadVodEpisode,
  resolveDownloadFileName,
  sanitizeFileBaseName,
} from './index';

jest.mock('@/lib/proxy-modes', () => ({
  resolveSourcePlaybackRoute: jest.fn(),
}));
jest.mock('@/features/play/lib/ad-segment-detector', () => ({
  filterM3U8AdsForSource: jest.fn(),
}));
installCryptoPolyfill();
installWebPolyfills();
installStreamPolyfills();

const url = 'https://origin.example/index.m3u8';
const media = '#EXTM3U\n#EXTINF:1,\none.ts';
const fetchMock = jest.fn<Promise<Response>, [string, RequestInit?]>();
const originalFetch = globalThis.fetch;
const filter = jest.mocked(filterM3U8AdsForSource);
const resolver = jest.mocked(resolveSourcePlaybackRoute);
function mode(name: string, remembered = false) {
  resolver.mockResolvedValue({
    useServerProxy: name === 'server' || remembered,
    directManifest: name !== 'relay' && name !== 'server' && !remembered,
    allowAutoFallback: name === 'auto',
  });
}
function fixture(overrides: Partial<DownloadOptions> = {}) {
  const controller = new AbortController();
  const output: number[] = [];
  const sink = {
    write: jest.fn(async (chunk: Uint8Array) => {
      output.push(...chunk);
    }),
    close: jest.fn(async () => {}),
    abort: jest.fn(async () => {}),
  };
  const onProgress = jest.fn();
  const options = {
    url,
    sourceKey: 'test',
    allowProxy: false,
    adFilterEnabled: false,
    signal: controller.signal,
    fileBaseName: '影片',
    sinkFactory: () => sink,
    onProgress,
    ...overrides,
  };
  return {
    controller,
    output,
    sink,
    onProgress,
    options,
    run: () => downloadVodEpisode(options),
  };
}
function response(data: string | ArrayBuffer, finalUrl?: string) {
  const result = new Response(data);
  if (finalUrl) Object.defineProperty(result, 'url', { value: finalUrl });
  return result;
}
function failed(status: number) {
  return new Response(null, { status });
}
beforeEach(() => {
  jest.resetAllMocks();
  globalThis.fetch = fetchMock as typeof fetch;
  mode('browser');
  filter.mockImplementation((text) => text);
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.restoreAllMocks();
});

test('最高 BANDWIDTH 优先，使用每次重定向后的地址，并仅过滤媒体清单', async () => {
  const master =
    '#EXTM3U\n#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=900,BANDWIDTH=10\nlow.m3u8\n#EXT-X-STREAM-INF:CODECS="a,b",BANDWIDTH=99\nhi/index.m3u8';
  const final = 'https://cdn.example/dir/video.m3u8';
  const text = media + '\n#EXTINF:1,\nad.ts';
  filter.mockReturnValue(media);
  fetchMock
    .mockResolvedValueOnce(response(master, 'https://cdn.example/root.m3u8'))
    .mockResolvedValueOnce(response(text, final))
    .mockResolvedValueOnce(response('a'));
  const job = fixture({ adFilterEnabled: true });
  await expect(job.run()).resolves.toEqual({
    fileName: '影片.ts',
    route: 'direct',
    bytes: 1,
  });
  expect(fetchMock.mock.calls.map(([uri]) => uri)).toEqual([
    url,
    'https://cdn.example/hi/index.m3u8',
    'https://cdn.example/dir/one.ts',
  ]);
  expect(filter).toHaveBeenCalledTimes(1);
  expect(filter).toHaveBeenCalledWith(text, final, 'test');
});

test('AES-128 共用密钥，去广告后隐式 IV 按原媒体序号，支持显式 IV 和 NONE', async () => {
  const key = new Uint8Array(16).fill(17);
  const secret = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, [
    'encrypt',
  ]);
  async function encrypt(n: number, value: number) {
    const iv = new Uint8Array(16);
    new DataView(iv.buffer).setUint32(12, n);
    return crypto.subtle.encrypt(
      { name: 'AES-CBC', iv },
      secret,
      Uint8Array.of(value),
    );
  }
  const keyTag = '#EXT-X-KEY:METHOD=AES-128,URI="secret,k"';
  const text = `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:256\n${keyTag}\nad.ts\na\nb\n${keyTag},IV=0x0F\nc\n#EXT-X-KEY:METHOD=NONE\nd`;
  filter.mockReturnValue(text.replace('ad.ts\n', ''));
  const assets: Record<string, ArrayBuffer> = {
    'secret,k': key.buffer,
    a: await encrypt(257, 1),
    b: await encrypt(258, 2),
    c: await encrypt(15, 3),
    d: Uint8Array.of(4).buffer,
  };
  fetchMock
    .mockResolvedValueOnce(response(text))
    .mockImplementation(async (uri) => response(assets[uri.split('/').pop()!]));
  const job = fixture({ adFilterEnabled: true });
  await job.run();
  expect(job.output).toEqual([1, 2, 3, 4]);
  expect(
    fetchMock.mock.calls.filter(([uri]) => uri.endsWith('secret,k')),
  ).toHaveLength(1);
});

test('MAP 仅初始化一次，切换时在对应片前写入，预查只取清单', async () => {
  const text =
    '#EXTM3U\n#EXT-X-MAP:URI="1"\n2\n#EXT-X-MAP:URI="1"\n3\n#EXT-X-MAP:URI="4"\n5';
  fetchMock.mockImplementation(async (uri) =>
    response(uri === url ? text : uri.slice(-1)),
  );
  const job = fixture();
  await expect(resolveDownloadFileName(job.options)).resolves.toBe('影片.mp4');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await expect(job.run()).resolves.toEqual({
    fileName: '影片.mp4',
    bytes: 5,
    route: 'direct',
  });
  expect(String.fromCharCode(...job.output)).toBe('12345');
  expect(job.onProgress).toHaveBeenLastCalledWith(
    expect.objectContaining({ completed: 3, total: 3, bytes: 5 }),
  );
  expect(filter).not.toHaveBeenCalled();
});

test('不支持的加密不尝试代理', async () => {
  mode('auto');
  fetchMock.mockResolvedValueOnce(
    response('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="k"\na'),
  );
  await expect(fixture({ allowProxy: true }).run()).rejects.toThrow(
    '该视频加密方式不支持下载',
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('三片并发，首片慢时限制缓冲，乱序完成仍按序写入', async () => {
  const slow = Promise.withResolvers<Response>();
  const ready = Promise.withResolvers<void>();
  fetchMock
    .mockResolvedValueOnce(response('#EXTM3U\n1\n2\n3\n4'))
    .mockImplementation(async (uri) => {
      if (uri.endsWith('1')) return slow.promise;
      if (uri.endsWith('3')) ready.resolve();
      return response(uri.slice(-1));
    });
  const job = fixture();
  const result = job.run();
  await ready.promise;
  expect(fetchMock).toHaveBeenCalledTimes(4);
  expect(job.output).toEqual([]);
  slow.resolve(response('1'));
  await result;
  expect(String.fromCharCode(...job.output)).toBe('1234');
});

test('429、5xx、网络失败指数退避，重试三次', async () => {
  fetchMock
    .mockResolvedValueOnce(response(media))
    .mockResolvedValueOnce(failed(429))
    .mockResolvedValueOnce(failed(500))
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(response('x'));
  const timer = jest.spyOn(globalThis, 'setTimeout').mockImplementation(((
    callback: () => void,
  ) => {
    queueMicrotask(callback);
    return 1;
  }) as unknown as typeof setTimeout);
  await expect(fixture().run()).resolves.toMatchObject({ bytes: 1 });
  expect(timer.mock.calls.map(([, ms]) => ms)).toEqual([500, 1000, 2000]);
});

test('退避中取消，释放流、不再请求', async () => {
  mode('auto');
  fetchMock
    .mockResolvedValueOnce(response(media + '\ntwo.ts'))
    .mockResolvedValueOnce(response('x'))
    .mockResolvedValueOnce(failed(503));
  const job = fixture({ allowProxy: true });
  const result = job.run();
  await new Promise<void>((resolve) =>
    jest.requireActual('timers').setImmediate(resolve),
  );
  job.controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(job.sink.abort).toHaveBeenCalledTimes(1);
  expect(job.sink.close).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test.each(['browser', 'relay', 'server', 'auto'])(
  '%s 线路遵循代理开关',
  async (name) => {
    mode(name, name === 'auto');
    for (const allowProxy of [false, true]) {
      fetchMock.mockClear();
      if (name === 'server' && !allowProxy) {
        await expect(fixture().run()).rejects.toThrow('站点未开放代理下载');
        expect(fetchMock).not.toHaveBeenCalled();
        continue;
      }
      const uri =
        name === 'server'
          ? 'https://site.example/api/proxy/segment?sig=abc'
          : 'https://cdn.example/1.ts';
      fetchMock
        .mockResolvedValueOnce(
          response(`#EXTM3U\n${uri}`, 'https://site.example/api/proxy/m3u8'),
        )
        .mockResolvedValueOnce(response('x'));
      await expect(fixture({ allowProxy }).run()).resolves.toMatchObject({
        route: name === 'server' ? 'proxy' : 'direct',
      });
      const manifest = fetchMock.mock.calls[0][0];
      if (name === 'server') expect(manifest).toContain('forceServer=true');
      else if (name === 'relay') expect(manifest).toContain('allowCORS=true');
      else expect(manifest).toBe(url);
      expect(fetchMock.mock.calls[1][0]).toBe(uri);
    }
  },
);

test.each(['manifest', 'first'])(
  'auto %s 失败后重新请求代理清单，保留签名',
  async (stage) => {
    mode('auto');
    if (stage === 'first')
      fetchMock
        .mockResolvedValueOnce(response(media))
        .mockResolvedValueOnce(failed(403));
    else fetchMock.mockRejectedValueOnce(new TypeError());
    const signed = 'https://site.example/api/proxy/segment?sig=xyz';
    fetchMock
      .mockResolvedValueOnce(
        response(`#EXTM3U\n${signed}`, 'https://site.example/api/proxy/m3u8'),
      )
      .mockResolvedValueOnce(response('x'));
    await expect(fixture({ allowProxy: true }).run()).resolves.toMatchObject({
      route: 'proxy',
    });
    expect(fetchMock.mock.calls.at(-2)?.[0]).toContain('forceServer=true');
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(signed);
  },
);

test.each(['browser', 'relay', 'auto'])(
  '%s 直连 403 不重试且无权回落',
  async (name) => {
    mode(name);
    fetchMock
      .mockResolvedValueOnce(response(media, url))
      .mockResolvedValueOnce(failed(403));
    await expect(
      fixture({ allowProxy: name !== 'auto' }).run(),
    ).rejects.toThrow(
      name === 'auto' ? '直连下载失败，站点未开放代理下载' : '403',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  },
);

test('auto 后续分片 404 不回落', async () => {
  mode('auto');
  fetchMock
    .mockResolvedValueOnce(response(media + '\ntwo.ts'))
    .mockResolvedValueOnce(response('x'))
    .mockResolvedValueOnce(failed(404));
  const job = fixture({ allowProxy: true });
  await expect(job.run()).rejects.toThrow('404');
  expect(job.sink.abort).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test.each(['server', 'auto'])('%s 服务器中转暂停时禁用代理', async (name) => {
  mode(name);
  fetchMock.mockResolvedValueOnce(failed(403));
  await expect(
    fixture({ allowProxy: true, proxyPaused: true }).run(),
  ).rejects.toThrow('服务器中转流量已暂停');
  expect(fetchMock).toHaveBeenCalledTimes(name === 'server' ? 0 : 1);
});

test('MP4 直连失败回落分片代理，按 Content-Range 续传并流式写入', async () => {
  mode('auto');
  fetchMock
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(
      new Response('ab', {
        status: 206,
        headers: { 'content-range': 'bytes 0-1/3' },
      }),
    )
    .mockResolvedValueOnce(
      new Response('c', {
        status: 206,
        headers: { 'content-range': 'bytes 2-2/3' },
      }),
    );
  const job = fixture({ url: 'https://cdn.example/a.mp4', allowProxy: true });
  await expect(job.run()).resolves.toEqual({
    fileName: '影片.mp4',
    route: 'proxy',
    bytes: 3,
  });
  expect(job.sink.write).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1][0]).toContain('/api/proxy/segment?');
  expect(fetchMock.mock.calls[2][1]?.headers).toEqual({ Range: 'bytes=2-' });
  expect(job.onProgress).toHaveBeenLastCalledWith({
    route: 'proxy',
    bytes: 3,
    totalBytes: 3,
    total: 1,
    completed: 1,
  });
});

test('去除文件名非法字符、保留集号，处理空名与长度', () => {
  expect(sanitizeFileBaseName('\\/:*?"<>|\x01影片 第3集. ')).toBe('影片 第3集');
  expect(sanitizeFileBaseName('...')).toBe('视频');
  expect(sanitizeFileBaseName('NUL')).toBe('_NUL');
  expect(sanitizeFileBaseName('中'.repeat(180))).toHaveLength(100);
});
