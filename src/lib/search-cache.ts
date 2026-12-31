import { createAsyncSemaphore } from '@/lib/async-semaphore';
import {
  getServerCacheBudget,
  getUpstreamSearchConcurrency,
} from '@/lib/cache-budget-profile';
import type { ApiSite } from '@/lib/config';
import { createSwrCache } from '@/lib/server-cache';
import { createSharedServerCache } from '@/lib/shared-server-cache';
import { SearchResult } from '@/lib/types';

export type CachedPageStatus = 'ok' | 'timeout' | 'forbidden' | 'invalid';

export interface CachedPageEntry {
  status: CachedPageStatus;
  data: SearchResult[];
  pageCount?: number;
}

export interface SearchPageLoadResult {
  results: SearchResult[];
  pageCount?: number;
  failed?: boolean;
}

export interface SearchAggregateCacheParams {
  query: string;
  apiSites: ApiSite[];
  maxSearchPages: number;
  disableYellowFilter: boolean;
}

export interface CachedSearchAggregateEntry {
  results: SearchResult[];
  failedSources?: string[];
}

const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const SEARCH_CACHE_STALE_MS = 10 * 60 * 1000;
const SEARCH_EMPTY_CACHE_TTL_MS = 60 * 1000;
const SEARCH_EMPTY_CACHE_STALE_MS = 60 * 1000;
const SEARCH_AGGREGATE_CACHE_TTL_MS = 2 * 60 * 1000;
const SEARCH_AGGREGATE_CACHE_STALE_MS = 3 * 60 * 1000;
const SEARCH_CACHE = createSwrCache<CachedPageEntry>({
  name: 'search-pages',
  ...getServerCacheBudget('search-pages'),
  freshMs: SEARCH_CACHE_TTL_MS,
  staleMs: SEARCH_CACHE_STALE_MS,
});
const SEARCH_EMPTY_CACHE = createSwrCache<CachedPageEntry>({
  name: 'search-empty-pages',
  ...getServerCacheBudget('search-empty-pages'),
  freshMs: SEARCH_EMPTY_CACHE_TTL_MS,
  staleMs: SEARCH_EMPTY_CACHE_STALE_MS,
});
const SEARCH_AGGREGATE_CACHE =
  createSharedServerCache<CachedSearchAggregateEntry>({
    name: 'search-aggregates-v3',
    ...getServerCacheBudget('search-aggregates'),
    freshMs: SEARCH_AGGREGATE_CACHE_TTL_MS,
    staleMs: SEARCH_AGGREGATE_CACHE_STALE_MS,
    maxWaitMs: 20_000,
    shouldCache: (entry) => entry.results.length > 0,
  });
const SEARCH_AGGREGATE_REFRESH_INFLIGHT: Map<string, Promise<void>> = new Map();
const SHARED_SEARCH_PAGES = createSharedServerCache<SearchPageLoadResult>({
  name: 'search-page-shared-v2',
  ...getServerCacheBudget('search-empty-pages'),
  freshMs: SEARCH_EMPTY_CACHE_TTL_MS,
  staleMs: 0,
  // 共享层保留小型近端预算；非空结果的数据库寿命与成功页对齐。
  // 无 stale 避免本地页刷新再次拿到旧共享值、推迟真正回源。
  getTtl: (entry) => ({
    freshMs:
      !entry.failed && entry.results.length > 0
        ? SEARCH_CACHE_TTL_MS
        : SEARCH_EMPTY_CACHE_TTL_MS,
    staleMs: 0,
  }),
});
// 特殊源只共享非空搜索结果；失败由 loader 抛出，不写入缓存
const SPECIAL_SOURCE_SEARCHES = createSharedServerCache<SearchResult[]>({
  name: 'special-search-v2',
  ...getServerCacheBudget('search-pages'),
  freshMs: SEARCH_CACHE_TTL_MS,
  staleMs: SEARCH_CACHE_STALE_MS,
  shouldCache: (results) => results.length > 0,
});
const SEARCH_AGGREGATE_LOAD_INFLIGHT: Map<
  string,
  Promise<CachedSearchAggregateEntry>
> = new Map();

