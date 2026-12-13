'use client';

import type {
  FavoriteBatchInput,
  FavoriteLibraryItem,
  FavoriteWorkQuery,
} from '@/features/favorites/lib/library-query';
import {
  normalizeSearchQueryInput,
  SEARCH_HISTORY_LIMIT,
} from '@/features/search/lib/searchQuery';

import { getAuthInfoFromBrowserCookie } from './auth.client';
import { isCatalogFavoriteSource } from './catalog-favorites';
import {
  cacheManager,
  createCacheFirstReader,
  createKeyedCacheFirstReader,
  createOptimisticWriter,
  fetchFromApi,
  fetchWithAuth,
  handleDatabaseOperationFailure,
  invalidatePlayRecordsReadFlights,
  readPlayRecordsFromNetwork,
  reportPlaybackRecordsReadFailure,
  retryClientRequest,
} from './db.client.internal';
import type { PlayRecordPage } from './play-records';
import {
  DEFAULT_RECENT_PLAY_RECORD_LIMIT,
  MAX_DELETE_PLAY_RECORD_KEYS,
  MAX_READ_PLAY_RECORD_KEYS,
  mergePlayRecordUpdateBaseline,
  normalizePlayRecordLimit,
} from './play-records';
import type {
  EpisodeProgressEntry,
  Favorite,
  PlayRecord,
  SkipConfig,
} from './types';

export type { Favorite, PlayRecord, SkipConfig } from './types';

/**
 * 生成存储key
 */
export function generateStorageKey(source: string, id: string): string {
  return `${source}+${id}`;
}

// ================================================================
// 模式A工厂实例：缓存优先+后台同步（读操作）
// ================================================================

const _getSearchHistory = createCacheFirstReader<string[]>({
  getCached: () => cacheManager.getCachedSearchHistory(),
  setCached: (data) => cacheManager.cacheSearchHistory(data),
  fetchApi: () => fetchFromApi<string[]>(`/api/searchhistory`),
  eventName: 'searchHistoryUpdated',
  fallback: [],
});

const _getAllFavorites = createCacheFirstReader<Record<string, Favorite>>({
  getCached: () => cacheManager.getCachedFavorites(),
  setCached: (data) => cacheManager.cacheFavorites(data),
  fetchApi: () => fetchFromApi<Record<string, Favorite>>(`/api/favorites`),
  eventName: 'favoritesUpdated',
  fallback: {},
});

async function fetchPlayRecordsByKeys(
  keys: string[],
  signal: AbortSignal,
): Promise<Record<string, PlayRecord>> {
  const records: Record<string, PlayRecord> = {};
  for (let index = 0; index < keys.length; index += MAX_READ_PLAY_RECORD_KEYS) {
    if (signal.aborted)
      throw signal.reason ?? new DOMException('Request aborted', 'AbortError');
    const params = new URLSearchParams();
    keys
      .slice(index, index + MAX_READ_PLAY_RECORD_KEYS)
      .forEach((key) => params.append('keys', key));
    Object.assign(
      records,
      await fetchFromApi<Record<string, PlayRecord>>(
        `/api/playrecords?${params}`,
        { signal },
      ),
    );
  }
  return records;
}

const _getFavorite = createKeyedCacheFirstReader<Favorite>({
  getCached: () => cacheManager.getCachedFavorites(),
  setCached: (data) => cacheManager.cacheFavorites(data),
  fetchApi: async ([key]) => {
    const favorite = await fetchFromApi<Favorite | null>(
      `/api/favorites?key=${encodeURIComponent(key)}`,
    );
    return favorite ? { [key]: favorite } : {};
  },
  eventName: 'favoritesUpdated',
});

async function fetchSkipConfig(
  source: string,
  id: string,
  signal?: AbortSignal,
) {
  const username = getAuthInfoFromBrowserCookie()?.username;
  const assertCurrent = () => {
    if (
      !username ||
      signal?.aborted ||
      getAuthInfoFromBrowserCookie()?.username !== username
    )
      throw new DOMException('Skip config read cancelled', 'AbortError');
  };
  assertCurrent();
  const params = new URLSearchParams({ source, id });
  try {
    const config = await fetchFromApi<SkipConfig | null>(
      `/api/skipconfigs?${params}`,
      signal ? { signal } : undefined,
    );
    assertCurrent();
    return config;
  } catch (error) {
    assertCurrent();
    throw error;
  }
}

// ================================================================
// 模式B工厂实例：乐观更新（写/删操作）
// ================================================================

