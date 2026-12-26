import { act, fireEvent, render, screen } from '@testing-library/react';

import { getUserProfile, setFollowing } from '@/lib/profile.client';
import type { UserProfileView } from '@/lib/types';

import { ProfileCardPopover } from './ProfileCardPopover';

jest.mock('@/lib/profile.client', () => ({
  ...jest.requireActual('@/lib/profile.client'),
  getUserProfile: jest.fn(),
  setFollowing: jest.fn(),
}));

const PROFILE = {
  profileId: 'user-1',
  avatarSeed: null,
  nickname: '小红',
  bio: '爱看动画',
  isSelf: false,
  isFollowing: false,
  watchHours: 12,
  publicReviewCount: 3,
  followingCount: 1,
  followerCount: 5,
  favoriteCount: 0,
  showcase: [{ key: 'a+1', title: '影片', year: '2024', cover: '' }],
} as unknown as UserProfileView;
const TARGET = {
  profileId: 'user-1',
  anchor: { top: 10, left: 10, width: 10, height: 10 },
};

async function setup(profile = PROFILE) {
  jest.mocked(getUserProfile).mockResolvedValue(profile);
  const onClose = jest.fn();
  render(<ProfileCardPopover target={TARGET} onClose={onClose} />);
  await screen.findByRole('heading', { name: '小红' });
  return onClose;
}

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: query === '(pointer: fine)',
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => jest.restoreAllMocks());

it('展示资料并可关注，链接在新标签打开', async () => {
  await setup();
  jest
    .mocked(setFollowing)
    .mockResolvedValue({ following: true, followerCount: 6 });
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: '关注' })),
  );
  expect(setFollowing).toHaveBeenCalledWith('user-1', true);
  expect(screen.getByRole('button', { name: '已关注' })).toBeInTheDocument();

  const open = jest.spyOn(window, 'open').mockReturnValue(null);
  for (const [name, path] of [
    ['播放影片', '/play?'],
    ['打开个人主页', '/u/user-1'],
  ]) {
    expect(fireEvent.click(screen.getByRole('link', { name }))).toBe(false);
    expect(open).toHaveBeenLastCalledWith(
      expect.stringContaining(path),
      '_blank',
      'noopener',
    );
  }
});

it('本人资料卡不提供编辑与关注', async () => {
  await setup({ ...PROFILE, isSelf: true, bio: '' } as UserProfileView);
  expect(screen.queryAllByRole('button')).toEqual([]);
});

it('加载失败可重试，Esc 与点击外部关闭', async () => {
  jest.mocked(getUserProfile).mockRejectedValueOnce(new Error('x'));
  const onClose = jest.fn();
  render(<ProfileCardPopover target={TARGET} onClose={onClose} />);
  const retry = await screen.findByRole('button', { name: '重试' });
  jest.mocked(getUserProfile).mockResolvedValue(PROFILE);
  fireEvent.click(retry);
  await screen.findByRole('heading', { name: '小红' });

  fireEvent.pointerDown(screen.getByRole('heading', { name: '小红' }));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  fireEvent(document.body, new MouseEvent('pointerdown', { bubbles: true }));
  expect(onClose).toHaveBeenCalledTimes(2);
});
