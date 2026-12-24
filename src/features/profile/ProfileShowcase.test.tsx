import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

import {
  getAllFavorites,
  getCachedFavoritesSnapshot,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { updateProfile } from '@/lib/profile.client';
import type { Favorite } from '@/lib/types';

import { ProfileShowcase } from './ProfileShowcase';

jest.mock('@/components/CoverImage', () => ({
  __esModule: true,
  default: ({ alt }: { alt: string }) => <span role='img' aria-label={alt} />,
}));
jest.mock('@/lib/db.client', () => ({
  getAllFavorites: jest.fn(),
  getCachedFavoritesSnapshot: jest.fn(),
  subscribeToDataUpdates: jest.fn(
    jest.requireActual('@/lib/db.client').subscribeToDataUpdates,
  ),
}));
jest.mock('@/lib/profile.client', () => ({
  updateProfile: jest.fn(),
}));

const favorite = (title: string, saveTime = 1): Favorite => ({
  title,
  year: '2026',
  cover: '',
  source_name: '测试源',
  total_episodes: 1,
  save_time: saveTime,
});

async function openPicker() {
  const view = render(
    <ProfileShowcase
      items={[]}
      isSelf
      favoriteCount={0}
      onChange={jest.fn()}
    />,
  );
  fireEvent.click(screen.getAllByRole('button', { name: '挑选本命作品' })[0]);
  await act(async () => undefined);
  return view;
}

function publishFavorites(favorites: Record<string, Favorite>) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent('favoritesUpdated', { detail: favorites }),
    );
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getCachedFavoritesSnapshot).mockReturnValue({});
  jest.mocked(getAllFavorites).mockResolvedValue({});
  jest.mocked(updateProfile).mockResolvedValue({
    profileId: 'profile-test',
    nickname: '测试用户',
    avatarSeed: null,
    libraryVisibility: 0,
    bio: null,
    showcase: [],
    watchTimePublic: false,
    guestVisible: false,
  });
});

it('空缓存展示后收到全量收藏更新会显示新作品，并沿用排序与直播过滤', async () => {
  await openPicker();
  expect(screen.getByText('还没有收藏作品')).toBeInTheDocument();

  publishFavorites({
    'source+older': favorite('较早收藏', 1),
    'source+live': { ...favorite('直播频道', 3), origin: 'live' },
    'source+newer': favorite('最新收藏', 2),
  });

  expect(screen.queryByText('还没有收藏作品')).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: '直播频道' }),
  ).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { pressed: false })).toHaveLength(2);
  expect(
    screen
      .getAllByRole('button', { pressed: false })
      .map((button) => button.getAttribute('aria-label')),
  ).toEqual(['最新收藏', '较早收藏']);
});

it('全量收藏更新替换旧列表，保留已选键并按原顺序保存', async () => {
  const cached = { 'source+old': favorite('旧收藏') };
  jest.mocked(getCachedFavoritesSnapshot).mockReturnValue(cached);
  jest.mocked(getAllFavorites).mockResolvedValue(cached);
  await openPicker();
  fireEvent.click(screen.getByRole('button', { name: '旧收藏' }));

  publishFavorites({ 'source+new': favorite('新收藏') });
  expect(
    screen.queryByRole('button', { name: '旧收藏' }),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText(/已选 1 部/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '新收藏' }));
  fireEvent.click(screen.getByRole('button', { name: '保存' }));

  await waitFor(() => {
    expect(updateProfile).toHaveBeenCalledWith({
      showcaseKeys: ['source+old', 'source+new'],
    });
  });
});

it('首次读取失败后收到收藏更新会恢复列表', async () => {
  jest.mocked(getCachedFavoritesSnapshot).mockReturnValue(null);
  jest
    .mocked(getAllFavorites)
    .mockRejectedValueOnce(new Error('network failure'));
  await openPicker();
  expect(screen.getByRole('alert')).toHaveTextContent('加载失败');

  publishFavorites({ 'source+new': favorite('新收藏') });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '新收藏' })).toBeInTheDocument();
});

it('已有缓存时读取失败继续展示缓存', async () => {
  jest.mocked(getCachedFavoritesSnapshot).mockReturnValue({
    'source+cached': favorite('缓存收藏'),
  });
  jest
    .mocked(getAllFavorites)
    .mockRejectedValueOnce(new Error('network failure'));
  await openPicker();

  expect(screen.getByRole('button', { name: '缓存收藏' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('选择器卸载时移除收藏更新监听', async () => {
  const removeListener = jest.spyOn(window, 'removeEventListener');
  try {
    const { unmount } = await openPicker();
    expect(subscribeToDataUpdates).toHaveBeenCalledWith(
      'favoritesUpdated',
      expect.any(Function),
    );
    unmount();
    expect(removeListener).toHaveBeenCalledWith(
      'favoritesUpdated',
      expect.any(Function),
    );
  } finally {
    removeListener.mockRestore();
  }
});