const PLAY_RECORD_SAVE_DRAIN_TIMEOUT_MS = 5000;
const inFlightPlayRecordSaves = new Map<Promise<void>, string>();

function trackPlayRecordSave(key: string, request: Promise<void>) {
  inFlightPlayRecordSaves.set(request, key);
  const release = () => inFlightPlayRecordSaves.delete(request);
  request.then(release, release);
  return request;
}

// 服务端删除会清掉进度水位，删除后才到达的旧保存会重建记录；
// 先等本标签页同键的保存（含重试）结束再删，超时照常删除。
async function waitForPlayRecordSaves(keys: string[] | 'all') {
  const keySet = keys === 'all' ? null : new Set(keys);
  const pending = [...inFlightPlayRecordSaves]
    .filter(([, key]) => !keySet || keySet.has(key))
    .map(([request]) => request);
  if (pending.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled(pending),
    new Promise((resolve) => {
      timer = setTimeout(resolve, PLAY_RECORD_SAVE_DRAIN_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
}

const _writeFavorites = createOptimisticWriter<Record<string, Favorite>>({
  getCached: () => cacheManager.getCachedFavorites(),
  setCached: (data) => cacheManager.cacheFavorites(data),
  eventName: 'favoritesUpdated',
  refreshAfterColdWrite: () => refreshFavoritesCache().then(() => {}),
});

const _writeSearchHistory = createOptimisticWriter<string[]>({
  getCached: () => cacheManager.getCachedSearchHistory(),
  setCached: (data) => cacheManager.cacheSearchHistory(data),
  eventName: 'searchHistoryUpdated',
  refreshAfterColdWrite: async () => {
    const history = await fetchFromApi<string[]>('/api/searchhistory');
    cacheManager.cacheSearchHistory(history);
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', { detail: history }),
    );
  },
});

// ================================================================
// 导出的业务函数
// ================================================================

// ---- 播放记录 ----

export { reportPlaybackRecordsReadFailure };

export function readPlayRecordsForPlayback(
  keys: string[],
  options?: { timeoutMs?: number },
): Promise<Record<string, PlayRecord>> {
  return readPlayRecordsFromNetwork(keys, fetchPlayRecordsByKeys, options);
}

export async function getPlayRecordPage(
  limit = DEFAULT_RECENT_PLAY_RECORD_LIMIT,
  cursor?: string | null,
  options?: { filter?: 'updated' | 'shelved'; signal?: AbortSignal },
): Promise<PlayRecordPage> {
  const normalizedLimit = normalizePlayRecordLimit(limit);
  const params = new URLSearchParams({
    format: 'page',
    limit: String(normalizedLimit),
  });
  if (cursor) {
    params.set('cursor', cursor);
  }

  if (options?.filter) {
    params.set('filter', options.filter);
  }

  const page = await fetchFromApi<PlayRecordPage>(
    `/api/playrecords?${params.toString()}`,
    options?.signal ? { signal: options.signal } : undefined,
  );
  return page;
}

async function writePlayRecords(
  syncToServer: () => Promise<void>,
  failureMessage?: string,
): Promise<void> {
  try {
    await syncToServer();
  } catch (error) {
    await handleDatabaseOperationFailure('playRecords', error, failureMessage);
    throw error;
  } finally {
    window.dispatchEvent(new Event('userLibraryUpdated'));
  }
}

export async function savePlayRecord(
  source: string,
  id: string,
  record: PlayRecord,
): Promise<void> {
  const key = generateStorageKey(source, id);
  const { episode_progress: _ignored, ...normalizedRecord } =
    mergePlayRecordUpdateBaseline(undefined, record);
  return writePlayRecords(() =>
    trackPlayRecordSave(
      key,
      retryClientRequest(
        () =>
          fetchWithAuth('/api/playrecords', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key, record: normalizedRecord }),
            keepalive: true,
          }).then(() => {}),
        { retries: 2, delayMs: 600 },
      ),
    ),
  );
}

export async function deletePlayRecord(
  source: string,
  id: string,
): Promise<void> {
  const key = generateStorageKey(source, id);
  await writePlayRecords(async () => {
    await waitForPlayRecordSaves([key]);
    await fetchWithAuth(`/api/playrecords?key=${encodeURIComponent(key)}`, {
      method: 'DELETE',
    });
    invalidatePlayRecordsReadFlights();
  }, '删除播放记录失败，请重试');
  notifyMessagesUpdated();
}

