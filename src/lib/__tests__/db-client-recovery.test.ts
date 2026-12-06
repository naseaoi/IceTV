import {
  clearAllFavorites,
  clearSearchHistory,
  deleteFavorite,
  deletePlayRecords,
  deleteSearchHistory,
} from '@/lib/db.client';
import { cacheManager } from '@/lib/db.client.cache';
import { showToast } from '@/lib/toast';
import type { Favorite } from '@/lib/types';

jest.mock('@/lib/auth.client', () => ({
  AUTH_SESSION_LOST_EVENT: 'auth:lost',
  getAuthInfoFromBrowserCookie: () => ({ username: 'tester' }),
}));
jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
  dismissToast: jest.fn(),
}));
const originalFetch = global.fetch;
const favorite = { title: '作品', save_time: 1 } as Favorite;
beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});
it.each([deleteFavorite.bind(null, 's', '1'), clearAllFavorites])(
  '取消收藏和清空收藏网络失败恢复条目',
  async (run) => {
    cacheManager.cacheFavorites({ 's+1': favorite });
    global.fetch = jest.fn().mockRejectedValue(new TypeError('offline'));
    await expect(run()).rejects.toThrow();
    expect(cacheManager.getCachedFavorites()).toEqual({ 's+1': favorite });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  },
);
it.each([deleteSearchHistory.bind(null, 'a'), clearSearchHistory])(
  '搜索历史删除失败恢复关键词',
  async (run) => {
    cacheManager.cacheSearchHistory(['a', 'b']);
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 400 });
    await expect(run()).rejects.toThrow();
    expect(cacheManager.getCachedSearchHistory()).toEqual(['a', 'b']);
  },
);
it('批量删除后续批失败停止提交并报告成功与失败数量', async () => {
  const keys = Array.from({ length: 201 }, (_, index) => `s+${index}`);
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false, status: 503 });
  await expect(deletePlayRecords(keys)).rejects.toThrow();
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(showToast).toHaveBeenCalledWith(
    '已删除 200 条，1 条未删除，请重试',
    'error',
  );
});

it('用户缓存只读取当前前缀，过期清理同时回收旧前缀键', () => {
  const oldCache = JSON.stringify({
    favorites: {
      data: { 's+old': favorite },
      timestamp: Date.now(),
      version: '1.0.0',
    },
  });
  localStorage.setItem('moontv_cache_tester', oldCache);
  localStorage.setItem('moontv_cache_other', oldCache);
  localStorage.setItem('unrelated', 'keep');

  expect(cacheManager.getCachedFavorites()).toBeNull();
  expect(localStorage.getItem('icetv_cache_tester')).toBeNull();

  cacheManager.cacheFavorites({ 's+current': favorite });
  cacheManager.clearExpiredCaches();

  expect(cacheManager.getCachedFavorites()).toEqual({ 's+current': favorite });
  expect(localStorage.getItem('moontv_cache_tester')).toBeNull();
  expect(localStorage.getItem('moontv_cache_other')).toBeNull();
  expect(localStorage.getItem('unrelated')).toBe('keep');
});

it('旧版本残留播放记录与跳过配置读写时丢弃，保留收藏和搜索历史', () => {
  const entry = (data: unknown) => ({
    data,
    timestamp: Date.now(),
    version: '1.0.1',
  });
  localStorage.setItem(
    'icetv_cache_tester',
    JSON.stringify({
      playRecords: entry({ 's+old': { title: '旧记录' } }),
      skipConfigs: entry({ 's+old': { enable: true } }),
      favorites: entry({ 's+1': favorite }),
      searchHistory: entry(['旧搜索']),
    }),
  );
  expect(cacheManager.getCachedFavorites()).toEqual({ 's+1': favorite });
  expect(cacheManager.getCachedSearchHistory()).toEqual(['旧搜索']);
  cacheManager.cacheSearchHistory(['新搜索']);
  expect(
    Object.keys(JSON.parse(localStorage.getItem('icetv_cache_tester')!)),
  ).toEqual(['favorites', 'searchHistory']);
  localStorage.setItem(
    'icetv_cache_legacy',
    JSON.stringify({ playRecords: entry({}), skipConfigs: entry({}) }),
  );
  cacheManager.clearExpiredCaches();
  expect(localStorage.getItem('icetv_cache_legacy')).toBeNull();
});