const SEARCH_INFLIGHT: Map<string, Promise<SearchPageLoadResult>> = new Map();

// 只在缓存/共享租约选中真实 loader 后申请，排队不计入回源超时。
const upstreamSearchGate = createAsyncSemaphore(getUpstreamSearchConcurrency());

export function setUpstreamSearchConcurrency(limit: number): void {
  upstreamSearchGate.setLimit(limit);
}

export function getUpstreamSearchGateStats() {
  return upstreamSearchGate.stats();
}

export function acquireUpstreamSearchSlot(signal?: AbortSignal) {
  return upstreamSearchGate.acquire({
    signal,
    maxWaiting: upstreamSearchGate.stats().limit * 32,
    waitTimeoutMs: 30_000,
  });
}

function makeSearchCacheKey(
  sourceKey: string,
  query: string,
  page: number,
): string {
  return `${sourceKey}::${query.trim()}::${page}`;
}

export function makeSearchAggregateCacheKey(
  params: SearchAggregateCacheParams,
): string {
  const sourceKey = JSON.stringify(
    params.apiSites.map((site) => [
      site.key,
      site.name,
      site.api,
      site.detail || '',
    ]),
  );

  return JSON.stringify([
    params.query.trim(),
    params.maxSearchPages,
    params.disableYellowFilter ? 'yellow-off' : 'yellow-on',
    sourceKey,
  ]);
}

export function peekCachedSearchAggregate(
  params: SearchAggregateCacheParams,
): { entry: CachedSearchAggregateEntry; fresh: boolean } | null {
  const key = makeSearchAggregateCacheKey(params);
  const cached = SEARCH_AGGREGATE_CACHE.peek(key);
  return cached ? { entry: cached.value, fresh: cached.fresh } : null;
}

export async function readCachedSearchAggregate(
  params: SearchAggregateCacheParams,
) {
  const local = peekCachedSearchAggregate(params);
  if (local) return local;
  try {
    const cached = await SEARCH_AGGREGATE_CACHE.peekShared(
      makeSearchAggregateCacheKey(params),
    );
    return cached ? { entry: cached.value, fresh: cached.fresh } : null;
  } catch {
    return null;
  }
}

export function setCachedSearchAggregate(
  params: SearchAggregateCacheParams,
  entry: CachedSearchAggregateEntry,
): void {
  if (entry.results.length === 0) return;

  const key = makeSearchAggregateCacheKey(params);
  SEARCH_AGGREGATE_CACHE.set(key, entry);
}

// 流式任务自行推送逐源事件，完成后用共享层租约发布完整结果。
export async function persistCachedSearchAggregate(
  params: SearchAggregateCacheParams,
  entry: CachedSearchAggregateEntry,
): Promise<void> {
  if (entry.results.length === 0) return;
  await SEARCH_AGGREGATE_CACHE.refresh(
    makeSearchAggregateCacheKey(params),
    () => Promise.resolve(entry),
  );
  if (peekCachedSearchAggregate(params)?.entry !== entry) {
    setCachedSearchAggregate(params, entry);
  }
}

// 只重搜失败源后，用新结果替换这些源在已缓存聚合中的部分；没有缓存时不凭局部结果新建
export function mergeRetriedSearchAggregate(
  params: SearchAggregateCacheParams,
  retriedSources: ReadonlySet<string>,
  retried: CachedSearchAggregateEntry,
): void {
  const cached = peekCachedSearchAggregate(params);
  if (!cached) return;

  setCachedSearchAggregate(params, {
    results: cached.entry.results
      .filter((item) => !retriedSources.has(item.source))
      .concat(retried.results),
    failedSources: (cached.entry.failedSources ?? [])
      .filter((key) => !retriedSources.has(key))
      .concat(retried.failedSources ?? []),
  });
}

export function refreshCachedSearchAggregate(
  params: SearchAggregateCacheParams,
  loader: () => Promise<CachedSearchAggregateEntry>,
): Promise<void> {
  const key = makeSearchAggregateCacheKey(params);
  const existing = SEARCH_AGGREGATE_REFRESH_INFLIGHT.get(key);
  if (existing) return existing;

  const task = SEARCH_AGGREGATE_CACHE.refresh(key, async () => {
    const entry = await loader();
    setCachedSearchAggregate(params, entry);
    return entry;
  }).finally(() => {
    SEARCH_AGGREGATE_REFRESH_INFLIGHT.delete(key);
  });

  SEARCH_AGGREGATE_REFRESH_INFLIGHT.set(key, task);
  return task;
}

