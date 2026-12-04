import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';

import { FavoritePreviewSection } from '@/features/favorites/components/FavoritePreviewSection';
import { useFavoriteItems } from '@/features/favorites/hooks/useFavoriteItems';
import type { FavoriteLibraryPage } from '@/features/favorites/lib/library-query';

const mockFetch = jest.fn();
const mockWriteCount = jest.fn();
const mockSnapshot = jest.fn();
const mockListeners = new Map<string, () => void>();
jest.mock('@/components/ScrollableRow', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock('@/components/VideoCard', () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => <div>{title}</div>,
}));
jest.mock('@/lib/db.client.internal', () => ({
  fetchWithAuth: (...args: unknown[]) => mockFetch(...args),
}));
jest.mock('@/lib/db.client', () => ({
  getCachedFavoritesSnapshot: () => mockSnapshot(),
  subscribeToDataUpdates: (event: string, callback: () => void) => {
    mockListeners.set(event, callback);
    return () => mockListeners.delete(event);
  },
}));
jest.mock('@/lib/local-preferences', () => ({
  readFavoriteItemsCount: () => 3,
  writeFavoriteItemsCount: (...args: unknown[]) => mockWriteCount(...args),
}));

const page = (libraryTotal: number): FavoriteLibraryPage => ({
  items: [
    {
      key: 'source+1',
      favorite: {
        title: '甲',
        year: '2026',
        source_name: 'source',
        cover: '',
        total_episodes: 2,
        save_time: 1,
      },
      myRating: null,
      watchStatus: 'planned',
      watchStatusManual: false,
      watchedAt: null,
    },
  ],
  counts: {
    all: libraryTotal,
    planned: libraryTotal,
    watching: 0,
    completed: 0,
  },
  total: libraryTotal,
  libraryTotal,
  nextCursor: null,
});
const response = (value: FavoriteLibraryPage) => ({
  ok: true,
  json: async () => value,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockListeners.clear();
  mockSnapshot.mockReturnValue({ 'source+1': page(1).items[0].favorite });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function Preview() {
  const { favoriteItems, retry, ...state } = useFavoriteItems();
  return (
    <FavoritePreviewSection items={favoriteItems} onRetry={retry} {...state} />
  );
}

it('缓存缺少播放记录时仍等待网络，进度与追更目标来自收藏库结果', async () => {
  const pending = deferred<ReturnType<typeof response>>();
  mockFetch.mockReturnValueOnce(pending.promise);
  const { result } = renderHook(() => useFavoriteItems());
  expect(result.current.loading).toBe(true);
  expect(result.current.favoriteItems).toEqual([]);
  expect(result.current.skeletonCount).toBe(3);
  expect(mockSnapshot).not.toHaveBeenCalled();

  const value = page(1);
  value.items[0].playRecord = {
    title: '甲',
    year: '2026',
    source_name: 'source',
    cover: '',
    index: 2,
    total_episodes: 2,
    play_time: 50,
    total_time: 100,
    save_time: 1,
  };
  await act(async () => pending.resolve(response(value)));
  expect(result.current.favoriteItems[0]).toMatchObject({
    trackingTarget: 'record',
    currentEpisode: 2,
    progress: 50,
  });
});

it('首屏失败显示错误与重试，重试成功后展示收藏而非空状态', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockFetch.mockRejectedValueOnce(new Error('network failed'));
  render(<Preview />);
  expect(
    await screen.findByRole('alert', { name: '收藏加载失败' }),
  ).toHaveTextContent('加载失败');
  expect(screen.queryByText('还没有收藏')).not.toBeInTheDocument();
  expect(screen.queryByText('甲')).not.toBeInTheDocument();
  expect(mockWriteCount).not.toHaveBeenCalled();

  const pending = deferred<ReturnType<typeof response>>();
  mockFetch.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByText('还没有收藏')).not.toBeInTheDocument();
  await act(async () => pending.resolve(response(page(1))));
  expect(screen.getByText('甲')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  log.mockRestore();
});

it('收藏更新刷新失败保留已有条目和计数，并允许重试', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockFetch.mockResolvedValueOnce(response(page(30)));
  render(<Preview />);
  await screen.findByText('甲');
  mockFetch.mockRejectedValueOnce(new Error('network failed'));
  act(() => mockListeners.get('favoritesUpdated')?.());
  await screen.findByRole('alert');
  expect(screen.getByText('甲')).toBeInTheDocument();
  expect(screen.getByText('30')).toBeInTheDocument();
  expect(mockWriteCount).toHaveBeenCalledTimes(1);
  mockFetch.mockResolvedValueOnce(response(page(31)));
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByText('31');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  log.mockRestore();
});

it('卸载或刷新后丢弃旧请求的迟到结果', async () => {
  const first = deferred<ReturnType<typeof response>>();
  const second = deferred<ReturnType<typeof response>>();
  mockFetch
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const { result, unmount } = renderHook(() => useFavoriteItems());
  act(() => mockListeners.get('favoritesUpdated')?.());
  expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => first.resolve(response(page(99))));
  expect(result.current.favoriteItems).toEqual([]);
  expect(result.current.loading).toBe(true);
  unmount();
  expect(mockFetch.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => second.resolve(response(page(30))));
  expect(mockWriteCount).not.toHaveBeenCalled();
});

it('收藏栏走收藏库查询，总数与计数都取 libraryTotal', async () => {
  mockFetch.mockResolvedValue(response(page(30)));
  const { result } = renderHook(() => useFavoriteItems(0));
  expect(result.current.skeletonCount).toBe(3);
  await waitFor(() => expect(result.current.loading).toBe(false));

  const url = new URL(mockFetch.mock.calls[0][0], 'http://localhost');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    format: 'library',
    q: '',
    filter: 'all',
    review: 'all',
    sort: 'saved',
    limit: '20',
  });
  expect(result.current.favoriteItems).toHaveLength(1);
  expect(result.current.total).toBe(30);
  expect(mockWriteCount).toHaveBeenLastCalledWith(30);
});

it('收藏变更后重新拉取', async () => {
  mockFetch
    .mockResolvedValueOnce(response(page(30)))
    .mockResolvedValueOnce(response(page(31)));
  const { result } = renderHook(() => useFavoriteItems(0));
  await waitFor(() => expect(result.current.total).toBe(30));
  act(() => mockListeners.get('favoritesUpdated')?.());
  await waitFor(() => expect(result.current.total).toBe(31));
});
