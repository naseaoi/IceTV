/** @jest-environment node */

import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import {
  getAvailableApiSites,
  getConfigForRead,
  getConfigFresh,
} from '@/lib/config';
import { db } from '@/lib/db';
import { requestSourceJson } from '@/lib/downstream-sources/request.server';
import {
  checkSourceCategory,
  getSourceCategory,
} from '@/lib/source-category.server';
import { fetchViaUpstreamRoute } from '@/lib/upstream-proxy-pool.server';
import {
  clearUrlGuardDnsCacheForTests,
  resetUrlGuardDnsLookupForTests,
  setUrlGuardDnsLookupForTests,
  UrlValidationError,
} from '@/lib/url-guard';

jest.unmock('@/lib/upstream-fetch.server');
jest.mock('@/lib/config', () => ({
  getAvailableApiSites: jest.fn(),
  getConfigForRead: jest.fn(),
  getConfigFresh: jest.fn(),
}));
jest.mock('@/lib/db', () => ({
  db: {
    recordCategoryHealth: jest.fn(),
    getCategoryHealthDaily: jest.fn(),
    purgeCategoryHealthBefore: jest.fn(),
  },
}));
jest.mock('@/lib/dev-proxy', () => ({ isDevProxyActive: () => false }));
jest.mock('@/lib/downstream-sources/registry.server', () => ({
  getSpecialSourceAdapter: () => undefined,
}));
jest.mock('@/lib/shared-server-cache', () => ({
  createSharedServerCache: () => ({
    getOrLoad: (_key: string, load: () => Promise<unknown>) => load(),
  }),
}));
jest.mock('@/lib/upstream-proxy-pool.server', () => ({
  fetchViaUpstreamRoute: jest.fn(),
  getUpstreamRoutes: () => [{ id: 'direct' }],
  isUpstreamConnectFailure: () => false,
  isUpstreamNetworkFailure: () => false,
  isUpstreamSiteFailure: () => false,
  isProxyRecentlyAlive: () => false,
  pauseDirectCheck: jest.fn(),
  reportEgressRejected: jest.fn(),
  reportUpstreamRouteFailure: jest.fn(),
  reportUpstreamRouteSuccess: jest.fn(),
  shouldCheckDirect: () => false,
}));
installStreamPolyfills();

const classes = { code: 1, class: [{ type_id: 5, type_name: '短剧' }] };
const list = { code: 1, list: [{ vod_id: 1, vod_name: '作品' }] };
const addresses = [{ address: '93.184.216.34', family: 4 }];
const user = { username: 'admin', role: 'admin' as const, isOwner: false };
const site = { key: 'cms', name: 'CMS', api: 'https://category.example/api' };
const config = {
  SourceConfig: [site],
  CustomCategories: [{ type: 'source', query: 'cms:5' }],
};
const settle = async () => {
  for (let index = 0; index < 4; index++) {
    jest.runAllTicks();
    await new Promise<void>((resolve) =>
      jest.requireActual('timers').setImmediate(resolve),
    );
  }
};
const originalTtl = process.env.PROXY_DNS_CACHE_TTL_MS;

beforeEach(() => {
  jest.clearAllMocks();
  clearUrlGuardDnsCacheForTests();
  process.env.PROXY_DNS_CACHE_TTL_MS = '0';
  site.api = 'https://category.example/api';
  jest.mocked(getConfigForRead).mockResolvedValue(config as never);
  jest.mocked(getConfigFresh).mockResolvedValue(config as never);
  jest.mocked(getAvailableApiSites).mockResolvedValue([site]);
  jest.mocked(db.recordCategoryHealth).mockResolvedValue(undefined);
  setUrlGuardDnsLookupForTests(jest.fn().mockResolvedValue(addresses));
  jest
    .mocked(fetchViaUpstreamRoute)
    .mockImplementation(async (_route, url, init) => {
      init?.signal?.throwIfAborted();
      return Response.json(
        new URL(url).searchParams.get('ac') === 'list' ? classes : list,
      );
    });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  resetUrlGuardDnsLookupForTests();
  clearUrlGuardDnsCacheForTests();
  if (originalTtl === undefined) delete process.env.PROXY_DNS_CACHE_TTL_MS;
  else process.env.PROXY_DNS_CACHE_TTL_MS = originalTtl;
});