export function loadCachedSearchAggregate(
  params: SearchAggregateCacheParams,
  loader: () => Promise<CachedSearchAggregateEntry>,
): Promise<CachedSearchAggregateEntry> {
  const key = makeSearchAggregateCacheKey(params);
  const existing = SEARCH_AGGREGATE_LOAD_INFLIGHT.get(key);
  if (existing) return existing;

  const task = SEARCH_AGGREGATE_CACHE.getOrLoad(key, async () => {
    const entry = await loader();
    setCachedSearchAggregate(params, entry);
    return entry;
  }).finally(() => {
    SEARCH_AGGREGATE_LOAD_INFLIGHT.delete(key);
  });

  SEARCH_AGGREGATE_LOAD_INFLIGHT.set(key, task);
  return task;
}

export function peekCachedSearchPage(
  sourceKey: string,
  query: string,
  page: number,
): { entry: CachedPageEntry; fresh: boolean } | null {
  const key = makeSearchCacheKey(sourceKey, query, page);
  const cached = SEARCH_CACHE.peek(key) || SEARCH_EMPTY_CACHE.peek(key);
  return cached ? { entry: cached.value, fresh: cached.fresh } : null;
}

export function dedupeSearchLoad(
  sourceKey: string,
  query: string,
  page: number,
  loader: () => Promise<SearchPageLoadResult>,
): Promise<SearchPageLoadResult> {
  const key = makeSearchCacheKey(sourceKey, query, page);
  const existing = SEARCH_INFLIGHT.get(key);
  if (existing) return existing;
  const p = SHARED_SEARCH_PAGES.getOrLoad(key, loader).finally(() => {
    SEARCH_INFLIGHT.delete(key);
  });
  SEARCH_INFLIGHT.set(key, p);
  return p;
}

export function loadSpecialSourceSearch(
  sourceKey: string,
  query: string,
  loader: () => Promise<SearchResult[]>,
): Promise<SearchResult[]> {
  return SPECIAL_SOURCE_SEARCHES.getOrLoad(
    makeSearchCacheKey(sourceKey, query, 1),
    loader,
  );
}

export function getCachedSearchPage(
  sourceKey: string,
  query: string,
  page: number,
): CachedPageEntry | null {
  const cached = peekCachedSearchPage(sourceKey, query, page);
  return cached?.fresh ? cached.entry : null;
}

export function setCachedSearchPage(
  sourceKey: string,
  query: string,
  page: number,
  status: CachedPageStatus,
  data: SearchResult[],
  pageCount?: number,
): void {
  const key = makeSearchCacheKey(sourceKey, query, page);
  const entry = {
    status,
    data,
    pageCount,
  };
  if (status === 'invalid' || (status === 'ok' && data.length === 0)) {
    SEARCH_CACHE.invalidate(key);
    SEARCH_EMPTY_CACHE.set(key, entry);
  } else {
    SEARCH_EMPTY_CACHE.invalidate(key);
    SEARCH_CACHE.set(key, entry);
  }
}

export function getSearchCacheStats() {
  return {
    pages: SEARCH_CACHE.stats(),
    emptyPages: SEARCH_EMPTY_CACHE.stats(),
    aggregates: SEARCH_AGGREGATE_CACHE.stats(),
    specialSources: SPECIAL_SOURCE_SEARCHES.stats(),
  };
}

export function clearSearchCachesForTests(): void {
  SEARCH_CACHE.clear();
  SEARCH_EMPTY_CACHE.clear();
  SEARCH_AGGREGATE_CACHE.clear();
  SHARED_SEARCH_PAGES.clear();
  SPECIAL_SOURCE_SEARCHES.clear();
  SEARCH_INFLIGHT.clear();
  SEARCH_AGGREGATE_REFRESH_INFLIGHT.clear();
  SEARCH_AGGREGATE_LOAD_INFLIGHT.clear();
}
