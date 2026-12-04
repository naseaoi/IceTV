import { act, renderHook } from '@testing-library/react';

import { usePlayFavorite } from '@/features/play/hooks/usePlayFavorite';
import { useFavoriteSync } from '@/hooks/useFavoriteSync';
import { saveFavorite } from '@/lib/db.client';
import type { SearchResult } from '@/lib/types';

jest.mock('@/hooks/useFavoriteSync', () => ({
  useFavoriteSync: jest.fn(() => ({
    ready: true,
    loading: false,
    retry: jest.fn(),
  })),
}));
jest.mock('@/lib/db.client', () => ({
  deleteFavorite: jest.fn(),
  saveFavorite: jest.fn(),
}));

it('收藏在途仅写一次，换源后旧结果不改新收藏态', async () => {
  let finish!: (key: string) => void;
  jest.mocked(saveFavorite).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const currentIdRef = { current: '1' };
  const setFavorited = jest.fn();
  const { result } = renderHook(() =>
    usePlayFavorite({
      currentSource: 'src',
      currentId: '1',
      searchTitle: '',
      videoTitleRef: { current: '作品' },
      detailRef: { current: { episodes: [] } as unknown as SearchResult },
      currentSourceRef: { current: 'src' },
      currentIdRef,
      favorited: false,
      setFavorited,
    }),
  );
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.handleToggleFavorite();
  });
  await act(async () => result.current.handleToggleFavorite());
  expect(saveFavorite).toHaveBeenCalledTimes(1);
  currentIdRef.current = '2';
  await act(async () => {
    finish('src+1');
    await pending;
  });
  expect(setFavorited).not.toHaveBeenCalled();
});

it('收藏状态未知时再次交互只重试读取而不写入', async () => {
  jest.clearAllMocks();
  const retry = jest.fn();
  jest
    .mocked(useFavoriteSync)
    .mockReturnValueOnce({ ready: false, loading: false, retry });
  const { result } = renderHook(() =>
    usePlayFavorite({
      currentSource: 'src',
      currentId: '1',
      searchTitle: '',
      videoTitleRef: { current: '作品' },
      detailRef: { current: { episodes: [] } as unknown as SearchResult },
      currentSourceRef: { current: 'src' },
      currentIdRef: { current: '1' },
      favorited: false,
      setFavorited: jest.fn(),
    }),
  );
  await act(async () => result.current.handleToggleFavorite());
  expect(saveFavorite).not.toHaveBeenCalled();
  expect(retry).toHaveBeenCalledTimes(1);
  expect(result.current.favoriteStatus).toBe('error');
});
