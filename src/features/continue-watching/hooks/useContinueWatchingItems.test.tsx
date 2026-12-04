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
import type { PlayRecord } from '@/lib/types';

jest.mock('@/lib/db.client', () => ({
  clearAllPlayRecords: jest.fn(),
  deletePlayRecords: jest.fn(),
  getPlayRecordPage: jest.fn(),
  subscribeToDataUpdates: jest.fn(() => jest.fn()),
}));
jest.mock('@/lib/local-preferences', () => ({
  writeContinueWatchingPageCount: jest.fn(),
}));

describe('useContinueWatchingItems loading geometry', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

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
    expect(getPlayRecordPage).toHaveBeenCalledWith(CONTINUE_WATCHING_PAGE_SIZE);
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
        { filter },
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
    undefined,
  );
  expect(result.current.error).toBeNull();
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
