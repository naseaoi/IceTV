/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import { createFragmentMemoryCache } from '@/features/play/lib/fragmentMemoryCache';
import { recordRelayHostResult } from '@/features/play/lib/relayHostHealth.server';
import { normalizeSegmentCacheKey } from '@/lib/segment-cache-key';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import { recordSourceProxyFailure } from '@/lib/source-proxy-failures.server';
import { getUpstreamRoutes } from '@/lib/upstream-proxy-pool.server';
import { withUpstreamResponse } from '@/lib/upstream-resource-guard.server';
import {
  clearUrlGuardDnsCacheForTests,
  resetUrlGuardDnsLookupForTests,
  setUrlGuardDnsLookupForTests,
} from '@/lib/url-guard';

jest.mock('@/lib/dev-proxy', () => ({ isDevProxyActive: () => false }));

jest.mock('@/lib/source-proxy-failures.server', () => ({
  recordSourceProxyFailure: jest.fn(),
}));
jest.mock('@/lib/api-auth', () => ({
  requireActiveUser: (...args: unknown[]) => mockRequireActiveUser(...args),
  isGuardFailure: (result: object) => 'response' in result,
  getOptionalActiveUser: jest.fn(),
}));
jest.mock('@/lib/config', () => ({
  getConfigForRead: async () => ({
    SourceConfig: [],
    SiteConfig: {
      UpstreamProxyPoolSegments: mockSegmentsEnabled,
      ProxyRequestTimeoutSeconds: 1,
      DisableYellowFilter: false,
    },
  }),
}));
jest.mock('@/lib/host-traffic.server', () => ({
  isServerRelayPaused: async () => mockRelayPaused,
  serverRelayPausedResponse: () =>
    new Response(null, {
      status: 503,
      headers: { 'x-icetv-relay-paused': '1' },
    }),
}));
jest.mock('@/lib/server-proxy-guard', () => ({
  requireServerProxyQuota: (...args: unknown[]) => mockQuota(...args),
}));
jest.mock('@/app/api/proxy/utils', () => ({
  getProxySourceKey: () => 'sticky-test',
  resolveProxyUserAgent: async () => 'IceTV Test',
}));
jest.mock('@/lib/url-guard', () => ({
  ...jest.requireActual('@/lib/url-guard'),
  validateProxyUrlForRequest: (...args: unknown[]) => mockValidateUrl(...args),
}));
jest.mock('@/lib/upstream-proxy-pool.server', () => ({
  ...jest.requireActual('@/lib/upstream-proxy-pool.server'),
  fetchViaUpstreamRoute: (...args: unknown[]) => mockOrigin(...args),
}));

const mockValidateUrl = jest.fn();
const mockRequireActiveUser = jest.fn();
const mockQuota = jest.fn<Promise<null>, unknown[]>(async () => null);
const mockOrigin = jest.fn();
let mockSegmentsEnabled = true;
let mockRelayPaused = false;
installCryptoPolyfill();
installStreamPolyfills();
Object.assign(globalThis, {
  DOMException: class extends Error {
    constructor(message: string, name: string) {
      super(message);
      this.name = name;
    }
  },
});
const { GET: manifest } =
  require('./m3u8/route') as typeof import('./m3u8/route');
const { GET: key } = require('./key/route') as typeof import('./key/route');
const { GET: segment } =
  require('./segment/route') as typeof import('./segment/route');

function request(url: string): NextRequest {
  return {
    url,
    headers: new Headers({ host: 'localhost', 'x-real-ip': '203.0.113.8' }),
    signal: new AbortController().signal,
  } as NextRequest;
}

function resourceUrl(content: string, path: string): string {
  const match = content.match(
    new RegExp(`http://localhost/api/proxy/${path}\\?[^"\\s]+`),
  );
  if (!match) throw new Error(`Missing ${path} resource`);
  return match[0];
}

