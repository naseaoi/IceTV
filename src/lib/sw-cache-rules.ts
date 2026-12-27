import { isValidTmdbImagePath, isValidTmdbImageSize } from '@/lib/tmdb-image';

// @serwist/next defaultCache also stores Pages Router JSON in next-data.
export const DISPLAY_PAGE_CACHE_NAMES = [
  'pages',
  'pages-rsc',
  'pages-rsc-prefetch',
  'next-data',
] as const;

export async function clearDisplayPageCaches(): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    await Promise.allSettled(
      DISPLAY_PAGE_CACHE_NAMES.map((name) => caches.delete(name)),
    );
  } catch {
    // CacheStorage can be unavailable in private contexts; refreshing still applies the cookie.
  }
}

// @serwist/next defaultCache 曾以 cross-origin 缓存所有跨域请求，升级后在 activate 时释放。
export const LEGACY_SW_CACHE_NAMES = ['cross-origin'] as const;

export async function clearLegacySwCaches(): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    await Promise.allSettled(
      LEGACY_SW_CACHE_NAMES.map((name) => caches.delete(name)),
    );
  } catch {
    // CacheStorage 不可用时跳过清理，不影响 SW 激活。
  }
}

type CacheNamedHandler = {
  cacheName?: string;
};

type RuntimeCacheEntry = {
  matcher?: unknown;
  handler: unknown;
};

const EXCLUDED_DEFAULT_CACHE_NAMES = new Set(['apis', 'cross-origin']);

function isCatchAllMatcher(matcher: unknown): boolean {
  return matcher instanceof RegExp && matcher.source === '.*';
}

// Serwist 按数组顺序取第一条匹配的规则；自定义规则排在默认规则之前，
// 同时剔除默认 apis、cross-origin 与 /.*/ 兜底规则，让跨域与未匹配请求直接走浏览器网络。
export function composeRuntimeCaching<T extends RuntimeCacheEntry>(
  customEntries: T[],
  defaultEntries: T[],
): T[] {
  return [
    ...customEntries,
    ...defaultEntries.filter((entry) => {
      const handler = entry.handler as CacheNamedHandler;
      if (
        handler.cacheName &&
        EXCLUDED_DEFAULT_CACHE_NAMES.has(handler.cacheName)
      ) {
        return false;
      }
      return !isCatchAllMatcher(entry.matcher);
    }),
  ];
}

export function shouldHandleVodSegmentCache(input: {
  sameOrigin: boolean;
  method: string;
  pathname: string;
  liveFlag: string | null;
  hasRangeHeader: boolean;
}): boolean {
  return (
    input.sameOrigin &&
    input.method === 'GET' &&
    input.pathname === '/api/proxy/segment' &&
    input.liveFlag !== '1' &&
    !input.hasRangeHeader
  );
}

export function shouldHandleImageProxyCache(input: {
  pathname: string;
  search: string;
}): boolean {
  return /^\/api\/image-proxy\?url=.+$/.test(input.pathname + input.search);
}

export function shouldHandleBangumiCoverCache(input: {
  pathname: string;
}): boolean {
  return /^\/api\/bangumi-cover\/[lcmgs]\//i.test(input.pathname);
}

export function shouldHandleTmdbImageCache(input: {
  pathname: string;
}): boolean {
  const match = /^\/api\/tmdb-image\/([^/]+)(\/[^/]+)$/.exec(input.pathname);
  return Boolean(
    match && isValidTmdbImageSize(match[1]) && isValidTmdbImagePath(match[2]),
  );
}
