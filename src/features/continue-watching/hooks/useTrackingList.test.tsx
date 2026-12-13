import { act, renderHook, waitFor } from '@testing-library/react';

import type {
  TrackingCalendarItem,
  TrackingListSeed,
} from '@/features/continue-watching/lib/tracking-calendar';
import { fetchTrackingCalendar } from '@/features/continue-watching/lib/tracking-calendar-client';

import { useTrackingList } from './useTrackingList';

jest.mock('@/features/continue-watching/lib/tracking-calendar-client', () => ({
  fetchTrackingCalendar: jest.fn(),
}));
jest.mock('@/lib/db.client', () => ({
  subscribeToDataUpdates: (event: string, callback: () => void) => {
    window.addEventListener(event, callback);
    return () => window.removeEventListener(event, callback);
  },
}));

function item(key: string): TrackingCalendarItem {
  return {
    key,
    source: 'src',
    id: key,
    title: key,
    searchTitle: key,
    year: '2026',
    cover: '',
    origin: 'record',
    episodeIndex: 1,
    totalEpisodes: 12,
    hasUpdate: true,
    updateDetectedAt: 1,
    airWeekday: null,
    sourceName: '',
    ongoing: false,
    trackingPinned: false,
    activityAt: 0,
    resume: null,
  };
}

function seed(patch: Partial<TrackingListSeed> = {}): TrackingListSeed {
  return {
    items: [item('a')],
    complete: true,
    fetchedAt: Date.now(),
    ...patch,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(fetchTrackingCalendar).mockResolvedValue([item('fresh')]);
});

it('刚完成的完整种子直接复用，不重复请求', () => {
  const value = seed();
  const { result } = renderHook(() => useTrackingList(value));
  expect(result.current.items.map((entry) => entry.key)).toEqual(['a']);
  expect(fetchTrackingCalendar).not.toHaveBeenCalled();
});

it.each([
  ['日历未完成', { complete: false }],
  ['后退恢复的旧种子', { fetchedAt: Date.now() - 60_000 }],
  ['服务端未查询', { fetchedAt: 0 }],
])('%s时挂载后重新验证', async (_, patch) => {
  const value = seed(patch);
  const { result } = renderHook(() => useTrackingList(value));
  await waitFor(() =>
    expect(result.current.items.map((entry) => entry.key)).toEqual(['fresh']),
  );
  expect(fetchTrackingCalendar).toHaveBeenCalledTimes(1);
});

it('写入完成事件与状态更新事件触发刷新', async () => {
  const value = seed();
  const { result } = renderHook(() => useTrackingList(value));
  act(() => {
    window.dispatchEvent(new Event('userLibraryUpdated'));
  });
  await waitFor(() =>
    expect(result.current.items.map((entry) => entry.key)).toEqual(['fresh']),
  );
  await act(async () => {
    window.dispatchEvent(new CustomEvent('playRecordStatesUpdated'));
  });
  expect(fetchTrackingCalendar).toHaveBeenCalledTimes(2);
});

it('连续刷新时取消旧请求，卸载后不再监听', () => {
  const signals: AbortSignal[] = [];
  jest.mocked(fetchTrackingCalendar).mockImplementation((signal) => {
    if (signal) signals.push(signal);
    return new Promise(() => {});
  });
  const value = seed();
  const { unmount } = renderHook(() => useTrackingList(value));
  act(() => {
    window.dispatchEvent(new Event('userLibraryUpdated'));
    window.dispatchEvent(new Event('userLibraryUpdated'));
  });
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  unmount();
  expect(signals[1].aborted).toBe(true);
  window.dispatchEvent(new Event('userLibraryUpdated'));
  expect(fetchTrackingCalendar).toHaveBeenCalledTimes(2);
});

function deferLoads() {
  const pending: {
    signal?: AbortSignal;
    resolve: (items: TrackingCalendarItem[]) => void;
  }[] = [];
  jest.mocked(fetchTrackingCalendar).mockImplementation(
    (signal) =>
      new Promise((resolve) => {
        pending.push({ signal, resolve });
      }),
  );
  return pending;
}

it('删除后的刷新结果优先于删除前晚到的 GET', async () => {
  const pending = deferLoads();
  const { result } = renderHook(() => useTrackingList(seed({ fetchedAt: 0 })));
  act(() => window.dispatchEvent(new Event('userLibraryUpdated')));
  expect(pending[0].signal?.aborted).toBe(true);
  await act(async () => pending[1].resolve([]));
  expect(result.current.items).toEqual([]);
  await act(async () => pending[0].resolve([item('a')]));
  expect(result.current.items).toEqual([]);
});

it('种子变化后丢弃旧请求的迟到结果', async () => {
  const pending = deferLoads();
  const { result, rerender } = renderHook(
    ({ value }) => useTrackingList(value),
    {
      initialProps: { value: seed({ fetchedAt: 0 }) },
    },
  );
  rerender({ value: seed({ items: [item('b')] }) });
  expect(pending[0].signal?.aborted).toBe(true);
  await act(async () => pending[0].resolve([item('a')]));
  expect(result.current.items.map((entry) => entry.key)).toEqual(['b']);
});

it('卸载后忽略未遵循取消信号的请求结果', async () => {
  const pending = deferLoads();
  const value = seed({ fetchedAt: 0 });
  const { result, unmount } = renderHook(() => useTrackingList(value));
  unmount();
  expect(pending[0].signal?.aborted).toBe(true);
  await act(async () => pending[0].resolve([item('late')]));
  expect(result.current.items.map((entry) => entry.key)).toEqual(['a']);
});

it('服务端给出新种子时以新种子为准', () => {
  const { result, rerender } = renderHook(
    ({ value }) => useTrackingList(value),
    { initialProps: { value: seed({ fetchedAt: Date.now() - 1 }) } },
  );
  rerender({
    value: seed({ items: [item('b'), item('c')] }),
  });
  expect(result.current.items.map((entry) => entry.key)).toEqual(['b', 'c']);
});

it('未加载过时报告失败并可重试，已加载后刷新失败保留列表', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.mocked(fetchTrackingCalendar).mockRejectedValueOnce(new Error('down'));
  const value = seed({ fetchedAt: 0, items: [] });
  const { result } = renderHook(() => useTrackingList(value));
  expect(result.current.loaded).toBe(false);
  await waitFor(() => expect(result.current.error).not.toBeNull());

  act(() => result.current.retry());
  expect(result.current.error).toBeNull();
  await waitFor(() => expect(result.current.loaded).toBe(true));
  expect(result.current.items.map((entry) => entry.key)).toEqual(['fresh']);

  jest.mocked(fetchTrackingCalendar).mockRejectedValueOnce(new Error('down'));
  await act(async () => {
    window.dispatchEvent(new Event('userLibraryUpdated'));
  });
  expect(result.current.error).toBeNull();
  expect(result.current.items.map((entry) => entry.key)).toEqual(['fresh']);
  jest.mocked(console.warn).mockRestore();
});