async function advanceTime(ms: number) {
  jest.advanceTimersByTime(ms);
  for (let i = 0; i < 4; i++) {
    jest.runAllTicks();
    await new Promise<void>((resolve) =>
      jest.requireActual('timers').setImmediate(resolve),
    );
  }
}

describe('signed playback sticky context', () => {
  const originalSecret = process.env.AUTH_SECRET;
  const originalPool = process.env.UPSTREAM_PROXY_POOL;

  beforeEach(async () => {
    mockValidateUrl
      .mockReset()
      .mockImplementation(async (url: string) => ({ ok: true, url }));
    clearUrlGuardDnsCacheForTests();
    await recordRelayHostResult('https://cdn.example', false, null);
    process.env.AUTH_SECRET = 'sticky-test-secret-with-at-least-32-chars';
    process.env.UPSTREAM_PROXY_POOL =
      'http://proxy-a.example:8000,http://proxy-b.example:8000';
    mockSegmentsEnabled = true;
    mockRelayPaused = false;
    mockRequireActiveUser.mockReset().mockResolvedValue({ username: 'viewer' });
    mockQuota.mockClear();
    mockOrigin.mockReset().mockImplementation(async (_route, url: string) => {
      const content = url.includes('master')
        ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nmedia.m3u8?token=child'
        : url.includes('media')
          ? '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:6,\nsegment.ts\n#EXT-X-ENDLIST'
          : new Uint8Array(16);
      const response = new Response(content, {
        headers: {
          'Content-Type': url.includes('m3u8')
            ? 'application/vnd.apple.mpegurl'
            : 'application/octet-stream',
        },
      });
      Object.defineProperty(response, 'url', { value: url });
      return response;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    clearUrlGuardDnsCacheForTests();
    resetUrlGuardDnsLookupForTests();
    jest.restoreAllMocks();
    if (originalSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = originalSecret;
    if (originalPool === undefined) delete process.env.UPSTREAM_PROXY_POOL;
    else process.env.UPSTREAM_PROXY_POOL = originalPool;
    getUpstreamRoutes('example.com');
  });

  it.each([
    ['m3u8', manifest],
    ['segment', segment],
    ['key', key],
  ] as const)(
    'returns a controlled timeout for hanging DNS in %s',
    async (path, handler) => {
      jest.useFakeTimers();
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      let resolveDns!: (value: { address: string }[]) => void;
      let dnsStarted!: () => void;
      const ready = new Promise<void>((resolve) => {
        dnsStarted = resolve;
      });
      const dns = jest.fn(
        () =>
          new Promise((resolve) => {
            resolveDns = resolve;
            dnsStarted();
          }),
      );
      setUrlGuardDnsLookupForTests(dns as never);
      mockValidateUrl.mockImplementation(
        jest.requireActual('@/lib/url-guard').validateProxyUrlForRequest,
      );
      let completed = false;
      const pending = handler(
        request(
          `http://localhost/api/proxy/${path}?url=${encodeURIComponent(`https://dns-hanging-${path}.example/${path}`)}`,
        ),
      ).then((response) => {
        completed = true;
        return response;
      });
      await ready;
      await advanceTime(0);
      expect(dns).toHaveBeenCalledTimes(1);
      await advanceTime(999);
      expect(completed).toBe(false);
      await advanceTime(1);
      expect(completed).toBe(true);
      const response = await pending;
      expect(response.status).toBe(504);
      const payload = response.json();
      await advanceTime(0);
      expect((await payload).error).not.toMatch(/invalid|blocked/i);
      expect(mockOrigin).not.toHaveBeenCalled();
      resolveDns([{ address: '93.184.216.34' }]);
      await advanceTime(0);
      expect(mockOrigin).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['m3u8', manifest, false],
    ['m3u8', manifest, true],
    ['key', key, false],
    ['key', key, true],
    ['segment', segment, false],
    ['segment', segment, true],
  ] as const)(
    '%s 等待响应头时区分预算超时与 ResponseAborted',
    async (path, handler, cancelled) => {
      jest.useFakeTimers();
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      jest.mocked(recordSourceProxyFailure).mockClear();
      setUrlGuardDnsLookupForTests((async () => [
        { address: '93.184.216.34' },
      ]) as never);
      mockValidateUrl.mockImplementation(
        jest.requireActual('@/lib/url-guard').validateProxyUrlForRequest,
      );
      let originStarted!: () => void;
      const ready = new Promise<void>((resolve) => {
        originStarted = resolve;
      });
      mockOrigin.mockImplementation(
        (_route, _url, init) =>
          new Promise((_resolve, reject) => {
            originStarted();
            init.signal.addEventListener(
              'abort',
              () => reject(init.signal.reason),
              { once: true },
            );
          }),
      );
      const controller = new AbortController();
      const req = request(
        `http://localhost/api/proxy/${path}?url=${encodeURIComponent(`https://headers-${path}.example/media?token=${cancelled}`)}`,
      );
      const pending = handler({
        ...req,
        signal: controller.signal,
      } as NextRequest);
      await ready;
      await advanceTime(0);
      expect(mockOrigin).toHaveBeenCalledTimes(1);
      if (cancelled)
        controller.abort(
          Object.assign(new Error('client disconnected'), {
            name: 'ResponseAborted',
          }),
        );
      await advanceTime(cancelled ? 0 : 1000);
      const response = await pending;
      expect(response.status).toBe(cancelled ? 499 : 504);
      if (cancelled) expect(recordSourceProxyFailure).not.toHaveBeenCalled();
      else
        expect(recordSourceProxyFailure).toHaveBeenCalledWith(
          expect.objectContaining({ reason: 'upstream-timeout' }),
        );
    },
  );

  it('共享清单慢正文独立于头部预算', async () => {
    jest.useFakeTimers();
    let body!: ReadableStreamDefaultController<Uint8Array>;
    let signal!: AbortSignal;
    let originStarted!: () => void;
    const ready = new Promise<void>((resolve) => {
      originStarted = resolve;
    });
    mockOrigin.mockImplementation(async (_route, url, init) => {
      originStarted();
      signal = init.signal;
      const response = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            body = controller;
          },
        }),
        {
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        },
      );
      Object.defineProperty(response, 'url', { value: url });
      return response;
    });
    const url = `http://localhost/api/proxy/m3u8?url=${encodeURIComponent('https://slow-body.example/media.m3u8?token=slow')}`;
    const pending = manifest(request(url));
    await ready;
    await advanceTime(0);
    await advanceTime(2000);
    expect(signal.aborted).toBe(false);
    expect(mockOrigin).toHaveBeenCalledTimes(1);
    // 计时边界已验证，正文后的异步签名使用真实事件循环。
    jest.useRealTimers();
    body.enqueue(
      new TextEncoder().encode(
        '#EXTM3U\n#EXTINF:6,\nsegment.ts\n#EXT-X-ENDLIST',
      ),
    );
    body.close();
    expect((await pending).status).toBe(200);
  });

  it.each([429, 503] as const)(
    'preserves resource error metadata across all proxy routes (%s)',
    async (status) => {
      mockOrigin.mockRejectedValue(new ResourceLimitError(status, 17));
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      for (const [path, handler] of [
        ['m3u8', manifest],
        ['key', key],
        ['segment', segment],
      ] as const) {
        const response = await handler(
          request(
            `http://localhost/api/proxy/${path}?url=${encodeURIComponent(`https://cdn.example/${path}?token=busy-${status}`)}`,
          ),
        );
        expect(response.status).toBe(status);
        expect(response.headers.get('retry-after')).toBe('17');
        expect(response.headers.get('x-icetv-resource-limited')).toBe('1');
        expect(response.headers.get('access-control-expose-headers')).toContain(
          'Retry-After',
        );
      }
    },
  );

  it.each([400, 401, 403, 404, 408, 410, 429, 500, 502, 503, 504])(
    'preserves upstream HTTP %s across all proxy routes without exposing the body',
    async (status) => {
      mockOrigin.mockImplementation(
        async () =>
          new Response('private upstream body with token=secret', { status }),
      );
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      for (const [path, handler] of [
        ['m3u8', manifest],
        ['key', key],
        ['segment', segment],
      ] as const) {
        const response = await handler(
          request(
            `http://localhost/api/proxy/${path}?url=${encodeURIComponent(`https://cdn.example/${path}?token=http-${status}`)}`,
          ),
        );
        expect(response.status).toBe(status);
        const payload = await response.json();
        expect(payload.error).toEqual(expect.any(String));
        expect(JSON.stringify(payload)).not.toContain('token=secret');
        expect(response.headers.has('x-icetv-resource-limited')).toBe(false);
      }
    },
  );

  it('keeps signed relay playlists and normalized keys available during monthly pause', async () => {
    mockRelayPaused = true;
    const originalOrigin = mockOrigin.getMockImplementation()!;
    mockOrigin.mockImplementation(async (...args) =>
      String(args[1]).includes('key.bin')
        ? new Response('0123456789abcdef0123456789abcdef')
        : originalOrigin(...args),
    );
    const top = await manifest(
      request(
        'http://localhost/api/proxy/m3u8?allowCORS=true&url=' +
          encodeURIComponent(
            'https://cdn.example/master.m3u8?token=relay-pause',
          ),
      ),
    );
    expect(top.status).toBe(200);
    const childUrl = resourceUrl(await top.text(), 'm3u8');
    expect(new URL(childUrl).searchParams.get('allowCORS')).toBe('true');
    // 子请求只凭改写后的签名放行，保留原有鉴权边界。
    mockRequireActiveUser.mockResolvedValue({
      response: new Response(null, { status: 401 }),
    });
    const child = await manifest(request(childUrl));
    expect(child.status).toBe(200);
    const content = await child.text();
    expect(content).toContain('https://cdn.example/segment.ts');
    expect(content).not.toContain('/api/proxy/segment');
    const keyUrl = resourceUrl(content, 'key');
    const response = await key(request(keyUrl));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('0123456789abcdef');
    const unsigned = new URL(keyUrl);
    unsigned.searchParams.delete('icetv-signature');
    expect((await key(request(unsigned.toString()))).status).toBe(401);
    mockRequireActiveUser.mockResolvedValue({ username: 'viewer' });
    const blocked = await manifest(
      request(
        'http://localhost/api/proxy/m3u8?forceServer=true&url=' +
          encodeURIComponent(
            'https://cdn.example/master.m3u8?token=relay-pause',
          ),
      ),
    );
    expect(blocked.status).toBe(503);
    expect(blocked.headers.get('x-icetv-relay-paused')).toBe('1');
  });

  it('keeps unexpected key fetch errors generic and returns HTTP 500', async () => {
    mockOrigin.mockRejectedValue(
      new Error('https://private.example/key?token=secret'),
    );
    const response = await key(
      request(
        'http://localhost/api/proxy/key?url=https%3A%2F%2Fcdn.example%2Fkey.bin',
      ),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to fetch key' });
  });

  it('propagates key request cancellation to the upstream signal', async () => {
    let upstreamSignal: AbortSignal | undefined;
    mockOrigin.mockImplementation((_route, _url, init) => {
      upstreamSignal = init.signal;
      return new Promise((_resolve, reject) =>
        init.signal.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      );
    });
    const controller = new AbortController();
    const req = request(
      'http://localhost/api/proxy/key?url=https%3A%2F%2Fcdn.example%2Fkey.bin',
    );
    Object.assign(req, { signal: controller.signal });
    const pending = key(req);
    while (!upstreamSignal)
      await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await pending;
    expect(upstreamSignal.aborted).toBe(true);
  });

  it.each([true, false])(
    'keeps the chain sticky and quota identities separate (segments in pool=%s)',
    async (segmentsEnabled) => {
      mockSegmentsEnabled = segmentsEnabled;
      const pool = jest.spyOn(
        require('@/lib/upstream-proxy-pool.server'),
        'getUpstreamRoutes',
      );
      const guard = jest.spyOn(
        require('@/lib/upstream-resource-guard.server'),
        'withUpstreamResponse',
      ) as jest.MockedFunction<typeof withUpstreamResponse>;
      const top = await manifest(
        request(
          'http://localhost/api/proxy/m3u8?url=https%3A%2F%2Fcdn.example%2Fmaster.m3u8%3Ftoken%3Dtop&forceServer=true',
        ),
      );
      expect(top.status).toBe(200);
      const childUrl = resourceUrl(await top.text(), 'm3u8');
      const sticky = new URL(childUrl).searchParams.get('icetv-sticky');
      expect(sticky).toMatch(/^[a-f0-9]{64}$/);
      const child = await manifest(request(childUrl));
      expect(child.status).toBe(200);
      const content = await child.text();
      const keyUrl = resourceUrl(content, 'key');
      const segmentUrl = resourceUrl(content, 'segment');
      for (const url of [keyUrl, segmentUrl])
        expect(new URL(url).searchParams.get('icetv-sticky')).toBe(sticky);
      const keyResponse = await key(request(keyUrl));
      expect(keyResponse.status).toBe(200);
      await keyResponse.arrayBuffer();
      const segmentResponse = await segment(request(segmentUrl));
      expect(segmentResponse.status).toBe(200);
      await segmentResponse.arrayBuffer();
      expect(mockRequireActiveUser).toHaveBeenCalledTimes(1);
      expect(pool.mock.calls).toEqual([
        ['cdn.example', sticky, true],
        ['cdn.example', sticky, true],
        ['cdn.example', sticky, true],
        ['cdn.example', sticky, segmentsEnabled],
      ]);
      expect(guard.mock.calls.map((call) => call[2]?.identity)).toEqual([
        'user:viewer',
        'ip:203.0.113.8',
        'ip:203.0.113.8',
        'ip:203.0.113.8',
      ]);
      expect(guard.mock.calls.map((call) => call[2]?.kind)).toEqual([
        undefined,
        undefined,
        undefined,
        'vod',
      ]);
      expect(mockQuota.mock.calls.map((call) => call[2])).toEqual([
        'viewer',
        undefined,
        undefined,
      ]);
      const routes = mockOrigin.mock.calls.map((call) => call[0].id);
      expect(routes.slice(0, 3)).toEqual([routes[0], routes[0], routes[0]]);
      expect(routes[3]).toBe(segmentsEnabled ? routes[0] : 'direct');
    },
  );

  it('reuses normalized and memory keys across signatures while separating sticky contexts', () => {
    const base =
      'http://localhost/api/proxy/segment?url=https%3A%2F%2Fcdn.example%2Fsegment.ts&icetv-source=demo';
    const first = `${base}&icetv-sticky=${'a'.repeat(64)}&icetv-signature=one&icetv-expires=100`;
    const renewed = first
      .replace('signature=one', 'signature=two')
      .replace('expires=100', 'expires=200');
    const other = renewed.replace('a'.repeat(64), 'b'.repeat(64));
    expect(normalizeSegmentCacheKey(first)).toBe(
      normalizeSegmentCacheKey(renewed),
    );
    expect(normalizeSegmentCacheKey(first)).not.toBe(
      normalizeSegmentCacheKey(other),
    );
    const cache = createFragmentMemoryCache();
    cache.put(first, {
      data: new Uint8Array(16),
      complete: true,
      totalBytes: 16,
      ttfbMs: 1,
      transferMs: 1,
    });
    expect(cache.has(renewed)).toBe(true);
    expect(cache.has(other)).toBe(false);
    expect(cache.getUsage().entries).toBe(1);
  });
});