export async function deletePlayRecords(keys: string[]): Promise<void> {
  const uniqueKeys = [...new Set(keys)];
  if (!uniqueKeys.length) return;
  for (
    let offset = 0;
    offset < uniqueKeys.length;
    offset += MAX_DELETE_PLAY_RECORD_KEYS
  ) {
    const batch = uniqueKeys.slice(
      offset,
      offset + MAX_DELETE_PLAY_RECORD_KEYS,
    );
    await writePlayRecords(
      async () => {
        await waitForPlayRecordSaves(batch);
        await fetchWithAuth('/api/playrecords', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ keys: batch }),
        });
        invalidatePlayRecordsReadFlights();
      },
      offset
        ? `已删除 ${offset} 条，${uniqueKeys.length - offset} 条未删除，请重试`
        : '删除播放记录失败，请重试',
    );
  }
  notifyMessagesUpdated();
}

export async function deduplicatePlayRecords(
  keepKey: string,
  preserveKey?: string,
  isCurrent: () => boolean = () => true,
): Promise<EpisodeProgressEntry[] | undefined> {
  const username = getAuthInfoFromBrowserCookie()?.username;
  if (!username) return;
  // 删除键由服务端发现，发请求前先等本标签页已在途的进度保存。
  await waitForPlayRecordSaves('all');
  if (!isCurrent() || getAuthInfoFromBrowserCookie()?.username !== username)
    return;

  // 后台维护只请求一次，避免鉴权重试或全局提示打断播放。
  const response = await fetch('/api/playrecords', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'deduplicate', keepKey, preserveKey }),
    keepalive: true,
  });
  if (!response.ok)
    throw new Error(`播放记录去重请求失败 (${response.status})`);
  const { deletedKeys, episodeProgress } = (await response.json()) as {
    deletedKeys: string[];
    episodeProgress?: EpisodeProgressEntry[];
  };
  if (
    !deletedKeys.length ||
    getAuthInfoFromBrowserCookie()?.username !== username
  )
    return;
  invalidatePlayRecordsReadFlights();
  window.dispatchEvent(new Event('userLibraryUpdated'));
  notifyMessagesUpdated();
  return episodeProgress;
}

async function patchPlayRecordState(
  source: string,
  id: string,
  body: Record<string, unknown>,
  failureMessage: string,
): Promise<PlayRecord> {
  try {
    const key = generateStorageKey(source, id);
    const response = await fetchWithAuth('/api/playrecords', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, ...body }),
    });
    const record = (await response.json()) as PlayRecord;
    applyPlayRecordStateUpdates({ [key]: record });

    return record;
  } catch (error) {
    await handleDatabaseOperationFailure('playRecords', error, failureMessage);
    throw error;
  }
}

function notifyMessagesUpdated(): void {
  window.dispatchEvent(new CustomEvent('messagesUpdated'));
}

export async function markPlayRecordUpdateRead(
  source: string,
  id: string,
  readThroughEpisodes?: number,
): Promise<PlayRecord> {
  const record = await patchPlayRecordState(
    source,
    id,
    {
      action: 'mark-update-read',
      readThroughEpisodes,
    },
    '标记已读失败，请重试',
  );
  notifyMessagesUpdated();
  return record;
}

export async function setPlayRecordTracking(
  source: string,
  id: string,
  enabled: boolean,
): Promise<PlayRecord> {
  const record = await patchPlayRecordState(
    source,
    id,
    {
      action: 'set-tracking',
      trackingEnabled: enabled,
    },
    '追更设置保存失败，请重试',
  );
  notifyMessagesUpdated();
  return record;
}

export async function clearAllPlayRecords(): Promise<void> {
  await writePlayRecords(async () => {
    await waitForPlayRecordSaves('all');
    await fetchWithAuth('/api/playrecords', { method: 'DELETE' });
    invalidatePlayRecordsReadFlights();
  }, '删除播放记录失败，请重试');
  notifyMessagesUpdated();
}

export function applyPlayRecordStateUpdates(
  updates: Record<string, PlayRecord>,
): void {
  window.dispatchEvent(
    new CustomEvent('playRecordStatesUpdated', { detail: updates }),
  );
}

// ---- 搜索历史 ----

export async function getSearchHistory(): Promise<string[]> {
  return _getSearchHistory();
}

