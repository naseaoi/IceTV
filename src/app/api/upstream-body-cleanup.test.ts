/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import {
  fetchResponseThroughProxy,
  getProxyUrlForTarget,
} from '@/lib/http-proxy-json';
import { recordSourceProxyFailure } from '@/lib/source-proxy-failures.server';

installStreamPolyfills();
jest.mock('@/lib/source-proxy-failures.server', () => ({
  recordSourceProxyFailure: jest.fn(),
}));
jest.mock('@/lib/dev-proxy', () => ({ isDevProxyActive: () => false }));
const mockNetwork = jest.fn();
jest.mock('@/lib/upstream-proxy-pool.server', () => ({
  ...jest.requireActual('@/lib/upstream-proxy-pool.server'),
  fetchViaUpstreamRoute: (...args: unknown[]) => mockNetwork(...args),
}));
const mockFetch = jest.fn();
const mockAuthorize = jest.fn().mockResolvedValue(null);
const mockValidate = jest.fn(async (url: string) => ({ ok: true, url }));
const mockAuthorization = jest.fn(async () => ({
  authorized: true,
  via: 'session',
  username: 'owner',
}));

jest.mock('@/lib/api-auth', () => ({
  isGuardFailure: () => false,
  requireActiveUser: async () => ({ username: 'owner' }),
  requireOwner: async () => ({ username: 'owner' }),
  getOptionalActiveUser: async () => ({ username: 'owner' }),
}));
jest.mock('@/lib/config', () => ({
  getConfigForRead: async () => ({
    SiteConfig: { EnableLiveEntry: true },
    LiveConfig: [{ key: 'live', url: 'https://example.com/live.m3u' }],
  }),
}));
jest.mock('@/features/live/lib/live', () => ({
  isLiveEntryEnabledInConfig: () => true,
}));
jest.mock('@/lib/live-access.server', () => ({
  canUserWatchLive: async () => true,
}));
jest.mock('@/lib/proxy-auth', () => ({
  authorizeProxyRequest: (...args: unknown[]) => mockAuthorize(...args),
  resolveProxyAuthorization: () => mockAuthorization(),
}));
jest.mock('@/lib/url-guard', () => ({
  fetchWithUrlGuard: (...args: unknown[]) => mockFetch(...args),
  validateProxyUrlForRequest: (url: string) => mockValidate(url),
  UrlValidationError: class extends Error {},
}));
jest.mock('@/lib/http-proxy-json', () => ({
  getProxyUrlForTarget: jest.fn(),
  fetchResponseThroughProxy: jest.fn(),
}));
jest.mock('@/lib/config-subscription', () => ({
  decodeConfigSubscriptionContent: jest.fn(),
  readConfigSubscriptionText: jest.fn(),
}));
jest.mock('@/lib/server-proxy-guard', () => ({
  recordServerProxyFailure: jest.fn(),
  requireServerProxyQuota: () => null,
}));
jest.mock('@/lib/cover-image-resize', () => ({
  CoverImageResizeParamError: class extends Error {},
  parseCoverImageResizeOptions: () => null,
  downloadAndResizeCoverImage: jest.fn(),
  MAX_COVER_IMAGE_BYTES: 10 * 1024 * 1024,
}));
jest.mock('@/lib/cover-image-resize-cache.server', () => ({
  loadResizedCoverImage: jest.fn(),
}));

const keyRoute =
  require('./proxy/key/route') as typeof import('./proxy/key/route');
const logoRoute =
  require('./proxy/logo/route') as typeof import('./proxy/logo/route');
const precheckRoute =
  require('./live/precheck/route') as typeof import('./live/precheck/route');
const subscriptionRoute =
  require('./admin/config_subscription/fetch/route') as typeof import('./admin/config_subscription/fetch/route');
const imageRoute =
  require('./image-proxy/route') as typeof import('./image-proxy/route');
const request = {
  signal: new AbortController().signal,
  url: 'http://localhost/api/proxy?url=https://example.com/image.jpg&source=live',
  json: async () => ({ url: 'https://example.com/config' }),
} as NextRequest;

