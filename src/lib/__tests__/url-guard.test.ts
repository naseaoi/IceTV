/** @jest-environment node */

import { ReadableStream } from 'stream/web';

import {
  ResourceLimitError,
  UpstreamCooldownError,
} from '@/lib/server-resource-errors';

import {
  clearUrlGuardDnsCacheForTests,
  fetchWithUrlGuard,
  getUrlGuardDnsCacheSizeForTests,
  resetUrlGuardDnsLookupForTests,
  setUrlGuardDnsLookupForTests,
  validateProxyUrl,
  validateProxyUrlForRequest,
} from '../url-guard';

jest.mock('@/lib/upstream-proxy-pool.server', () => ({
  ...jest.requireActual('@/lib/upstream-proxy-pool.server'),
}));

const upstreamPool = jest.requireMock<
  typeof import('../upstream-proxy-pool.server')
>('@/lib/upstream-proxy-pool.server');

async function advanceTime(ms: number) {
  jest.advanceTimersByTime(ms);
  for (let i = 0; i < 4; i++) {
    jest.runAllTicks();
    await new Promise<void>((resolve) =>
      jest.requireActual('timers').setImmediate(resolve),
    );
  }
}

describe('upstream route failover', () => {
  const originalPool = process.env.UPSTREAM_PROXY_POOL;
  const proxy = 'http://proxy.example:8080';
  const url = 'https://example.com/resource';
  const response = { status: 200, body: null } as Response;

  beforeEach(() => {
    delete process.env.UPSTREAM_PROXY_POOL;
    upstreamPool.getUpstreamRoutes('example.com');
    process.env.UPSTREAM_PROXY_POOL = `direct,${proxy}`;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalPool === undefined) delete process.env.UPSTREAM_PROXY_POOL;
    else process.env.UPSTREAM_PROXY_POOL = originalPool;
    upstreamPool.getUpstreamRoutes('example.com');
  });

  it.each([
    'UND_ERR_CONNECT_TIMEOUT',
    'ECONNREFUSED',
    'ECONNRESET',
    'ENOTFOUND',
  ])(
    'advances from direct to proxy on a pre-response network failure (%s)',
    async (code) => {
      const error = Object.assign(new TypeError('fetch failed'), {
        cause: { code },
      });
      const fetchRoute = jest
        .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
        .mockRejectedValueOnce(error)
        .mockResolvedValue(response);
      const failed = jest.spyOn(upstreamPool, 'reportUpstreamRouteFailure');
      await expect(
        fetchWithUrlGuard(url, { skipInitialValidation: true }),
      ).resolves.toBe(response);
      expect(fetchRoute.mock.calls.map(([route]) => route.id)).toEqual([
        'direct',
        proxy,
      ]);
      expect(failed).toHaveBeenCalledWith({ id: 'direct' }, 'example.com');
    },
  );

  it('leaves manual redirects and their bodies to the guarded caller', async () => {
    const cancel = jest.fn();
    const redirect = {
      status: 302,
      body: { cancel },
      headers: { get: () => 'https://other.example/' },
    } as unknown as Response;
    const fetchRoute = jest
      .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
      .mockResolvedValue(redirect);
    expect(
      await fetchWithUrlGuard(url, {
        skipInitialValidation: true,
        redirect: 'manual',
      }),
    ).toBe(redirect);
    expect(fetchRoute).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('returns HTTP 403 from direct without switching exits', async () => {
    const forbidden = { status: 403, body: null } as Response;
    const fetchRoute = jest
      .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
      .mockResolvedValue(forbidden);
    const failed = jest.spyOn(upstreamPool, 'reportUpstreamRouteFailure');
    await expect(
      fetchWithUrlGuard(url, { skipInitialValidation: true }),
    ).resolves.toBe(forbidden);
    expect(fetchRoute).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
  });

  describe('direct check after a proxy exit is refused', () => {
    const cancel = jest.fn(async () => {});
    const reply = (status: number, body: unknown = null) =>
      ({ status, body, statusText: '', headers: new Map() }) as never;
    const networkError = () =>
      Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'UND_ERR_SOCKET' },
      });
    const originalResponse = global.Response;
    let byRoute: jest.Mock;

    beforeEach(() => {
      cancel.mockClear();
      process.env.UPSTREAM_PROXY_POOL = proxy;
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      global.Response = jest.fn((body, init) => ({
        ...init,
        body,
      })) as unknown as typeof Response;
      byRoute = jest.fn();
      jest
        .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
        .mockImplementation(async (route) =>
          byRoute(route.proxyUrl ? 'proxy' : 'direct'),
        );
    });
    afterEach(() => {
      global.Response = originalResponse;
      jest.useRealTimers();
    });

    const request = (init = {}) =>
      fetchWithUrlGuard(url, { skipInitialValidation: true, ...init });
    const via = () => byRoute.mock.calls.map(([name]) => name);

    it.each([403, 500, 502, 503, 525])(
      'uses direct and avoids the refused exit for that host only (%s)',
      async (status) => {
        jest.useFakeTimers();
        byRoute.mockImplementation((name) =>
          name === 'proxy' ? reply(status, { cancel }) : reply(200),
        );
        await expect(request()).resolves.toMatchObject({ status: 200 });
        expect(cancel).toHaveBeenCalledTimes(1);
        await request();
        expect(via()).toEqual(['proxy', 'direct', 'direct']);
        expect(upstreamPool.getUpstreamRoutes('other.example')[0].id).toBe(
          proxy,
        );
        jest.advanceTimersByTime(30 * 60_000);
        expect(upstreamPool.getUpstreamRoutes('example.com')[0].id).toBe(proxy);
      },
    );

    it('pauses checks when direct fails too, so an outage does not double requests', async () => {
      jest.useFakeTimers();
      byRoute.mockImplementation(() => reply(500));
      await expect(request()).resolves.toMatchObject({ status: 500 });
      await request();
      expect(via()).toEqual(['proxy', 'direct', 'proxy']);
      jest.advanceTimersByTime(5 * 60_000);
      await request();
      expect(via().slice(3)).toEqual(['proxy', 'direct']);
    });

    it.each([
      [new ResourceLimitError(), 2],
      [new UpstreamCooldownError(10), 2],
      [new UpstreamCooldownError(10, true), 1],
    ] as const)('直连对照仅在收到冷却响应时暂停 %p', async (error, count) => {
      byRoute.mockImplementation((name) => {
        if (name === 'direct') throw error;
        return reply(403);
      });
      await expect(request()).resolves.toMatchObject({ status: 403 });
      await request();
      expect(via().filter((name) => name === 'direct')).toHaveLength(count);
    });

    it('keeps the original status when direct cannot connect', async () => {
      byRoute.mockImplementation((name) => {
        if (name === 'direct') throw networkError();
        return reply(403);
      });
      await expect(request()).resolves.toMatchObject({ status: 403 });
      await request();
      expect(via()).toEqual(['proxy', 'direct', 'proxy']);
    });

    it.each([
      [404, {}],
      [504, {}],
      [403, { method: 'POST', body: 'q=1' }],
    ])('delivers %s without a check (init=%j)', async (status, init) => {
      byRoute.mockImplementation(() => reply(status));
      await expect(request(init)).resolves.toMatchObject({ status });
      expect(via()).toEqual(['proxy']);
    });

    it('blames the exit for network failures only while the node works elsewhere', async () => {
      byRoute.mockImplementation((name) => {
        if (name === 'proxy') throw networkError();
        return reply(200);
      });
      await request();
      expect(upstreamPool.getUpstreamRoutes('example.com')[0].id).toBe(proxy);
      upstreamPool.reportUpstreamRouteSuccess(
        { id: proxy, proxyUrl: proxy },
        'other.example',
      );
      await request();
      expect(
        upstreamPool.getUpstreamRoutes('example.com').map(({ id }) => id),
      ).toEqual(['direct']);
    });
  });

  it('keeps body read failures on the delivered response', async () => {
    const error = new TypeError('fetch failed');
    const delivered = {
      status: 200,
      text: jest.fn().mockRejectedValue(error),
    } as unknown as Response;
    const fetchRoute = jest
      .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
      .mockResolvedValue(delivered);
    const result = await fetchWithUrlGuard(url, {
      skipInitialValidation: true,
    });
    await expect(result.text()).rejects.toBe(error);
    expect(fetchRoute).toHaveBeenCalledTimes(1);
  });

  it('keeps caller cancellation out of retry and route health', async () => {
    const controller = new AbortController();
    const error = new TypeError('fetch failed');
    const fetchRoute = jest
      .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
      .mockImplementation(async () => {
        controller.abort();
        throw error;
      });
    const failed = jest.spyOn(upstreamPool, 'reportUpstreamRouteFailure');
    await expect(
      fetchWithUrlGuard(url, {
        skipInitialValidation: true,
        signal: controller.signal,
      }),
    ).rejects.toBe(error);
    expect(fetchRoute).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
  });

  it.each(['direct', proxy])(
    'sends a request body only once after a socket failure without read-only opt-in (%s)',
    async (first) => {
      process.env.UPSTREAM_PROXY_POOL =
        first === 'direct' ? `direct,${proxy}` : `${proxy},direct`;
      const error = new TypeError('fetch failed', {
        cause: { code: 'UND_ERR_SOCKET' },
      });
      const fetchRoute = jest
        .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
        .mockRejectedValueOnce(error)
        .mockResolvedValue(response);
      await expect(
        fetchWithUrlGuard(url, {
          skipInitialValidation: true,
          method: 'POST',
          body: 'payload',
        }),
      ).rejects.toBe(error);
      expect(fetchRoute).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['string', 'payload'],
    ['URLSearchParams', new URLSearchParams({ a: '1' })],
    ['Uint8Array', new Uint8Array([1, 2, 3])],
  ])(
    'retries a replayable %s body after a connect-phase failure',
    async (_kind, body) => {
      const error = new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect timeout'), {
          code: 'UND_ERR_CONNECT_TIMEOUT',
        }),
      });
      const fetchRoute = jest
        .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
        .mockRejectedValueOnce(error)
        .mockResolvedValue(response);
      await expect(
        fetchWithUrlGuard(url, {
          skipInitialValidation: true,
          method: 'POST',
          body,
        }),
      ).resolves.toBe(response);
      expect(fetchRoute.mock.calls.map(([route]) => route.id)).toEqual([
        'direct',
        proxy,
      ]);
    },
  );

  describe.each(['UND_ERR_SOCKET', 'ECONNRESET', 'UND_ERR_HEADERS_TIMEOUT'])(
    'read-only request failover on %s',
    (code) => {
      it.each([
        ['string', 'payload'],
        ['URLSearchParams', new URLSearchParams({ a: '1' })],
        ['ArrayBuffer', new Uint8Array([1, 2, 3]).buffer],
        ['Uint8Array', new Uint8Array([1, 2, 3])],
      ])('replays the same %s body on the next exit', async (_kind, body) => {
        const error = new TypeError('fetch failed', { cause: { code } });
        const fetchRoute = jest
          .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
          .mockRejectedValueOnce(error)
          .mockResolvedValue(response);
        await expect(
          fetchWithUrlGuard(url, {
            skipInitialValidation: true,
            method: 'POST',
            body,
            retrySafeReadOnlyBody: true,
          }),
        ).resolves.toBe(response);
        expect(fetchRoute.mock.calls.map(([route]) => route.id)).toEqual([
          'direct',
          proxy,
        ]);
        for (const [, , init] of fetchRoute.mock.calls) {
          expect(init).toMatchObject({ method: 'POST', body });
          expect(init).not.toHaveProperty('retrySafeReadOnlyBody');
        }
      });
    },
  );

  it.each(['UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'])(
    'keeps a non-reusable body single-send despite read-only opt-in (%s)',
    async (code) => {
      const error = new TypeError('fetch failed', { cause: { code } });
      const fetchRoute = jest
        .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
        .mockRejectedValueOnce(error)
        .mockResolvedValue(response);
      await expect(
        fetchWithUrlGuard(url, {
          skipInitialValidation: true,
          method: 'POST',
          body: new ReadableStream() as unknown as BodyInit,
          retrySafeReadOnlyBody: true,
        }),
      ).rejects.toBe(error);
      expect(fetchRoute).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps response-triggered cooldown single-send despite read-only opt-in', async () => {
    const error = new UpstreamCooldownError(30, true);
    const fetchRoute = jest
      .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
      .mockRejectedValueOnce(error)
      .mockResolvedValue(response);
    await expect(
      fetchWithUrlGuard(url, {
        skipInitialValidation: true,
        method: 'POST',
        body: 'payload',
        retrySafeReadOnlyBody: true,
      }),
    ).rejects.toBe(error);
    expect(fetchRoute).toHaveBeenCalledTimes(1);
  });

  it('ends read-only retries at the original request deadline', async () => {
    jest.useFakeTimers();
    try {
      const fetchRoute = jest
        .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              setTimeout(
                () =>
                  reject(
                    new TypeError('fetch failed', {
                      cause: { code: 'UND_ERR_SOCKET' },
                    }),
                  ),
                60,
              );
            }),
        )
        .mockImplementation(
          (_route, _url, init) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () =>
                reject(init.signal?.reason),
              );
            }),
        );
      const pending = fetchWithUrlGuard(url, {
        skipInitialValidation: true,
        method: 'POST',
        body: 'payload',
        retrySafeReadOnlyBody: true,
        timeoutMs: 100,
      });
      const rejected = expect(pending).rejects.toThrow('timeout');
      await advanceTime(60);
      expect(fetchRoute).toHaveBeenCalledTimes(2);
      await advanceTime(40);
      await rejected;
      expect(fetchRoute).toHaveBeenCalledTimes(2);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([undefined, '', 'direct'])(
    'keeps a single direct attempt without a pool (%s)',
    async (configured) => {
      if (configured === undefined) delete process.env.UPSTREAM_PROXY_POOL;
      else process.env.UPSTREAM_PROXY_POOL = configured;
      const error = new TypeError('fetch failed');
      const fetchRoute = jest
        .spyOn(upstreamPool, 'fetchViaUpstreamRoute')
        .mockRejectedValueOnce(error)
        .mockResolvedValue(response);
      await expect(
        fetchWithUrlGuard(url, { skipInitialValidation: true }),
      ).rejects.toBe(error);
      expect(fetchRoute).toHaveBeenCalledTimes(1);
      expect(fetchRoute.mock.calls[0][0]).toEqual({ id: 'direct' });
    },
  );
});