export async function addSearchHistory(keyword: string): Promise<void> {
  const trimmed = normalizeSearchQueryInput(keyword);
  if (!trimmed) return;

  const buildNewHistory = (arr: string[]): string[] => {
    const newHistory = [trimmed, ...arr.filter((k) => k !== trimmed)];
    const limit = SEARCH_HISTORY_LIMIT;
    if (newHistory.length > limit) {
      newHistory.length = limit;
    }
    return newHistory;
  };

  try {
    await _writeSearchHistory({
      affectedKeys: [trimmed],
      rollbackOnError: false,
      mutateCached: buildNewHistory,
      syncToServer: () =>
        fetchWithAuth('/api/searchhistory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ keyword: trimmed }),
        }).then(() => {}),
      onServerError: (err) =>
        handleDatabaseOperationFailure('searchHistory', err),
    });
  } catch {
    // 自动记录搜索历史的失败由数据层反馈。
  }
}

export async function clearSearchHistory(): Promise<void> {
  await _writeSearchHistory({
    affectedKeys: 'all',
    mutateCached: () => [],
    syncToServer: () =>
      fetchWithAuth('/api/searchhistory', { method: 'DELETE' }).then(() => {}),
    onServerError: (err) =>
      handleDatabaseOperationFailure(
        'searchHistory',
        err,
        '清空搜索历史失败，请重试',
      ),
  });
}

export async function deleteSearchHistory(keyword: string): Promise<void> {
  const trimmed = normalizeSearchQueryInput(keyword);
  if (!trimmed) return;

  return _writeSearchHistory({
    affectedKeys: [trimmed],
    mutateCached: (cached) => cached.filter((k) => k !== trimmed),
    syncToServer: () =>
      fetchWithAuth(
        `/api/searchhistory?keyword=${encodeURIComponent(trimmed)}`,
        { method: 'DELETE' },
      ).then(() => {}),
    onServerError: async (err) => {
      await handleDatabaseOperationFailure('searchHistory', err);
    },
  });
}

// ---- 收藏 ----

export async function getAllFavorites(): Promise<Record<string, Favorite>> {
  return _getAllFavorites();
}

export function getCachedFavoritesSnapshot(): Record<string, Favorite> | null {
  if (typeof window === 'undefined') {
    return null;
  }

  return cacheManager.getCachedFavorites();
}

async function refreshFavoritesCache(
  expectedUsername?: string,
): Promise<boolean> {
  const favorites =
    await fetchFromApi<Record<string, Favorite>>('/api/favorites');
  if (
    expectedUsername &&
    getAuthInfoFromBrowserCookie()?.username !== expectedUsername
  )
    return false;
  cacheManager.cacheFavorites(favorites);
  window.dispatchEvent(
    new CustomEvent('favoritesUpdated', { detail: favorites }),
  );
  return true;
}

async function refreshFavoritesAfterWrite(
  expectedUsername?: string,
): Promise<void> {
  if (await refreshFavoritesCache(expectedUsername))
    window.dispatchEvent(new Event('userLibraryUpdated'));
}

export async function getFavoriteForWork(
  work: FavoriteWorkQuery,
): Promise<FavoriteLibraryItem | null> {
  const params = new URLSearchParams({ format: 'work', ...work });
  return fetchFromApi<FavoriteLibraryItem | null>(
    `/api/favorites?${params.toString()}`,
  );
}

export async function batchFavorites(
  input: FavoriteBatchInput,
): Promise<{ affected: number }> {
  try {
    const result = await fetchWithAuth('/api/favorites/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const data = (await result.json()) as { affected: number };
    await refreshFavoritesAfterWrite();
    return data;
  } catch (error) {
    await handleDatabaseOperationFailure('favorites', error);
    throw error;
  }
}

const catalogBindingSessions = new Set<string>();

export async function bindCatalogFavorites(key?: string): Promise<void> {
  const username = getAuthInfoFromBrowserCookie()?.username;
  if (!username) return;
  if (!key) {
    if (catalogBindingSessions.has(username)) return;
    catalogBindingSessions.add(username);
  }
  try {
    const response = await fetchWithAuth('/api/favorites/catalog-bind', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(key ? { key } : {}),
    });
    const payload = await response.json();
    const results = key ? [payload] : payload.results;
    if (getAuthInfoFromBrowserCookie()?.username !== username) return;
    if (
      Array.isArray(results) &&
      results.some((result) => result.status === 'bound')
    ) {
      await refreshFavoritesAfterWrite(username);
    }
  } catch {
    // 后台补绑定失败保持目录收藏，等待下一会话按服务端退避重试。
  }
}

