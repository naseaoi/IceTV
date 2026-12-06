import { act, renderHook } from '@testing-library/react';

import { useFavoriteSync } from '@/hooks/useFavoriteSync';
import { isFavorited } from '@/lib/db.client';

jest.mock('@/lib/db.client', () => ({
  generateStorageKey: (source: string, id: string) => `${source}+${id}`,
  isFavorited: jest.fn(),
  subscribeToDataUpdates: (name: string, callback: (data: unknown) => void) => {
    const listener = (event: Event) => callback((event as CustomEvent).detail);
    window.addEventListener(name, listener);
    return () => window.removeEventListener(name, listener);
  },
}));

beforeEach(() => jest.clearAllMocks());

it('换源后忽略旧源收藏读取结果', async () => {
  let resolve!: (value: boolean) => void;
  jest
    .mocked(isFavorited)
    .mockImplementationOnce(
      () =>
        new Promise((settle) => {
          resolve = settle;
        }),
    )
    .mockResolvedValueOnce(false);
  const setFavorited = jest.fn();
  const { rerender } = renderHook(
    ({ source }) => useFavoriteSync(source, '1', setFavorited),
    { initialProps: { source: 'a' } },
  );
  rerender({ source: 'b' });
  await act(async () => {});
  expect(isFavorited).toHaveBeenLastCalledWith('b', '1');
  setFavorited.mockClear();
  await act(async () => {
    resolve(true);
  });
  expect(setFavorited).not.toHaveBeenCalled();
});

it('收藏变更事件优先于初始读取的迟到结果', async () => {
  let resolve!: (value: boolean) => void;
  jest.mocked(isFavorited).mockImplementationOnce(
    () =>
      new Promise((settle) => {
        resolve = settle;
      }),
  );
  const setFavorited = jest.fn();
  renderHook(() => useFavoriteSync('a', '1', setFavorited));
  act(() => {
    window.dispatchEvent(new CustomEvent('favoritesUpdated', { detail: {} }));
  });
  await act(async () => {
    resolve(true);
  });
  expect(setFavorited).toHaveBeenCalledTimes(1);
  expect(setFavorited).toHaveBeenCalledWith(false);
});

it('冷读失败保留原收藏状态并维持未知，事件恢复后可操作', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation();
  jest.mocked(isFavorited).mockRejectedValueOnce(new Error('offline'));
  const setFavorited = jest.fn();
  const { result } = renderHook(() => useFavoriteSync('a', '1', setFavorited));
  await act(async () => {});
  expect(result.current.ready).toBe(false);
  expect(setFavorited).not.toHaveBeenCalled();
  act(() =>
    window.dispatchEvent(new CustomEvent('favoritesUpdated', { detail: {} })),
  );
  expect(result.current.ready).toBe(true);
  expect(setFavorited).toHaveBeenCalledWith(false);
  log.mockRestore();
});

it('读取失败后重试重新读取，成功前保留未知', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation();
  jest
    .mocked(isFavorited)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(true);
  const setFavorited = jest.fn();
  const { result } = renderHook(() => useFavoriteSync('a', '1', setFavorited));
  await act(async () => {});
  expect(result.current).toMatchObject({ ready: false, loading: false });
  await act(async () => result.current.retry());
  expect(result.current).toMatchObject({ ready: true, loading: false });
  expect(isFavorited).toHaveBeenCalledTimes(2);
  expect(setFavorited).toHaveBeenCalledWith(true);
  log.mockRestore();
});
