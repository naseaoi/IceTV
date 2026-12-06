import { act, fireEvent, render, screen } from '@testing-library/react';

import type { CardAction } from '@/components/card-actions/actions';
import { PlaybackPosterCard } from '@/features/playback-stats/components/PlaybackPosterCard';
import { deleteFavorite, saveFavorite } from '@/lib/db.client';
import { showToast } from '@/lib/toast';
import {
  canUseHoverPrefetch,
  canUseNetworkPrefetch,
} from '@/lib/video-prefetch';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ prefetch: jest.fn() }),
}));
const mockShowActions = jest.fn();
const mockShowConfirm = jest.fn();
let mockFavorited: boolean | null = false;
const mockEnsureFavoritesLoaded = jest.fn(async () => {});
jest.mock('@/components/CardInteractionProvider', () => ({
  useCardInteractionManager: () => ({
    showActionSheet: mockShowActions,
    hideActionSheet: jest.fn(),
    showConfirm: mockShowConfirm,
    ensureFavoritesLoaded: mockEnsureFavoritesLoaded,
    getFavoriteStatus: () => mockFavorited,
  }),
  useFavoriteStatus: () => mockFavorited,
}));
jest.mock('@/components/watch-record-context', () => ({
  useOpenWatchRecord: () => null,
}));
jest.mock('@/components/CoverImage', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/hooks/useLongPress', () => ({ useLongPress: () => ({}) }));
jest.mock('@/lib/db.client', () => ({
  deleteFavorite: jest.fn(),
  saveFavorite: jest.fn(),
  generateStorageKey: (source: string, id: string) => `${source}+${id}`,
}));
jest.mock('@/lib/video-prefetch', () => ({
  canUseHoverPrefetch: jest.fn(() => false),
  canUseNetworkPrefetch: jest.fn(() => false),
  PREFETCH_INTENT_DELAY_MS: 100,
  warmupForPlayback: jest.fn(),
  warmupSearchForTitle: jest.fn(),
}));

jest.mock('@/lib/toast', () => ({ showToast: jest.fn() }));

it.each([false, true])(
  '菜单收藏操作完成后给触屏结果提示，原收藏=%s',
  async (favorited) => {
    jest.clearAllMocks();
    mockFavorited = favorited;
    render(
      <PlaybackPosterCard
        title='作品'
        cover=''
        source='src'
        videoId='1'
        subtitle=''
        ariaLabel='播放作品'
        onPlay={jest.fn()}
      />,
    );
    await act(async () =>
      fireEvent.contextMenu(screen.getByRole('button', { name: '播放作品' })),
    );
    const actions: CardAction[] = mockShowActions.mock.calls[0][1].actions;
    await act(async () =>
      actions.find((action) => action.id === 'favorite')!.onClick(),
    );
    if (favorited) {
      expect(showToast).not.toHaveBeenCalled();
      await act(async () => mockShowConfirm.mock.calls[0][1].onConfirm());
      expect(deleteFavorite).toHaveBeenCalledWith('src', '1');
    } else expect(saveFavorite).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      favorited ? '已取消收藏' : '已加入收藏',
      'success',
    );
  },
);

it('未知收藏按钮点击不播放卡片，节流网络下悬停与聚焦仍读取收藏', async () => {
  jest.clearAllMocks();
  mockFavorited = null;
  jest.mocked(canUseHoverPrefetch).mockReturnValue(false);
  jest.mocked(canUseNetworkPrefetch).mockReturnValue(false);
  const onPlay = jest.fn();
  render(
    <PlaybackPosterCard
      title='作品'
      cover=''
      source='src'
      videoId='1'
      subtitle=''
      ariaLabel='播放作品'
      onPlay={onPlay}
    />,
  );
  const unknown = screen.getByRole('button', { name: '收藏状态未知' });
  expect(unknown).toBeDisabled();
  fireEvent.click(unknown.querySelector('svg')!);
  expect(onPlay).not.toHaveBeenCalled();
  await act(async () =>
    fireEvent.mouseEnter(screen.getByRole('button', { name: '播放作品' })),
  );
  await act(async () =>
    fireEvent.focus(screen.getByRole('button', { name: '播放作品' })),
  );
  expect(mockEnsureFavoritesLoaded).toHaveBeenCalledTimes(2);
});