export async function saveFavorite(
  source: string,
  id: string,
  favorite: Favorite,
): Promise<string> {
  const key = generateStorageKey(source, id);
  try {
    const response = await fetchWithAuth('/api/favorites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, favorite }),
    });
    const result = (await response.json()) as { key: string };
    // 合并可能删除另一目录键，成功后以服务端快照刷新，避免缓存保留幽灵收藏。
    await refreshFavoritesAfterWrite();
    if (isCatalogFavoriteSource(result.key.split('+')[0])) {
      void bindCatalogFavorites(result.key);
    }
    return result.key;
  } catch (error) {
    await handleDatabaseOperationFailure('favorites', error);
    throw error;
  }
}

export async function setFavoriteTracking(
  source: string,
  id: string,
  enabled: boolean,
): Promise<Favorite> {
  const key = generateStorageKey(source, id);
  try {
    const response = await fetchWithAuth('/api/favorites', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, trackingEnabled: enabled }),
    });
    const { favorite } = (await response.json()) as { favorite: Favorite };
    const cached = cacheManager.getCachedFavorites();
    if (cached?.[key]) {
      const next = { ...cached, [key]: favorite };
      cacheManager.cacheFavorites(next);
      window.dispatchEvent(
        new CustomEvent('favoritesUpdated', { detail: next }),
      );
    }
    // 追更列表等视图依赖写入完成信号，缓存未命中时也要派发。
    window.dispatchEvent(new Event('userLibraryUpdated'));
    notifyMessagesUpdated();
    return favorite;
  } catch (error) {
    await handleDatabaseOperationFailure(
      'favorites',
      error,
      '追更设置保存失败，请重试',
    );
    throw error;
  }
}

export async function deleteFavorite(
  source: string,
  id: string,
): Promise<void> {
  const key = generateStorageKey(source, id);
  return _writeFavorites({
    affectedKeys: [key],
    mutateCached: (cached) => {
      delete cached[key];
      return cached;
    },
    syncToServer: () =>
      fetchWithAuth(`/api/favorites?key=${encodeURIComponent(key)}`, {
        method: 'DELETE',
      }).then(() => {}),
    onServerError: async (err) => {
      await handleDatabaseOperationFailure('favorites', err);
    },
  });
}

export async function isFavorited(
  source: string,
  id: string,
): Promise<boolean> {
  const key = generateStorageKey(source, id);

  return !!(await _getFavorite([key]))[key];
}

export async function clearAllFavorites(): Promise<void> {
  await _writeFavorites({
    affectedKeys: 'all',
    mutateCached: () => ({}),
    syncToServer: () =>
      fetchWithAuth('/api/favorites', { method: 'DELETE' }).then(() => {}),
    onServerError: (err) =>
      handleDatabaseOperationFailure('favorites', err, '清空收藏失败，请重试'),
  });
}

// ---- 跳过片头片尾配置 ----

export async function getSkipConfig(
  source: string,
  id: string,
): Promise<SkipConfig | null> {
  if (typeof window === 'undefined') return null;
  if (!getAuthInfoFromBrowserCookie()?.username) return null;
  return fetchSkipConfig(source, id);
}

// 换源迁移涉及删除旧副本，目标是否存在必须以服务端回应为准。
export async function getFreshSkipConfig(
  source: string,
  id: string,
  signal: AbortSignal,
): Promise<SkipConfig | null> {
  return fetchSkipConfig(source, id, signal);
}

export async function saveSkipConfig(
  source: string,
  id: string,
  config: SkipConfig,
): Promise<void> {
  const key = generateStorageKey(source, id);
  try {
    await fetchWithAuth('/api/skipconfigs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, config }),
    });
  } catch (error) {
    console.error('保存跳过片头片尾配置失败:', error);
    throw error;
  }
}

export async function deleteSkipConfig(
  source: string,
  id: string,
): Promise<void> {
  const key = generateStorageKey(source, id);
  try {
    await fetchWithAuth(`/api/skipconfigs?key=${encodeURIComponent(key)}`, {
      method: 'DELETE',
    });
  } catch (error) {
    console.error('删除跳过片头片尾配置失败:', error);
    throw error;
  }
}

// ---- React Hook 辅助类型 ----

export type CacheUpdateEvent =
  | 'playRecordStatesUpdated'
  | 'favoritesUpdated'
  | 'searchHistoryUpdated';

export function subscribeToDataUpdates<T>(
  eventType: CacheUpdateEvent,
  callback: (data: T) => void,
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  const handleUpdate = (event: CustomEvent) => {
    callback(event.detail);
  };

  window.addEventListener(eventType, handleUpdate as EventListener);

  return () => {
    window.removeEventListener(eventType, handleUpdate as EventListener);
  };
}