it.each(['classes-dns', 'page-dns', 'page-response'] as const)(
  'returns at the shared deadline despite uncancellable %s and discards late results',
  async (stage) => {
    jest.useFakeTimers();
    let release: () => void = () => {};
    const dns = jest.fn().mockResolvedValue(addresses);
    if (stage === 'classes-dns') {
      dns.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve(addresses);
          }),
      );
    } else {
      dns.mockImplementationOnce(
        () =>
          new Promise((resolve) => setTimeout(() => resolve(addresses), 6000)),
      );
      if (stage === 'page-dns') {
        dns.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = () => resolve(addresses);
            }),
        );
      } else {
        jest
          .mocked(fetchViaUpstreamRoute)
          .mockImplementation(async (_route, url) => {
            if (new URL(url).searchParams.get('ac') === 'list')
              return Response.json(classes);
            return new Promise((resolve) => {
              release = () => resolve(Response.json(list));
            });
          });
      }
    }
    setUrlGuardDnsLookupForTests(dns);
    let completed = false;
    const pending = checkSourceCategory('cms:5').then((result) => {
      completed = true;
      return result;
    });
    await settle();
    jest.advanceTimersByTime(6000);
    await settle();
    if (stage !== 'classes-dns') expect(dns).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(3999);
    await settle();
    expect(completed).toBe(false);
    jest.advanceTimersByTime(1);
    expect(await pending).toEqual({
      query: 'cms:5',
      outcome: 'error',
      latencyMs: 10_000,
      itemCount: 0,
      error: '分类检测超时',
    });
    expect(db.recordCategoryHealth).not.toHaveBeenCalled();
    release();
    await settle();
    expect(db.recordCategoryHealth).not.toHaveBeenCalled();
    if (stage === 'classes-dns') {
      expect(
        jest
          .mocked(fetchViaUpstreamRoute)
          .mock.calls.some(
            ([, url]) => new URL(url).searchParams.get('ac') === 'videolist',
          ),
      ).toBe(false);
    }
    expect(jest.getTimerCount()).toBe(0);
  },
);

it.each(['parent', 'child'] as const)(
  'keeps the shared deadline and discards late empty-parent fallback results at %s',
  async (stage) => {
    jest.useFakeTimers();
    let release: () => void = () => {};
    jest
      .mocked(fetchViaUpstreamRoute)
      .mockImplementation(async (_route, url) => {
        const params = new URL(url).searchParams;
        if (params.get('ac') === 'list')
          return Response.json({
            ...classes,
            class: [
              ...classes.class,
              { type_id: 6, type_pid: 5, type_name: '都市' },
            ],
          });
        if (stage === 'child' && params.get('t') === '5') {
          return new Promise((resolve) =>
            setTimeout(
              () => resolve(Response.json({ code: 1, list: [] })),
              6000,
            ),
          );
        }
        return new Promise((resolve) => {
          release = () =>
            resolve(
              Response.json(stage === 'parent' ? { code: 1, list: [] } : list),
            );
        });
      });
    const pending = checkSourceCategory('cms:5');
    await settle();
    jest.advanceTimersByTime(6000);
    await settle();
    jest.advanceTimersByTime(4000);
    expect(await pending).toMatchObject({
      outcome: 'error',
      latencyMs: 10_000,
      error: '分类检测超时',
    });
    release();
    await settle();
    expect(db.recordCategoryHealth).not.toHaveBeenCalled();
    expect(fetchViaUpstreamRoute).toHaveBeenCalledTimes(
      stage === 'parent' ? 2 : 3,
    );
    expect(jest.getTimerCount()).toBe(0);
  },
);

it.each(['http://127.0.0.1/api', 'ftp://category.example/api'])(
  'excludes local URL safety rejection on frontend class loading and manual checks: %s',
  async (api) => {
    site.api = api;
    await expect(
      getSourceCategory(new URLSearchParams('q=cms:5'), user),
    ).rejects.toMatchObject({ cause: expect.any(UrlValidationError) });
    await expect(checkSourceCategory('cms:5')).rejects.toMatchObject({
      cause: expect.any(UrlValidationError),
    });
    expect(fetchViaUpstreamRoute).not.toHaveBeenCalled();
    expect(db.recordCategoryHealth).not.toHaveBeenCalled();
  },
);

it('retains wrapped URL validation causes without changing the common request error type', async () => {
  const error = await requestSourceJson('分类', 'http://127.0.0.1/api').catch(
    (error: unknown) => error,
  );
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(UrlValidationError);
  expect(error).toMatchObject({
    message: '分类请求失败 (UrlValidationError)',
    cause: expect.objectContaining({ reason: 'Blocked destination' }),
  });
});

it('still samples DNS lookup failures as network errors in both entry points', async () => {
  setUrlGuardDnsLookupForTests(
    jest.fn().mockRejectedValue(new Error('ENOTFOUND')),
  );
  await expect(
    getSourceCategory(new URLSearchParams('q=cms:5'), user),
  ).rejects.toThrow();
  expect(await checkSourceCategory('cms:5')).toMatchObject({
    outcome: 'error',
  });
  expect(db.recordCategoryHealth).toHaveBeenCalledTimes(2);
  expect(db.recordCategoryHealth).toHaveBeenLastCalledWith(
    expect.objectContaining({ errorCount: 1, latencySamples: 0 }),
  );
});
