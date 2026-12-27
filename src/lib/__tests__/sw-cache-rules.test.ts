import * as fs from 'fs';
import * as path from 'path';

import {
  clearLegacySwCaches,
  composeRuntimeCaching,
  LEGACY_SW_CACHE_NAMES,
  shouldHandleBangumiCoverCache,
  shouldHandleImageProxyCache,
  shouldHandleTmdbImageCache,
  shouldHandleVodSegmentCache,
} from '../sw-cache-rules';

type RuntimeCacheRule = {
  matcher: RegExp | ((ctx: MatchContext) => boolean);
  method?: string;
  handler: { cacheName?: string };
};

type MatchContext = {
  url: URL;
  request: {
    method: string;
    destination: string;
    headers: {
      get: (name: string) => string | null;
      has: (name: string) => boolean;
    };
  };
  sameOrigin: boolean;
};

const APP_ORIGIN = 'https://icetv.example';

// Jest 27 不解析 ESM-only 包的 exports 子路径，直接读取并求值 node_modules 中的真实 @serwist/next/worker 源码。
function loadProductionDefaultCache(): RuntimeCacheRule[] {
  const workerPath = path.resolve(
    process.cwd(),
    'node_modules/@serwist/next/dist/index.worker.js',
  );
  const source = fs
    .readFileSync(workerPath, 'utf8')
    .replace(/^import\s+\{[^}]+\}\s+from\s+['"]serwist['"];?\s*/m, '')
    .replace(
      /export\s+\{\s*PAGES_CACHE_NAME\s*,\s*defaultCache\s*\};?\s*$/m,
      'moduleExports.defaultCache = defaultCache;',
    );

  class StrategyStub {
    cacheName?: string;
    constructor(options?: { cacheName?: string }) {
      this.cacheName = options?.cacheName;
    }
  }
  class PluginStub {
    constructor(public options?: unknown) {}
  }

  const moduleExports: { defaultCache?: RuntimeCacheRule[] } = {};
  const evaluate = new Function(
    'process',
    'NetworkOnly',
    'CacheFirst',
    'StaleWhileRevalidate',
    'NetworkFirst',
    'ExpirationPlugin',
    'RangeRequestsPlugin',
    'moduleExports',
    source,
  ) as (...args: unknown[]) => void;
  evaluate(
    { env: { NODE_ENV: 'production' } },
    StrategyStub,
    StrategyStub,
    StrategyStub,
    StrategyStub,
    PluginStub,
    PluginStub,
    moduleExports,
  );

  if (
    !Array.isArray(moduleExports.defaultCache) ||
    moduleExports.defaultCache.length < 10
  ) {
    throw new Error('未能从 @serwist/next/worker 加载生产版 defaultCache');
  }
  return moduleExports.defaultCache;
}

// 与 serwist 的 RegExpRoute / Route 匹配语义一致：
// RegExpRoute 对跨域请求要求正则从 URL 开头（index === 0）匹配。
function matchesRule(
  rule: RuntimeCacheRule,
  rawUrl: string,
  options?: {
    method?: string;
    destination?: string;
    headers?: Record<string, string>;
  },
): boolean {
  const method = options?.method ?? 'GET';
  if (rule.method && rule.method !== method) return false;
  const url = new URL(rawUrl, APP_ORIGIN);
  const sameOrigin = url.origin === APP_ORIGIN;
  const headerMap = new Map(
    Object.entries(options?.headers ?? {}).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );
  const request = {
    method,
    destination: options?.destination ?? '',
    headers: {
      get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
      has: (name: string) => headerMap.has(name.toLowerCase()),
    },
  };

  if (rule.matcher instanceof RegExp) {
    const result = rule.matcher.exec(url.href);
    if (!result) return false;
    if (!sameOrigin && result.index !== 0) return false;
    return true;
  }

  return Boolean(rule.matcher({ url, request, sameOrigin }));
}

function buildComposedProductionRules(): RuntimeCacheRule[] {
  const customRules: RuntimeCacheRule[] = [
    {
      matcher: ({ url, request, sameOrigin }) =>
        shouldHandleVodSegmentCache({
          sameOrigin,
          method: request.method,
          pathname: url.pathname,
          liveFlag: url.searchParams.get('icetv-live'),
          hasRangeHeader: request.headers.has('range'),
        }),
      handler: { cacheName: 'vod-segment-cache' },
    },
    {
      matcher: ({ url, sameOrigin }) =>
        sameOrigin &&
        shouldHandleImageProxyCache({
          pathname: url.pathname,
          search: url.search,
        }),
      handler: { cacheName: 'cover-proxy-cache' },
    },
    {
      matcher: ({ url, sameOrigin }) =>
        sameOrigin && shouldHandleTmdbImageCache({ pathname: url.pathname }),
      handler: { cacheName: 'tmdb-image-cache' },
    },
    {
      matcher: ({ url, sameOrigin }) =>
        sameOrigin && shouldHandleBangumiCoverCache({ pathname: url.pathname }),
      handler: { cacheName: 'bangumi-cover-cache' },
    },
  ];
  return composeRuntimeCaching(customRules, loadProductionDefaultCache());
}

describe('composeRuntimeCaching', () => {
  it('places custom rules before defaults and drops apis, cross-origin and catch-all rules', () => {
    const customRule = { matcher: () => true, handler: { cacheName: 'mine' } };
    const apiRule = { matcher: () => true, handler: { cacheName: 'apis' } };
    const crossOriginRule = {
      matcher: () => true,
      handler: { cacheName: 'cross-origin' },
    };
    const catchAllRule = { matcher: /.*/i, handler: {} };
    const pagesRule = {
      matcher: () => true,
      handler: { cacheName: 'pages' },
    };

    expect(
      composeRuntimeCaching(
        [customRule],
        [apiRule, pagesRule, crossOriginRule, catchAllRule],
      ),
    ).toEqual([customRule, pagesRule]);
  });

  it('uses real production defaultCache and matches zero rules for cross-origin media and images', () => {
    const rules = buildComposedProductionRules();

    expect(
      rules.some((rule) => rule.handler.cacheName === 'cross-origin'),
    ).toBe(false);
    expect(
      rules.some(
        (rule) =>
          rule.matcher instanceof RegExp && rule.matcher.source === '.*',
      ),
    ).toBe(false);

    const crossOriginUrls = [
      'https://cdn.example.com/hls/seg-001.ts',
      'https://cdn.example.com/hls/index.m3u8?token=abc',
      'https://cdn.example.com/videos/movie.mp4',
      'https://img.example.com/poster/cover.jpg',
      'https://img.example.com/poster/cover.webp',
      'https://other.example.com/api/image-proxy?url=https%3A%2F%2Ffoo.bar%2Fa.jpg',
      'https://other.example.com/api/bangumi-cover/l/27/ff/377130_wDU1x.jpg',
      'https://api.bgm.tv/calendar',
    ];

    for (const targetUrl of crossOriginUrls) {
      const matched = rules.filter((rule) => matchesRule(rule, targetUrl));
      expect({ targetUrl, matched }).toEqual({ targetUrl, matched: [] });
    }
  });

  it('keeps Google Fonts and same-origin navigation/page caching rules intact', () => {
    const rules = buildComposedProductionRules();

    expect(
      rules.find((rule) =>
        matchesRule(rule, 'https://fonts.gstatic.com/s/inter/v1/font.woff2'),
      )?.handler.cacheName,
    ).toBe('google-fonts-webfonts');
    expect(
      rules.find((rule) =>
        matchesRule(rule, 'https://fonts.googleapis.com/css2?family=Inter'),
      )?.handler.cacheName,
    ).toBe('google-fonts-stylesheets');

    expect(
      rules.find((rule) =>
        matchesRule(rule, `${APP_ORIGIN}/play`, {
          headers: { 'Content-Type': 'text/html' },
        }),
      )?.handler.cacheName,
    ).toBe('pages');
    expect(
      rules.find((rule) =>
        matchesRule(rule, `${APP_ORIGIN}/play`, {
          headers: { RSC: '1' },
        }),
      )?.handler.cacheName,
    ).toBe('pages-rsc');
    expect(
      rules.find((rule) => matchesRule(rule, `${APP_ORIGIN}/api/detail?id=1`)),
    ).toBeUndefined();
  });
});

describe('clearLegacySwCaches', () => {
  const originalCaches = globalThis.caches;

  afterEach(() => {
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: originalCaches,
    });
  });

  it('deletes only legacy cross-origin cache without touching other caches', async () => {
    const deleteMock = jest.fn().mockResolvedValue(true);
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: { delete: deleteMock },
    });

    await clearLegacySwCaches();

    expect(LEGACY_SW_CACHE_NAMES).toEqual(['cross-origin']);
    expect(deleteMock).toHaveBeenCalledTimes(1);
    expect(deleteMock).toHaveBeenCalledWith('cross-origin');
  });
});

describe('shouldHandleVodSegmentCache', () => {
  const baseInput = {
    sameOrigin: true,
    method: 'GET',
    pathname: '/api/proxy/segment',
    liveFlag: null,
    hasRangeHeader: false,
  };

  it('allows complete same-origin vod segment requests', () => {
    expect(shouldHandleVodSegmentCache(baseInput)).toBe(true);
  });

  it('skips range and live segment requests', () => {
    expect(
      shouldHandleVodSegmentCache({ ...baseInput, hasRangeHeader: true }),
    ).toBe(false);
    expect(shouldHandleVodSegmentCache({ ...baseInput, liveFlag: '1' })).toBe(
      false,
    );
  });
});

describe('cover image cache matchers', () => {
  it('matches proxied and bangumi cover requests', () => {
    expect(
      shouldHandleImageProxyCache({
        pathname: '/api/image-proxy',
        search: '?url=https%3A%2F%2Fexample.com%2Fa.jpg',
      }),
    ).toBe(true);
    expect(
      shouldHandleBangumiCoverCache({
        pathname: '/api/bangumi-cover/l/27/ff/377130_wDU1x.jpg',
      }),
    ).toBe(true);
  });
});
