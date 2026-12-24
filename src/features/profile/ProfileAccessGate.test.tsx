import { render, screen } from '@testing-library/react';

import { useAuthSession } from '@/components/AuthProvider';
import { ProfileAccessGate } from '@/features/profile/ProfileAccessGate';

jest.mock('@/components/AuthProvider', () => ({ useAuthSession: jest.fn() }));
jest.mock('@/components/AuthenticatedRoute', () => ({
  __esModule: true,
  default: () => <div>登录门禁</div>,
}));

// 登录用户始终经 AuthenticatedRoute，由它处理昵称未设置等状态
it.each([
  ['guest', true, false],
  ['guest', false, true],
  ['error', true, true],
  ['authenticated', true, true],
] as const)(
  '会话 %s、游客可见 %s 时经过登录门禁：%s',
  (status, guestVisible, gated) => {
    jest.mocked(useAuthSession).mockReturnValue({
      session: { status },
    } as ReturnType<typeof useAuthSession>);
    render(
      <ProfileAccessGate guestVisible={guestVisible}>主页</ProfileAccessGate>,
    );
    expect(screen.queryByText('登录门禁') !== null).toBe(gated);
    expect(screen.queryByText('主页') !== null).toBe(!gated);
  },
);
