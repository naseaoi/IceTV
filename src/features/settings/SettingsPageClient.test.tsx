import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import { SettingsPageClient } from '@/features/settings/SettingsPageClient';

const mockPush = jest.fn();
const mockHandleLogout = jest.fn();
const mockHandleLogoutAllDevices = jest.fn();
let mockLoggingOut = false;
let mockSession:
  | { status: 'guest' }
  | {
      status: 'authenticated';
      username: string;
      nickname?: string | null;
      role: 'user' | 'admin' | 'owner';
    } = {
  status: 'authenticated',
  username: 'alice',
  role: 'user',
};

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const mockSetSkinEnabled = jest.fn();
let mockSkinAvailable = false;
jest.mock('@/features/season-skin/components/SeasonSkinProvider', () => ({
  useSeasonSkin: () => ({
    skin: null,
    available: mockSkinAvailable,
    enabled: true,
    setEnabled: mockSetSkinEnabled,
  }),
}));

jest.mock('next-themes', () => ({
  useTheme: () => ({ theme: 'system', setTheme: jest.fn() }),
}));

jest.mock('@/components/AuthProvider', () => ({
  useAuthSession: () => ({ session: mockSession }),
}));

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

jest.mock('@/components/ProfileAvatar', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/components/user-menu/account', () => ({
  ROLE_TEXT: { owner: '站长', admin: '管理员', user: '用户' },
  buildLoginHref: () => '/login',
  useHasUpdate: () => false,
  useLogout: () => ({
    loggingOut: mockLoggingOut,
    handleLogout: mockHandleLogout,
    handleLogoutAllDevices: mockHandleLogoutAllDevices,
  }),
}));

jest.mock('@/components/user-menu/lazy-panels', () => ({
  ChangePasswordPanel: () => null,
  SettingsPanel: () => null,
  VersionPanel: () => null,
}));

jest.mock('@/components/user-menu/ProfilePanel', () => ({
  ProfilePanel: () => null,
}));

jest.mock('@/components/user-menu/UserAvatar', () => ({
  UserAvatar: () => null,
}));

jest.mock('@/features/admin/components/AdminAlertBadge', () => ({
  AdminAlertBadge: () => null,
}));

describe('SettingsPageClient 退出所有设备', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLoggingOut = false;
    mockSession = {
      status: 'authenticated',
      username: 'alice',
      role: 'user',
    };
  });

  it('未登录时不显示退出所有设备入口', () => {
    mockSession = { status: 'guest' };
    render(<SettingsPageClient />);
    expect(
      screen.queryByRole('button', { name: '退出所有设备' }),
    ).not.toBeInTheDocument();
  });

  it.each(['user', 'owner'] as const)(
    '%s 点击退出所有设备并确认后调用退出所有设备',
    (role) => {
      mockSession = {
        status: 'authenticated',
        username: role === 'owner' ? 'root' : 'alice',
        role,
      };
      render(<SettingsPageClient />);

      fireEvent.click(screen.getByRole('button', { name: '退出所有设备' }));
      expect(
        screen.getByRole('heading', { name: '退出所有设备' }),
      ).toBeInTheDocument();
      expect(
        screen.getByText('所有设备上的登录都会失效，包括当前设备。'),
      ).toBeInTheDocument();
      expect(mockHandleLogoutAllDevices).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: '全部退出' }));
      expect(mockHandleLogoutAllDevices).toHaveBeenCalledTimes(1);
    },
  );

  it('退出请求完成前确认按钮保持忙碌', () => {
    mockHandleLogoutAllDevices.mockReturnValue(new Promise(() => {}));
    render(<SettingsPageClient />);

    fireEvent.click(screen.getByRole('button', { name: '退出所有设备' }));
    const confirmButton = screen.getByRole('button', { name: '全部退出' });
    fireEvent.click(confirmButton);
    expect(confirmButton).toHaveAttribute('aria-busy', 'true');
  });

  it('退出进行中禁用确认按钮并显示退出中文案', () => {
    mockLoggingOut = true;
    render(<SettingsPageClient />);

    fireEvent.click(screen.getByRole('button', { name: '退出所有设备' }));
    const dialog = screen
      .getByRole('heading', { name: '退出所有设备' })
      .closest('.motion-dialog') as HTMLElement;
    const confirmButton = within(dialog).getByRole('button', {
      name: '退出中…',
    });
    expect(confirmButton).toBeDisabled();
  });
});

it('节日皮肤开关只在站点提供皮肤时出现，点击切换偏好', () => {
  const view = render(<SettingsPageClient />);
  expect(screen.queryByRole('switch', { name: '节日皮肤' })).toBeNull();
  view.unmount();

  mockSkinAvailable = true;
  render(<SettingsPageClient />);
  const toggle = screen.getByRole('switch', { name: '节日皮肤' });
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(toggle);
  expect(mockSetSkinEnabled).toHaveBeenCalledWith(false);
  mockSkinAvailable = false;
});
