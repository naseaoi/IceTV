import { act, renderHook, waitFor } from '@testing-library/react';

import { useContinueWatchingItems } from '@/features/continue-watching/hooks/useContinueWatchingItems';
import { CONTINUE_WATCHING_PAGE_SIZE } from '@/features/continue-watching/lib/layout';
import {
  clearAllPlayRecords,
  deletePlayRecords,
  getPlayRecordPage,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { writeContinueWatchingPageCount } from '@/lib/local-preferences';
import type { PlayRecord, PlayRecordPage } from '@/lib/types';

let mockProfileId = 'viewer';
jest.mock('@/components/AuthProvider', () => ({
  useAuthSession: () => ({
    session: { status: 'authenticated', profileId: mockProfileId },
  }),
}));

jest.mock('@/lib/db.client', () => ({
  clearAllPlayRecords: jest.fn(),
  deletePlayRecords: jest.fn(),
  getPlayRecordPage: jest.fn(),
  subscribeToDataUpdates: jest.fn(() => jest.fn()),
}));
jest.mock('@/lib/local-preferences', () => ({
  writeContinueWatchingPageCount: jest.fn(),
}));

beforeEach(() => {
  jest.resetAllMocks();
  mockProfileId = 'viewer';
  jest.mocked(subscribeToDataUpdates).mockReturnValue(jest.fn());
});

describe('useContinueWatchingItems loading geometry', () => {
  it('starts loading with an unknown count and persists the actual first page count', async () => {
    let resolve!: (value: unknown) => void;
    (getPlayRecordPage as jest.Mock).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const { result } = renderHook(() => useContinueWatchingItems());
    expect(result.current.loading).toBe(true);
    expect(writeContinueWatchingPageCount).not.toHaveBeenCalled();
    const record = { title: 'movie', save_time: 1 } as PlayRecord;
    await act(async () =>
      resolve({ items: { 'source+id': record }, total: 1, nextCursor: null }),
    );
    expect(result.current.loading).toBe(false);
    expect(getPlayRecordPage).toHaveBeenCalledWith(
      CONTINUE_WATCHING_PAGE_SIZE,
      null,
      { filter: undefined, signal: expect.any(AbortSignal) },
    );
    expect(writeContinueWatchingPageCount).toHaveBeenLastCalledWith(1);
  });

  it('preserves the last successful count when the request fails', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation();
    (getPlayRecordPage as jest.Mock).mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() =>
      useContinueWatchingItems({ initialSkeletonCount: 24 }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(writeContinueWatchingPageCount).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it.each(['updated', 'shelved'] as const)(
    'requests only %s records and keeps the page count cookie untouched',
    async (filter) => {
      const record = { title: 'show', save_time: 1 } as PlayRecord;
      (getPlayRecordPage as jest.Mock).mockResolvedValue({
        items: { 'source+id': record },
        total: 1,
        nextCursor: null,
      });
      const { result } = renderHook(() => useContinueWatchingItems({ filter }));
      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(getPlayRecordPage).toHaveBeenCalledWith(
        CONTINUE_WATCHING_PAGE_SIZE,
        null,
        { filter, signal: expect.any(AbortSignal) },
      );
      expect(result.current.counts[filter]).toBe(1);
      expect(writeContinueWatchingPageCount).not.toHaveBeenCalled();
    },
  );

  it('clears everything in one request only when every record is selected', async () => {
    const records = {
      'a+1': { title: 'a', save_time: 2 } as PlayRecord,
      'b+2': { title: 'b', save_time: 1 } as PlayRecord,
    };
    (getPlayRecordPage as jest.Mock).mockResolvedValue({
      items: records,
      total: 2,
      nextCursor: null,
    });
    const { result } = renderHook(() => useContinueWatchingItems());
    await waitFor(() => expect(result.current.items).toHaveLength(2));

    await act(() => result.current.removeItems(['a+1']));
    expect(deletePlayRecords).toHaveBeenCalledWith(['a+1']);
    expect(clearAllPlayRecords).not.toHaveBeenCalled();
    expect(result.current.items.map((item) => item.key)).toEqual(['b+2']);
    expect(result.current.counts.all).toBe(1);

    await act(() => result.current.removeItems(['b+2']));
    expect(clearAllPlayRecords).toHaveBeenCalledTimes(1);
    expect(result.current.items).toHaveLength(0);
  });
});

it('读取失败可重试，续页失败保留记录与游标', async () => {
  jest.mocked(getPlayRecordPage).mockRejectedValueOnce(new Error('failed'));
  const { result } = renderHook(() => useContinueWatchingItems());
  await waitFor(() => expect(result.current.error).toBeTruthy());
  const record = { title: '作品', save_time: 1 } as PlayRecord;
  jest.mocked(getPlayRecordPage).mockResolvedValueOnce({
    items: { 'src+1': record },
    total: 2,
    nextCursor: 'next',
  });
  await act(async () => result.current.retry());
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  jest.mocked(getPlayRecordPage).mockRejectedValueOnce(new Error('failed'));
  await act(async () => result.current.loadMore());
  expect(result.current.items).toHaveLength(1);
  expect(result.current.hasMore).toBe(true);
  jest
    .mocked(getPlayRecordPage)
    .mockResolvedValueOnce({ items: {}, total: 2, nextCursor: null });
  await act(async () => result.current.retry());
  expect(getPlayRecordPage).toHaveBeenLastCalledWith(
    CONTINUE_WATCHING_PAGE_SIZE,
    'next',
    { filter: undefined, signal: expect.any(AbortSignal) },
  );
  expect(result.current.error).toBeNull();
  jest.mocked(getPlayRecordPage).mockResolvedValueOnce({
    items: { 'src+1': record },
    total: 1,
    nextCursor: null,
  });
  await act(async () => result.current.retry());
  expect(getPlayRecordPage).toHaveBeenLastCalledWith(
    CONTINUE_WATCHING_PAGE_SIZE,
    null,
    { filter: undefined, signal: expect.any(AbortSignal) },
  );
});

it('消息已读保留有更新列表，卡片已读立即移除并同步计数，重复事件不重复扣减', async () => {
  const record = {
    title: '作品',
    save_time: 1,
    index: 1,
    total_episodes: 12,
    update_baseline_episodes: 10,
  } as PlayRecord;
  jest.mocked(getPlayRecordPage).mockResolvedValue({
    items: { 'src+1': record },
    total: 1,
    nextCursor: null,
  });
  const { result } = renderHook(() =>
    useContinueWatchingItems({
      filter: 'updated',
      initialCounts: { all: 5, updated: 1, shelved: 0 },
    }),
  );
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  const callback = jest
    .mocked(subscribeToDataUpdates)
    .mock.calls.findLast(([event]) => event === 'playRecordStatesUpdated')![1];
  const read = { ...record, update_message_read_episodes: 12 };
  act(() => callback({ 'src+1': read }));
  expect(result.current.items).toHaveLength(1);
  expect(result.current.counts).toEqual({ all: 5, updated: 1, shelved: 0 });
  act(() => callback({ 'src+1': { ...read, update_baseline_episodes: 12 } }));
  expect(result.current.items).toHaveLength(0);
  expect(result.current.counts).toEqual({ all: 5, updated: 0, shelved: 0 });
  act(() => callback({ 'src+1': { ...read, update_baseline_episodes: 12 } }));
  expect(result.current.counts.updated).toBe(0);
});

it.each([null, 'old-cursor'])(
  '切换筛选失败后不清空整库，也不沿用旧游标 %s',
  async (cursor) => {
    jest.clearAllMocks();
    const record = { title: '作品', save_time: 1 } as PlayRecord;
    jest
      .mocked(getPlayRecordPage)
      .mockResolvedValueOnce({
        items: { 'src+1': record },
        total: 1,
        nextCursor: cursor,
      })
      .mockRejectedValueOnce(new Error('offline'));
    const { result, rerender } = renderHook(
      ({ filter }: { filter: 'all' | 'updated' }) =>
        useContinueWatchingItems({ filter }),
      { initialProps: { filter: 'updated' } },
    );
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    rerender({ filter: 'all' });
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.hasMore).toBe(false);
    const calls = jest.mocked(getPlayRecordPage).mock.calls.length;
    await act(async () => result.current.loadMore());
    expect(getPlayRecordPage).toHaveBeenCalledTimes(calls);
    await act(async () => result.current.removeItems(['src+1']));
    expect(clearAllPlayRecords).not.toHaveBeenCalled();
    expect(deletePlayRecords).toHaveBeenCalledWith(['src+1']);
    expect(writeContinueWatchingPageCount).not.toHaveBeenCalled();
  },
);

it('批量删除部分成功后读取最新首页，并继续抛错给确认框', async () => {
  jest.clearAllMocks();
  const items = Object.fromEntries(
    Array.from({ length: 201 }, (_, i) => [
      `src+${i}`,
      { title: String(i), save_time: i } as PlayRecord,
    ]),
  );
  jest
    .mocked(getPlayRecordPage)
    .mockResolvedValueOnce({ items, total: 202, nextCursor: 'next' })
    .mockResolvedValueOnce({
      items: { 'src+200': items['src+200'] },
      total: 2,
      nextCursor: 'next',
    });
  const failure = new Error('后续批次失败');
  jest.mocked(deletePlayRecords).mockRejectedValueOnce(failure);
  const { result } = renderHook(() => useContinueWatchingItems());
  await waitFor(() => expect(result.current.items).toHaveLength(201));
  await act(async () => {
    await expect(result.current.removeItems(Object.keys(items))).rejects.toBe(
      failure,
    );
  });
  await waitFor(() =>
    expect(result.current.items.map((item) => item.key)).toEqual(['src+200']),
  );
  expect(getPlayRecordPage).toHaveBeenCalledTimes(2);
  expect(clearAllPlayRecords).not.toHaveBeenCalled();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const record = {
  title: '作品',
  save_time: Date.now(),
  index: 1,
  total_episodes: 12,
  update_baseline_episodes: 10,
  total_time: 100,
  play_time: 10,
} as PlayRecord;

function page(
  keys: string[],
  total = keys.length,
  nextCursor: string | null = null,
): PlayRecordPage {
  return {
    items: Object.fromEntries(keys.map((key) => [key, record])),
    total,
    nextCursor,
  };
}

it.each(['pending', 'failed'] as const)(
  '切回 all 快照且刷新 %s 时全选只按键删除，不写计数 cookie',
  async (phase) => {
    const pending = deferred<PlayRecordPage>();
    jest
      .mocked(getPlayRecordPage)
      .mockResolvedValueOnce(page(['all+1']))
      .mockResolvedValueOnce(page(['updated+1']))
      .mockReturnValue(pending.promise);
    const { result, rerender } = renderHook(
      ({ filter }: { filter: 'all' | 'updated' }) =>
        useContinueWatchingItems({ filter }),
      { initialProps: { filter: 'all' } },
    );
    await waitFor(() => expect(result.current.items[0]?.key).toBe('all+1'));
    rerender({ filter: 'updated' });
    await waitFor(() => expect(result.current.items[0]?.key).toBe('updated+1'));
    jest.mocked(writeContinueWatchingPageCount).mockClear();
    rerender({ filter: 'all' });
    expect(result.current.items.map((item) => item.key)).toEqual(['all+1']);
    expect(result.current.refreshing).toBe(true);
    if (phase === 'failed') {
      await act(async () => pending.reject(new Error('offline')));
      expect(result.current.error).toBe('加载失败');
    }
    expect(writeContinueWatchingPageCount).not.toHaveBeenCalled();
    await act(async () => result.current.removeItems(['all+1']));
    expect(clearAllPlayRecords).not.toHaveBeenCalled();
    expect(deletePlayRecords).toHaveBeenCalledWith(['all+1']);
    expect(writeContinueWatchingPageCount).not.toHaveBeenCalled();
  },
);

it.each([
  ['a+1', 'a+1'],
  ['a+1', 'unknown+1'],
])('选择键未精确覆盖全部条目时只按键删除：%j', async (...keys) => {
  jest.mocked(getPlayRecordPage).mockResolvedValue(page(['a+1', 'b+1']));
  const { result } = renderHook(() => useContinueWatchingItems());
  await waitFor(() => expect(result.current.items).toHaveLength(2));
  await act(async () => result.current.removeItems(keys));
  expect(clearAllPlayRecords).not.toHaveBeenCalled();
  expect(deletePlayRecords).toHaveBeenCalledWith(keys);
  expect(result.current.items.map((item) => item.key)).toEqual(['b+1']);
});

it('有下一页时全选已加载条目也只按键删除', async () => {
  jest.mocked(getPlayRecordPage).mockResolvedValue(page(['a+1'], 2, 'next'));
  const { result } = renderHook(() => useContinueWatchingItems());
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  await act(async () => result.current.removeItems(['a+1']));
  expect(clearAllPlayRecords).not.toHaveBeenCalled();
  expect(deletePlayRecords).toHaveBeenCalledWith(['a+1']);
  expect(result.current.counts.all).toBe(1);
  expect(result.current.hasMore).toBe(true);
});

it('删除按有更新和搁置状态扣减计数，卡片删除只同步本地且连续调用使用最新列表', async () => {
  const shelved = { ...record, save_time: Date.now() - 40 * 86400000 };
  jest.mocked(getPlayRecordPage).mockResolvedValue({
    items: {
      'a+1': shelved,
      'b+1': record,
      'c+1': { ...record, update_baseline_episodes: 12 },
    },
    total: 3,
    nextCursor: null,
  });
  const { result } = renderHook(() =>
    useContinueWatchingItems({
      initialCounts: { all: 3, updated: 2, shelved: 1 },
    }),
  );
  await waitFor(() => expect(result.current.items).toHaveLength(3));
  await act(async () => result.current.removeItems(['a+1']));
  expect(result.current.counts).toEqual({ all: 2, updated: 1, shelved: 0 });
  act(() => {
    result.current.removeItem('b+1');
    result.current.removeItem('b+1');
  });
  expect(result.current.counts).toEqual({ all: 1, updated: 0, shelved: 0 });
  expect(deletePlayRecords).toHaveBeenCalledTimes(1);
  expect(clearAllPlayRecords).not.toHaveBeenCalled();
  expect(getPlayRecordPage).toHaveBeenCalledTimes(1);
});

it('删除保持未知计数，清空全部后计数和骨架归零', async () => {
  jest.mocked(getPlayRecordPage).mockResolvedValue(page(['a+1', 'b+1']));
  const { result } = renderHook(() =>
    useContinueWatchingItems({ initialSkeletonCount: 999 }),
  );
  expect(result.current.skeletonCount).toBe(CONTINUE_WATCHING_PAGE_SIZE);
  await waitFor(() => expect(result.current.items).toHaveLength(2));
  expect(result.current.skeletonCount).toBe(2);
  act(() => result.current.removeItem('a+1'));
  expect(result.current.counts).toEqual({
    all: 1,
    updated: null,
    shelved: null,
  });
  await act(async () => result.current.removeItems(['b+1']));
  expect(result.current.items).toEqual([]);
  expect(result.current.counts).toEqual({ all: 0, updated: 0, shelved: 0 });
  expect(result.current.skeletonCount).toBe(0);
  expect(writeContinueWatchingPageCount).toHaveBeenLastCalledWith(0);
});

it('搁置筛选合并状态后移除恢复观看的条目并增量修正计数', async () => {
  const shelved = { ...record, save_time: Date.now() - 40 * 86400000 };
  jest.mocked(getPlayRecordPage).mockResolvedValue({
    items: { 'a+1': shelved },
    total: 1,
    nextCursor: null,
  });
  const { result } = renderHook(() =>
    useContinueWatchingItems({
      filter: 'shelved',
      initialCounts: { all: 5, updated: 1, shelved: 1 },
    }),
  );
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  const callback = jest.mocked(subscribeToDataUpdates).mock.calls[0][1];
  act(() => callback({ 'a+1': { ...record, update_baseline_episodes: 12 } }));
  expect(result.current.items).toEqual([]);
  expect(result.current.counts).toEqual({ all: 5, updated: 0, shelved: 0 });
});

it('状态事件在续页请求中到达时取消旧响应并重新读取首页', async () => {
  const pending = deferred<PlayRecordPage>();
  const refreshed = deferred<PlayRecordPage>();
  jest
    .mocked(getPlayRecordPage)
    .mockResolvedValueOnce(page(['a+1'], 2, 'next'))
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(refreshed.promise);
  const { result } = renderHook(() =>
    useContinueWatchingItems({
      initialCounts: { all: 2, updated: 1, shelved: 0 },
    }),
  );
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  act(() => result.current.loadMore());
  const signal = jest.mocked(getPlayRecordPage).mock.calls[1][2]!.signal!;
  const callback = jest.mocked(subscribeToDataUpdates).mock.calls[0][1];
  act(() => callback({ 'a+1': { ...record, update_baseline_episodes: 12 } }));
  expect(signal.aborted).toBe(true);
  expect(result.current.items[0].update_baseline_episodes).toBe(12);
  expect(result.current.counts.updated).toBe(0);
  expect(getPlayRecordPage).toHaveBeenLastCalledWith(
    CONTINUE_WATCHING_PAGE_SIZE,
    null,
    { filter: undefined, signal: expect.any(AbortSignal) },
  );
  await act(async () => pending.resolve(page(['stale+1'])));
  expect(result.current.items[0].key).toBe('a+1');
  await act(async () => refreshed.resolve(page(['fresh+1'])));
  expect(result.current.items[0].key).toBe('fresh+1');
});

it('续页成功更新当前筛选总数并去重，重复加载合并为一个请求', async () => {
  const pending = deferred<PlayRecordPage>();
  jest
    .mocked(getPlayRecordPage)
    .mockResolvedValueOnce(page(['a+1'], 2, 'next'))
    .mockReturnValueOnce(pending.promise);
  const { result } = renderHook(() =>
    useContinueWatchingItems({ filter: 'updated' }),
  );
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  act(() => {
    result.current.loadMore();
    result.current.loadMore();
  });
  expect(getPlayRecordPage).toHaveBeenCalledTimes(2);
  expect(result.current.loadingMore).toBe(true);
  await act(async () => pending.resolve(page(['a+1', 'b+1'], 3)));
  expect(result.current.items.map((item) => item.key)).toEqual(['a+1', 'b+1']);
  expect(result.current.counts).toEqual({
    all: null,
    updated: 3,
    shelved: null,
  });
  expect(result.current.loadingMore).toBe(false);
});

it('账号变化立即隔离旧列表和计数，取消旧请求并忽略迟到结果', async () => {
  const oldMore = deferred<PlayRecordPage>();
  const nextUser = deferred<PlayRecordPage>();
  jest
    .mocked(getPlayRecordPage)
    .mockResolvedValueOnce(page(['private+1'], 2, 'next'))
    .mockReturnValueOnce(oldMore.promise)
    .mockReturnValueOnce(nextUser.promise);
  const { result, rerender } = renderHook(() =>
    useContinueWatchingItems({
      initialCounts: { all: 2, updated: 1, shelved: 0 },
    }),
  );
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  act(() => result.current.loadMore());
  const oldSignal = jest.mocked(getPlayRecordPage).mock.calls[1][2]!.signal!;
  mockProfileId = 'other-viewer';
  rerender();
  expect(result.current.items).toEqual([]);
  expect(result.current.counts).toEqual({
    all: null,
    updated: null,
    shelved: null,
  });
  expect(result.current.skeletonCount).toBe(0);
  expect(result.current.loading).toBe(true);
  expect(oldSignal.aborted).toBe(true);
  await act(async () => oldMore.resolve(page(['private+2'])));
  expect(result.current.items).toEqual([]);
  await act(async () => nextUser.resolve(page(['new+1'])));
  expect(result.current.items[0].key).toBe('new+1');
});

it('账号切换后旧账号清空完成不影响新账号列表和计数', async () => {
  const deleting = deferred<void>();
  jest.mocked(clearAllPlayRecords).mockReturnValueOnce(deleting.promise);
  jest
    .mocked(getPlayRecordPage)
    .mockResolvedValueOnce(page(['old+1']))
    .mockResolvedValueOnce(page(['new+1']));
  const { result, rerender } = renderHook(() => useContinueWatchingItems());
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  let removal!: Promise<void>;
  act(() => {
    removal = result.current.removeItems(['old+1']);
  });
  mockProfileId = 'other-viewer';
  rerender();
  await waitFor(() => expect(result.current.items[0]?.key).toBe('new+1'));
  await act(async () => {
    deleting.resolve();
    await removal;
  });
  expect(result.current.items[0].key).toBe('new+1');
  expect(result.current.counts.all).toBe(1);
});

it('中止不报告错误，卸载取消请求并退订状态事件', async () => {
  jest
    .mocked(getPlayRecordPage)
    .mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
  const unsubscribe = jest.fn();
  jest.mocked(subscribeToDataUpdates).mockReturnValue(unsubscribe);
  const { result, unmount } = renderHook(() => useContinueWatchingItems());
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toBeNull();
  const pending = deferred<PlayRecordPage>();
  jest.mocked(getPlayRecordPage).mockReturnValueOnce(pending.promise);
  act(() => result.current.retry());
  const signal = jest.mocked(getPlayRecordPage).mock.calls[1][2]!.signal!;
  unmount();
  expect(signal.aborted).toBe(true);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve(page(['late+1'])));
  expect(writeContinueWatchingPageCount).not.toHaveBeenCalled();
});