describe('url guard', () => {
  const originalFetch = global.fetch;
  const originalDnsCacheTtl = process.env.PROXY_DNS_CACHE_TTL_MS;
  const originalDevProxyEnabled = process.env.DEV_PROXY_ENABLED;
  const lookup = jest.fn();

  beforeEach(() => {
    clearUrlGuardDnsCacheForTests();
    global.fetch = jest.fn();
    process.env.DEV_PROXY_ENABLED = 'false';
    lookup.mockReset();
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    setUrlGuardDnsLookupForTests(lookup);
  });

  afterEach(() => {
    if (originalDnsCacheTtl === undefined) {
      delete process.env.PROXY_DNS_CACHE_TTL_MS;
    } else {
      process.env.PROXY_DNS_CACHE_TTL_MS = originalDnsCacheTtl;
    }
    if (originalDevProxyEnabled === undefined) {
      delete process.env.DEV_PROXY_ENABLED;
    } else {
      process.env.DEV_PROXY_ENABLED = originalDevProxyEnabled;
    }
    global.fetch = originalFetch;
    resetUrlGuardDnsLookupForTests();
    jest.useRealTimers();
  });

  it.each(['0', '30000'])(
    '同主机 DNS 合并且消费者独立超时，TTL=%s',
    async (ttl) => {
      jest.useFakeTimers();
      process.env.PROXY_DNS_CACHE_TTL_MS = ttl;
      let finish!: () => void;
      lookup.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve([{ address: '93.184.216.34' }]);
          }),
      );
      const url = 'https://slow.example/a';
      const rejected = expect(
        validateProxyUrlForRequest(url, { timeoutMs: 100 }),
      ).rejects.toThrow('timeout');
      const active = validateProxyUrlForRequest(url, { timeoutMs: 500 });
      await advanceTime(100);
      await rejected;
      expect(getUrlGuardDnsCacheSizeForTests()).toBe(0);
      expect(lookup).toHaveBeenCalledTimes(1);
      finish();
      await expect(active).resolves.toMatchObject({ ok: true });
      await validateProxyUrlForRequest(url);
      expect(lookup).toHaveBeenCalledTimes(ttl === '0' ? 2 : 1);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('挂起的 DNS 超过复用预算后重新解析，旧结果不能覆盖新记录', async () => {
    jest.useFakeTimers();
    process.env.PROXY_DNS_CACHE_TTL_MS = '30000';
    let fail!: () => void;
    lookup.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new Error('late'));
        }),
    );
    const url = 'https://slow.example/a';
    const rejected = expect(validateProxyUrlForRequest(url)).rejects.toThrow(
      'timeout',
    );
    jest.runOnlyPendingTimers();
    await rejected;
    const next = validateProxyUrlForRequest(url);
    expect(lookup).toHaveBeenCalledTimes(2);
    await expect(next).resolves.toMatchObject({ ok: true });
    fail();
    await advanceTime(0);
    await expect(validateProxyUrlForRequest(url)).resolves.toMatchObject({
      ok: true,
    });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('preserves the caller abort reason while DNS is pending', async () => {
    jest.useFakeTimers();
    lookup.mockImplementationOnce(() => new Promise(() => {}));
    const controller = new AbortController();
    const reason = new Error('caller stopped');
    const pending = validateProxyUrlForRequest('https://slow.example/a', {
      signal: controller.signal,
      timeoutMs: 100,
    });
    const rejected = expect(pending).rejects.toBe(reason);
    controller.abort(reason);
    await rejected;
    expect(getUrlGuardDnsCacheSizeForTests()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each(['timeout', 'abort'] as const)(
    'never fetches after late DNS success following %s',
    async (mode) => {
      jest.useFakeTimers();
      let resolveDns!: (value: { address: string }[]) => void;
      lookup.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveDns = resolve;
          }),
      );
      const controller = new AbortController();
      const reason = new Error(mode);
      const pending = fetchWithUrlGuard('https://late.example/a', {
        timeoutMs: 100,
        signal: controller.signal,
      });
      const rejected = expect(pending).rejects.toThrow(mode);
      if (mode === 'timeout') await advanceTime(100);
      else controller.abort(reason);
      await rejected;
      expect(getUrlGuardDnsCacheSizeForTests()).toBe(0);
      resolveDns([{ address: '93.184.216.34' }]);
      await advanceTime(0);
      expect(global.fetch).not.toHaveBeenCalled();
      await expect(
        validateProxyUrlForRequest('https://late.example/a'),
      ).resolves.toMatchObject({ ok: true });
      expect(lookup).toHaveBeenCalledTimes(1);
    },
  );

  it('handles late DNS rejection and caches the real DNS failure only', async () => {
    jest.useFakeTimers();
    let rejectDns!: (reason: Error) => void;
    lookup.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectDns = reject;
        }),
    );
    const pending = validateProxyUrlForRequest(
      'https://late-failure.example/a',
      { timeoutMs: 100 },
    );
    const rejected = expect(pending).rejects.toThrow('timeout');
    await advanceTime(100);
    await rejected;
    expect(getUrlGuardDnsCacheSizeForTests()).toBe(0);
    rejectDns(new Error('ENOTFOUND'));
    await advanceTime(0);
    await expect(
      validateProxyUrlForRequest('https://late-failure.example/a'),
    ).resolves.toEqual({ ok: false, reason: 'DNS lookup failed' });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('uses one deadline across redirects including their DNS validation', async () => {
    jest.useFakeTimers();
    lookup.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve([{ address: '93.184.216.34' }]), 60),
        ),
    );
    const cancel = jest.fn();
    (global.fetch as jest.Mock).mockResolvedValue({
      status: 302,
      body: { cancel },
      headers: { get: () => 'https://redirect.example/next' },
    });
    const pending = fetchWithUrlGuard('https://initial.example/a', {
      timeoutMs: 100,
    });
    const rejected = expect(pending).rejects.toThrow('timeout');
    await advanceTime(60);
    await advanceTime(40);
    await rejected;
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    await advanceTime(100);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('uses the configured default timeout for standalone DNS validation', async () => {
    jest.useFakeTimers();
    const previous = process.env.PROXY_FETCH_TIMEOUT_MS;
    process.env.PROXY_FETCH_TIMEOUT_MS = '125';
    try {
      lookup.mockImplementationOnce(() => new Promise(() => {}));
      const rejected = expect(
        validateProxyUrlForRequest('https://slow.example/a'),
      ).rejects.toThrow('timeout');
      await advanceTime(125);
      await rejected;
    } finally {
      if (previous === undefined) delete process.env.PROXY_FETCH_TIMEOUT_MS;
      else process.env.PROXY_FETCH_TIMEOUT_MS = previous;
    }
  });

  it('preserves signed URL escapes through validation and upstream fetch', async () => {
    const url = 'https://example.com/a%25b?signature=a%2Bb%26c%3Dd%25';
    expect(validateProxyUrl(url)).toEqual({ ok: true, url });
    await expect(validateProxyUrlForRequest(url)).resolves.toEqual({
      ok: true,
      url,
    });
    (global.fetch as jest.Mock).mockResolvedValue({ status: 200, body: null });
    await fetchWithUrlGuard(url);
    expect(global.fetch).toHaveBeenCalledWith(url, expect.anything());
    expect(validateProxyUrl(encodeURIComponent(url)).ok).toBe(false);
  });

  it('keeps parent cancellation connected after response headers arrive', async () => {
    let signal: AbortSignal | undefined;
    (global.fetch as jest.Mock).mockImplementation(async (_url, init) => {
      signal = init.signal;
      return { status: 200, body: null };
    });
    const controller = new AbortController();
    await fetchWithUrlGuard('https://example.com/a', {
      signal: controller.signal,
    });
    controller.abort();
    expect(signal?.aborted).toBe(true);
  });

  it('blocks local hostnames without DNS lookup', () => {
    expect(validateProxyUrl('http://localhost/a')).toEqual({
      ok: false,
      reason: 'Blocked destination',
    });
  });

  it('blocks private addresses before requests', async () => {
    await expect(
      validateProxyUrlForRequest('http://192.168.1.10/a'),
    ).resolves.toEqual({
      ok: false,
      reason: 'Blocked destination',
    });
  });

  it('blocks ipv4-mapped ipv6 in hex form', () => {
    expect(validateProxyUrl('http://[::ffff:7f00:1]/a')).toEqual({
      ok: false,
      reason: 'Blocked destination',
    });
    expect(
      validateProxyUrl('http://[::ffff:a9fe:a9fe]/latest/meta-data/'),
    ).toEqual({
      ok: false,
      reason: 'Blocked destination',
    });
  });

  it('blocks ipv4-mapped ipv6 in dotted form', () => {
    expect(validateProxyUrl('http://[::ffff:127.0.0.1]/a')).toEqual({
      ok: false,
      reason: 'Blocked destination',
    });
  });

  it('allows ipv4-mapped ipv6 pointing at a public address', () => {
    expect(validateProxyUrl('http://[::ffff:808:808]/a').ok).toBe(true);
  });

  it('blocks redirects to private addresses', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      body: null,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'location' ? 'http://127.0.0.1/admin' : null,
      },
      status: 302,
    } as Response);

    await expect(fetchWithUrlGuard('https://1.1.1.1/a')).rejects.toThrow(
      'Blocked destination',
    );
  });

  it('caches dns lookups until ttl expires', async () => {
    process.env.PROXY_DNS_CACHE_TTL_MS = '1000';
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    await expect(
      validateProxyUrlForRequest('https://example.com/a'),
    ).resolves.toEqual({
      ok: true,
      url: 'https://example.com/a',
    });
    await expect(
      validateProxyUrlForRequest('https://example.com/b'),
    ).resolves.toEqual({
      ok: true,
      url: 'https://example.com/b',
    });
    expect(lookup).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1001);
    await expect(
      validateProxyUrlForRequest('https://example.com/c'),
    ).resolves.toEqual({
      ok: true,
      url: 'https://example.com/c',
    });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('bounds dns cache size across many distinct hostnames', async () => {
    process.env.PROXY_DNS_CACHE_TTL_MS = '60000';

    for (let i = 0; i < 1500; i += 1) {
      await validateProxyUrlForRequest(`https://h${i}.example.com/a`);
    }
    expect(getUrlGuardDnsCacheSizeForTests()).toBe(1024);

    lookup.mockClear();
    await validateProxyUrlForRequest('https://h1499.example.com/b');
    expect(lookup).not.toHaveBeenCalled();
    await validateProxyUrlForRequest('https://h0.example.com/b');
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('drops expired dns entries when the cache overflows', async () => {
    process.env.PROXY_DNS_CACHE_TTL_MS = '1000';
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    for (let i = 0; i < 1024; i += 1) {
      await validateProxyUrlForRequest(`https://old${i}.example.com/a`);
    }
    jest.advanceTimersByTime(1001);
    await validateProxyUrlForRequest('https://fresh.example.com/a');

    expect(getUrlGuardDnsCacheSizeForTests()).toBe(1);
  });
});