it.each([
  ['key', keyRoute.GET, 503],
  ['logo', logoRoute.GET, 502],
  ['precheck', precheckRoute.GET, 500],
  ['subscription', subscriptionRoute.POST, 503],
] as const)(
  '%s 错误响应取消正文且保持状态码',
  async (_name, handle, status) => {
    const cancel = jest.fn().mockRejectedValue(new Error('cancel failed'));
    mockFetch.mockResolvedValue({
      ok: false,
      status: 503,
      headers: new Headers(),
      statusText: 'Unavailable',
      body: { cancel },
    });
    expect((await handle(request)).status).toBe(status);
    expect(cancel).toHaveBeenCalledTimes(1);
  },
);

it.each([
  ['session', false, 'user:owner'],
  ['signature', false, 'ip:203.0.113.8'],
  ['session', true, 'user:owner'],
] as const)(
  'key forwards %s identity and live=%s pool selection',
  async (via, isLive, identity) => {
    mockAuthorization.mockResolvedValueOnce({
      authorized: true,
      via,
      username: 'owner',
    });
    mockFetch.mockClear().mockResolvedValue({
      ok: false,
      status: 502,
      body: { cancel: jest.fn().mockResolvedValue(undefined) },
    });
    const response = await keyRoute.GET({
      signal: request.signal,
      url: `${request.url}&icetv-live=${isLive ? '1' : '0'}`,
      headers: new Headers({ 'x-real-ip': '203.0.113.8' }),
    } as NextRequest);
    expect(response.status).toBe(502);
    expect(mockFetch).toHaveBeenCalledWith(
      'https://example.com/image.jpg',
      expect.objectContaining({
        resourceContext: { identity },
        useProxyPool: !isLive,
      }),
    );
  },
);

describe.each([false, true])('key 正文标准化（环境代理=%s）', (isLive) => {
  it.each([
    ['小写十六进制', Buffer.from('ba9bf05693b9fa202d922dd43a08f281'), 16],
    ['大小写十六进制', Buffer.from('0123456789abcdefABCDEF0123456789'), 16],
    ['标准密钥', Buffer.from('0123456789abcdef'), 16],
    [
      '二进制 AES-256',
      Buffer.from(Array.from({ length: 32 }, (_, i) => i)),
      32,
    ],
    ['非十六进制 ASCII', Buffer.from('g'.repeat(32)), 32],
    ['高位字节', Buffer.alloc(32, 0xe1), 32],
    ['少于 32 字节', Buffer.from('a'.repeat(31)), 31],
    ['多于 32 字节', Buffer.from('a'.repeat(33)), 33],
    ['含换行', Buffer.from(`${'a'.repeat(31)}\n`), 32],
  ] as const)('%s', async (_name, upstream, expectedLength) => {
    const headers = new Headers({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(upstream.length),
    });
    if (isLive) {
      jest
        .mocked(getProxyUrlForTarget)
        .mockReturnValueOnce(new URL('http://proxy.example:8080'));
      jest.mocked(fetchResponseThroughProxy).mockResolvedValueOnce({
        status: 200,
        statusText: 'OK',
        headers,
        body: upstream,
      });
    } else {
      mockFetch.mockResolvedValueOnce(new Response(upstream, { headers }));
    }
    const response = await keyRoute.GET({
      ...request,
      url: `${request.url}&icetv-live=${isLive ? '1' : '0'}`,
    } as NextRequest);
    expect(response.status).toBe(200);
    const body = Buffer.from(await response.arrayBuffer());
    expect(body).toEqual(upstream.subarray(0, expectedLength));
    expect(response.headers.get('Content-Length')).toBe(String(body.length));
    expect(response.headers.get('Cache-Control')).toBe(
      isLive ? 'no-cache' : 'private, max-age=3600',
    );
  });
});

