import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';

import {
  closePartyAsAdmin,
  fetchPartyListings,
} from '@/features/watch-party/lib/party-rooms.client';
import {
  type PartyListing,
  PARTY_MEMBER_LIMIT,
} from '@/features/watch-party/types';
import { showToast } from '@/lib/toast';

import { PartyPlazaPageClient } from './PartyPlazaPageClient';

const mockNavigate = jest.fn();
let mockRole = 'user';
jest.mock('@/components/AuthProvider', () => ({
  useAuthSession: () => ({
    session: { status: 'authenticated', role: mockRole },
  }),
}));
jest.mock('@/features/plaza/components/PlazaShell', () => ({
  PlazaShell: ({
    action,
    children,
  }: {
    action: ReactNode;
    children: ReactNode;
  }) => (
    <>
      {action}
      {children}
    </>
  ),
}));
jest.mock('@/components/CoverImage', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/hooks/usePendingNavigation', () => ({
  usePendingNavigation: () => ({ pending: false, navigate: mockNavigate }),
}));
jest.mock('@/features/watch-party/lib/party-rooms.client', () => ({
  closePartyAsAdmin: jest.fn(),
  fetchPartyListings: jest.fn(),
}));
jest.mock('@/lib/toast', () => ({ showToast: jest.fn() }));

const ROOM: PartyListing = {
  code: 'K7M2P9QX',
  host: { id: 'host', nickname: '小冰', avatar: null },
  title: '葬送的芙莉莲',
  year: '2023',
  cover: '',
  episode: { index: 9 },
  playing: true,
  memberCount: 2,
  hasPassword: true,
};
const mockFetch = jest.mocked(fetchPartyListings);

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'user';
  mockFetch.mockResolvedValue([ROOM]);
});

it('列出公开房间并链接到进房地址，普通用户没有关闭入口', async () => {
  render(<PartyPlazaPageClient />);
  const link = await screen.findByRole('link', { name: /葬送的芙莉莲/ });
  expect(link).toHaveAttribute('href', '/party/K7M2P9QX');
  expect(link).toHaveTextContent('第10集');
  expect(screen.getByRole('img', { name: '需要密码' })).toBeInTheDocument();
  expect(screen.queryByText('已满')).toBeNull();
  expect(screen.queryByRole('button', { name: /关闭/ })).toBeNull();
});

it('满员房间显示已满标签且卡片仍可点击进入', async () => {
  mockFetch.mockResolvedValue([{ ...ROOM, memberCount: PARTY_MEMBER_LIMIT }]);
  render(<PartyPlazaPageClient />);
  const link = await screen.findByRole('link', { name: /葬送的芙莉莲/ });
  expect(link).toHaveAttribute('href', '/party/K7M2P9QX');
  expect(link).toHaveTextContent(`${PARTY_MEMBER_LIMIT}/${PARTY_MEMBER_LIMIT}`);
  expect(screen.getByText('已满')).toBeInTheDocument();
});

it('空状态提示在播放页创建并在设置里开启广场展示', async () => {
  mockFetch.mockResolvedValue([]);
  render(<PartyPlazaPageClient />);
  expect(await screen.findByText('还没有公开的观影室')).toBeInTheDocument();
  expect(
    screen.getByText(
      '在播放页点「一起看」创建，并在观影室设置里开启「在广场展示」',
    ),
  ).toBeInTheDocument();
});

it('管理员确认后关闭房间并移出列表', async () => {
  mockRole = 'admin';
  jest.mocked(closePartyAsAdmin).mockResolvedValue({ success: true });
  render(<PartyPlazaPageClient />);
  fireEvent.click(
    await screen.findByRole('button', { name: '关闭 小冰 的观影室' }),
  );
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  await waitFor(() =>
    expect(closePartyAsAdmin).toHaveBeenCalledWith('K7M2P9QX'),
  );
  expect(await screen.findByText('还没有公开的观影室')).toBeInTheDocument();
});

it('房间码或粘贴邀请链接归一后进入，格式不对时提示', async () => {
  render(<PartyPlazaPageClient />);
  await screen.findByRole('link');
  const input = screen.getByRole('textbox', { name: '房间码' });
  fireEvent.change(input, { target: { value: 'k7m2-p9' } });
  fireEvent.click(screen.getByRole('button', { name: '进入' }));
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(showToast).toHaveBeenCalled();

  fireEvent.change(input, { target: { value: 'k7m2-p9qx' } });
  fireEvent.click(screen.getByRole('button', { name: '进入' }));
  expect(mockNavigate).toHaveBeenCalledWith('/party/K7M2P9QX');

  fireEvent.change(input, {
    target: { value: 'https://example.com/party/K7M2P9QX密码：1234' },
  });
  fireEvent.click(screen.getByRole('button', { name: '进入' }));
  expect(mockNavigate).toHaveBeenLastCalledWith('/party/K7M2P9QX');

  fireEvent.change(input, {
    target: { value: 'https://example.com/play/giri/1?party=k7m2p9qx' },
  });
  fireEvent.click(screen.getByRole('button', { name: '进入' }));
  expect(mockNavigate).toHaveBeenLastCalledWith('/party/K7M2P9QX');
});

it('首次加载失败可重试，之后刷新失败保留已有列表并显示可重试提示，成功后消失', async () => {
  mockFetch.mockRejectedValueOnce(new Error('x'));
  render(<PartyPlazaPageClient />);
  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  await screen.findByRole('link');

  mockFetch.mockRejectedValueOnce(new Error('x'));
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(screen.getByRole('link')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('观影室加载失败');

  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByRole('link')).toBeInTheDocument();
});

it('多线路单集影片（groupTotal 为 1）的房间卡不显示集标签，多集分组正常显示', async () => {
  mockFetch.mockResolvedValueOnce([
    {
      ...ROOM,
      code: 'MOVIE001',
      title: '多线路电影',
      episode: { index: 1, groupLabel: '线路2', groupIndex: 1, groupTotal: 1 },
    },
    {
      ...ROOM,
      code: 'SERIES01',
      title: '多线路剧集',
      episode: {
        index: 13,
        groupLabel: '线路2',
        groupIndex: 2,
        groupTotal: 12,
      },
    },
  ]);

  render(<PartyPlazaPageClient />);
  const movieLink = await screen.findByRole('link', { name: /多线路电影/ });
  expect(movieLink).not.toHaveTextContent('线路2');
  expect(movieLink).not.toHaveTextContent('第1集');

  const seriesLink = screen.getByRole('link', { name: /多线路剧集/ });
  expect(seriesLink).toHaveTextContent('线路2 第2集');
});
