import {
  clearPreloadedPlaylist,
  hasPreloadedPlaylist,
  storePreloadedPlaylist,
  takePreloadedPlaylist,
} from '@/features/play/lib/preloadedPlaylist';
import { createHlsLoaderClass } from '@/lib/player-runtime';

const url = 'https://cdn.example/master.m3u8';
const level = 'https://cdn.example/level.m3u8';
const now = 1_800_000_000_000;
function put(
  requestUrl = url,
  finalUrl = requestUrl,
  size = 50,
  manifestUrl = requestUrl,
) {
  storePreloadedPlaylist('demo', manifestUrl, {
    requestUrl,
    url: finalUrl,
    text: '#EXTM3U\n'.padEnd(size),
    ttfbMs: 15,
    transferMs: 5,
  });
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => {
  clearPreloadedPlaylist();
  jest.restoreAllMocks();
});

it('不跨源、线路和参数，保留原始参数顺序', () => {
  const proxy = `http://localhost/api/proxy/m3u8?url=${encodeURIComponent(url)}&forceServer=true`;
  put(proxy);
  expect(hasPreloadedPlaylist('other', proxy)).toBe(false);
  expect(hasPreloadedPlaylist('demo', url)).toBe(false);
  expect(hasPreloadedPlaylist('demo', proxy + '&icetv-switch=episode')).toBe(
    false,
  );
  expect(
    hasPreloadedPlaylist('demo', proxy.replace('forceServer', 'allowCORS')),
  ).toBe(false);
  expect(
    hasPreloadedPlaylist(
      'demo',
      `http://localhost/api/proxy/m3u8?forceServer=true&url=${encodeURIComponent(url)}`,
    ),
  ).toBe(false);
  expect(hasPreloadedPlaylist('demo', proxy)).toBe(true);
});

it('120 秒到期，签名按请求、最终地址与代理内层地址取更早到期时间', () => {
  const signed = `${url}?expires=${now / 1000 + 45}`;
  const proxy = `http://localhost/api/proxy/m3u8?url=${encodeURIComponent(signed)}`;
  for (const [request, final, ttl] of [
    [url, url, 120000],
    [url, signed, 15000],
    [signed, url, 15000],
    [proxy, proxy, 15000],
  ] as const) {
    jest.mocked(Date.now).mockReturnValue(now);
    put(request, final);
    jest.mocked(Date.now).mockReturnValue(now + ttl - 1);
    expect(hasPreloadedPlaylist('demo', request)).toBe(true);
    jest.mocked(Date.now).mockReturnValue(now + ttl);
    expect(takePreloadedPlaylist('demo', request)).toBeUndefined();
  }
  put(url, signed);
  expect(hasPreloadedPlaylist('demo', url)).toBe(false);
});

it('仅保留一组，主子清单合计不超过 1 MiB', () => {
  put(level);
  put();
  expect(hasPreloadedPlaylist('demo', level)).toBe(false);
  put(level, level, 1024 * 1024, url);
  const take = takePreloadedPlaylist('demo', url)!;
  expect(take('manifest', url)).toBeDefined();
  expect(take('level', level)).toBeUndefined();
  put(url, url, 1024 * 1024 + 1);
  expect(hasPreloadedPlaylist('demo', url)).toBe(false);
});

it.each([
  ['manifest', url],
  ['level', level + '?other'],
])('重载或切档后放弃剩余子清单 %s', (type, request) => {
  put();
  put(level, level, 50, url);
  const take = takePreloadedPlaylist('demo', url)!;
  expect(take('manifest', url)).toBeDefined();
  expect(take(type, request)).toBeUndefined();
  expect(take('level', level)).toBeUndefined();
});

it.each(['abort', 'destroy'] as const)(
  '%s 后不交付，重试走网络',
  async (cancel) => {
    put();
    const load = jest.fn();
    const Loader = createHlsLoaderClass(
      class {
        load = load;
        stats = { loading: {} };
      },
      { takePlaylist: takePreloadedPlaylist('demo', url) },
    );
    const loader = new Loader({});
    const onSuccess = jest.fn();
    const context = { type: 'manifest', url };
    loader.load(context, {}, { onSuccess });
    loader[cancel]!();
    await Promise.resolve();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    new Loader({}).load(context, {}, { onSuccess });
    expect(load).toHaveBeenCalledTimes(1);
  },
);

it('回填预载时序并使用原始响应地址，消费后重建也不能再取', async () => {
  put(url, level);
  const Loader = createHlsLoaderClass(
    class {
      load = jest.fn();
      stats = { loading: {} };
    },
    { takePlaylist: takePreloadedPlaylist('demo', url) },
  );
  const onSuccess = jest.fn();
  new Loader({}).load({ type: 'manifest', url }, {}, { onSuccess });
  expect(takePreloadedPlaylist('demo', url)).toBeUndefined();
  await Promise.resolve();
  const [response, stats] = onSuccess.mock.calls[0];
  expect(response.url).toBe(level);
  expect(stats.loading.end - stats.loading.first).toBeCloseTo(5);
  expect(stats.loading.first - stats.loading.start).toBeCloseTo(15);
});