it.each([
  ['logo', logoRoute.GET, true],
  ['precheck', precheckRoute.GET, false],
] as const)(
  '%s 直播元数据沿用对应出口策略',
  async (_name, handle, useProxyPool) => {
    mockFetch.mockClear().mockResolvedValue({
      ok: false,
      status: 503,
      headers: new Headers(),
      body: { cancel: jest.fn().mockResolvedValue(undefined) },
    });
    await handle({
      ...request,
      url: request.url.replace('image.jpg', 'pool.jpg'),
    } as NextRequest);
    expect(mockFetch).toHaveBeenCalledWith(
      'https://example.com/pool.jpg',
      expect.objectContaining({ useProxyPool }),
    );
  },
);

async function advanceTime(ms: number) {
  jest.advanceTimersByTime(ms);
  for (let i = 0; i < 4; i++) {
    jest.runAllTicks();
    await new Promise<void>((resolve) =>
      jest.requireActual('timers').setImmediate(resolve),
    );
  }
}

it.each([
  ['logo', logoRoute.GET],
  ['key', keyRoute.GET],
] as const)(
  '%s 响应头到达后正文沿用客户端信号且慢正文不记失败',
  async (name, handle) => {
    jest.useFakeTimers();
    try {
      let body!: ReadableStreamDefaultController<Uint8Array>;
      let signal!: AbortSignal;
      mockFetch.mockReset().mockImplementation(async (_url, init) => {
        signal = init.signal;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              body = controller;
              signal.addEventListener(
                'abort',
                () => controller.error(signal.reason),
                { once: true },
              );
            },
          }),
          { headers: { 'content-type': 'image/png' } },
        );
      });
      const controller = new AbortController();
      const req = {
        ...request,
        signal: controller.signal,
        url: request.url.replace('image.jpg', `slow-${name}.jpg`),
      } as NextRequest;
      const pending = handle(req);
      await advanceTime(0);
      await advanceTime(60_000);
      expect(signal.aborted).toBe(false);
      body.enqueue(new Uint8Array(16));
      body.close();
      await advanceTime(0);
      expect((await pending).status).toBe(200);

      const cancelled = handle(req);
      await advanceTime(0);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      controller.abort(new Error('client cancelled'));
      await advanceTime(0);
      expect(signal.aborted).toBe(true);
      expect((await cancelled).status).toBe(499);
    } finally {
      jest.useRealTimers();
    }
  },
);

