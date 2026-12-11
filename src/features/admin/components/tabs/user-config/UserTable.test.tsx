import { fireEvent, render, screen, within } from '@testing-library/react';

import { UserTable } from '@/features/admin/components/tabs/user-config/UserTable';

function renderUserTable({
  role = 'owner',
  currentUsername = 'owner',
  isLoading = () => false,
  onRevokeSessions = jest.fn(),
}: {
  role?: 'owner' | 'admin';
  currentUsername?: string;
  isLoading?: (key: string) => boolean;
  onRevokeSessions?: (username: string) => void;
} = {}) {
  render(
    <UserTable
      users={[
        { username: 'owner', role: 'owner' },
        { username: 'manager', role: 'admin' },
        { username: 'alice', role: 'user' },
      ]}
      userGroups={[]}
      sources={[]}
      lastActiveAt={{}}
      currentUsername={currentUsername}
      permissionContext={{ role, currentUsername }}
      selectableUsersCount={0}
      selectedUsers={new Set()}
      selectAllUsers={false}
      isLoading={isLoading}
      onSelectAllUsers={jest.fn()}
      onSelectUser={jest.fn()}
      onConfigureUserGroup={jest.fn()}
      onConfigureUserApis={jest.fn()}
      onShowChangePassword={jest.fn()}
      onSetAdmin={jest.fn()}
      onRemoveAdmin={jest.fn()}
      onRevokeSessions={onRevokeSessions}
      onBanUser={jest.fn()}
      onUnbanUser={jest.fn()}
      onDeleteUser={jest.fn()}
    />,
  );
  return { onRevokeSessions };
}

describe('UserTable 强制下线菜单项', () => {
  it('在可操作用户上显示并触发回调，在站长上不显示', () => {
    const { onRevokeSessions } = renderUserTable({
      role: 'owner',
      currentUsername: 'owner',
    });

    fireEvent.click(screen.getByRole('button', { name: 'alice 的操作' }));
    const aliceMenu = screen.getByRole('menu', { name: 'alice 的操作' });
    const revokeItem = within(aliceMenu).getByRole('menuitem', {
      name: '强制下线',
    });
    fireEvent.click(revokeItem);
    expect(onRevokeSessions).toHaveBeenCalledWith('alice');

    fireEvent.click(screen.getByRole('button', { name: 'manager 的操作' }));
    const managerMenu = screen.getByRole('menu', { name: 'manager 的操作' });
    expect(
      within(managerMenu).getByRole('menuitem', { name: '强制下线' }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: 'owner 的操作' }));
    const ownerMenu = screen.getByRole('menu', { name: 'owner 的操作' });
    expect(
      within(ownerMenu).queryByRole('menuitem', { name: '强制下线' }),
    ).not.toBeInTheDocument();
  });

  it('管理员仅可对普通用户看到强制下线，不能操作站长或其他管理员', () => {
    renderUserTable({
      role: 'admin',
      currentUsername: 'current-admin',
    });

    fireEvent.click(screen.getByRole('button', { name: 'alice 的操作' }));
    expect(
      screen.getByRole('menuitem', { name: '强制下线' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'owner 的操作' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'manager 的操作' }),
    ).not.toBeInTheDocument();
  });

  it('按 revokeSessions_<username> 的 loading 状态禁用菜单项', () => {
    renderUserTable({
      isLoading: (key) => key === 'revokeSessions_alice',
    });

    fireEvent.click(screen.getByRole('button', { name: 'alice 的操作' }));
    expect(screen.getByRole('menuitem', { name: '强制下线' })).toBeDisabled();
  });
});