it('订阅取消 DNS 等待后迟到结果不发请求', async () => {
  const actual =
    jest.requireActual<typeof import('@/lib/url-guard')>('@/lib/url-guard');
  const network = mockNetwork.mockReset();
  let resolveDns!: (value: { address: string }[]) => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  actual.clearUrlGuardDnsCacheForTests();
  actual.setUrlGuardDnsLookupForTests(
    (() =>
      new Promise((resolve) => {
        resolveDns = resolve;
        started();
      })) as never,
  );
  mockFetch.mockReset().mockImplementation(actual.fetchWithUrlGuard);
  const controller = new AbortController();
  try {
    const pending = subscriptionRoute.POST({
      ...request,
      signal: controller.signal,
    } as NextRequest);
    await ready;
    controller.abort(new Error('client cancelled'));
    expect((await pending).status).toBe(499);
    resolveDns([{ address: '93.184.216.34' }]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(network).not.toHaveBeenCalled();
  } finally {
    actual.resetUrlGuardDnsLookupForTests();
    actual.clearUrlGuardDnsCacheForTests();
    network.mockRestore();
  }
});

it('logo 成功响应只允许浏览器私有缓存', async () => {
  mockFetch.mockResolvedValue({
    ok: true,
    headers: new Headers({ 'content-type': 'image/png' }),
    body: null,
    arrayBuffer: async () => new Uint8Array([1, 2]).buffer,
  });
  const response = await logoRoute.GET({
    ...request,
    url: request.url.replace('image.jpg', 'success.jpg'),
  } as NextRequest);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, max-age=86400');
  expect(response.headers.has('CDN-Cache-Control')).toBe(false);
  expect(response.headers.has('Vercel-CDN-Cache-Control')).toBe(false);
});

it('旧收藏按原地址鉴权，校验并回源 jsDelivr，中文台标网络失败后命中负缓存', async () => {
  const original =
    'https://gitee.com/mytv-android/myTVlogo/raw/main/img/央视.png';
  const cdn =
    'https://cdn.jsdelivr.net/gh/mytv-android/myTVlogo@main/img/央视.png';
  const target = {
    ...request,
    url: `http://localhost/api/proxy/logo?url=${encodeURIComponent(original)}`,
  } as NextRequest;
  mockFetch.mockReset().mockRejectedValue(new Error('connection failed'));
  const response = await logoRoute.GET(target);
  expect(mockAuthorize).toHaveBeenCalledWith(target, 'logo', original);
  expect(mockValidate).toHaveBeenCalledWith(cdn);
  expect(mockFetch).toHaveBeenCalledWith(cdn, expect.anything());
  expect(response.status).toBe(502);
  expect(response.headers.get('Cache-Control')).toBe('private, max-age=120');
  expect((await logoRoute.GET(target)).status).toBe(502);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

it.each([
  [403, 7200],
  [404, 7200],
  [410, 7200],
  [503, 120],
  [200, 120],
])('logo 上游 %i 返回非图片时负缓存 %i 秒', async (status, seconds) => {
  const target = {
    ...request,
    url: request.url.replace(
      'image.jpg',
      `negative-${status}.jpg%3Ftoken%3Dsecret`,
    ),
  } as NextRequest;
  mockFetch.mockReset().mockImplementation(
    async () =>
      new Response('error', {
        status,
        headers: { 'content-type': 'text/html' },
      }),
  );
  const start = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(start);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const response = await logoRoute.GET(target);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: '台标暂时无法加载' });
    expect(response.headers.get('Cache-Control')).toBe(
      `private, max-age=${seconds}`,
    );
    clock.mockReturnValue(start + (seconds - 10) * 1000);
    const cached = await logoRoute.GET(target);
    expect(cached.status).toBe(502);
    expect(cached.headers.get('Cache-Control')).toBe('private, max-age=10');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('台标代理回源失败', {
      hostname: 'example.com',
      status,
      contentType: 'text/html',
      source: 'live',
    });
    clock.mockReturnValue(start + seconds * 1000);
    await logoRoute.GET(target);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
    warn.mockRestore();
  }
});

it('直播预检成功仅读取响应头并取消正文', async () => {
  const cancel = jest.fn().mockResolvedValue(undefined);
  mockFetch.mockResolvedValue({
    ok: true,
    headers: new Headers({ 'content-type': 'video/mp4' }),
    body: { cancel },
  });
  expect(await (await precheckRoute.GET(request)).json()).toEqual({
    success: true,
    type: 'mp4',
  });
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('图片大小预检超限取消正文并返回 413', async () => {
  const cancel = jest.fn().mockRejectedValue(new Error('cancel failed'));
  mockFetch.mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers({
      'content-type': 'image/jpeg',
      'content-length': String(10 * 1024 * 1024 + 1),
    }),
    body: { cancel },
  });
  expect((await imageRoute.GET(request)).status).toBe(413);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('records final key failures once for HTTP and transport errors', async () => {
  (recordSourceProxyFailure as jest.Mock).mockClear();
  mockFetch.mockResolvedValueOnce({
    ok: false,
    status: 404,
    body: { cancel: jest.fn().mockResolvedValue(undefined) },
  });
  expect((await keyRoute.GET(request)).status).toBe(404);
  expect(recordSourceProxyFailure).toHaveBeenCalledTimes(1);
  expect(recordSourceProxyFailure).toHaveBeenCalledWith(
    expect.objectContaining({
      route: 'key',
      source: 'live',
      reason: 'upstream-http',
      upstreamStatus: 404,
      isLive: false,
    }),
  );
  mockFetch.mockRejectedValueOnce(new Error('upstream timeout'));
  expect((await keyRoute.GET(request)).status).toBe(504);
  expect(recordSourceProxyFailure).toHaveBeenCalledTimes(2);
  expect(recordSourceProxyFailure).toHaveBeenLastCalledWith(
    expect.objectContaining({ route: 'key', reason: 'upstream-timeout' }),
  );
});
