'use client';

import { SearchX, Users } from 'lucide-react';
import { type ComponentType, useMemo } from 'react';

import { LinuxDoIcon } from '@/components/LinuxDoIcon';
import { ListEmptyState } from '@/components/ListState';
import MoreMenu, { type MoreMenuItem } from '@/components/MoreMenu';
import { isRangeSelectEvent } from '@/features/admin/hooks/useKeySelection';
import { checkboxStyles } from '@/features/admin/lib/buttonStyles';
import { ADMIN_LIST_EMPTY_CLASS } from '@/features/admin/lib/list-layout';
import {
  type PermissionContext,
  canChangeUserAdminRole,
  canChangeUserPassword,
  canConfigureUser,
  canDeleteManagedUser,
  canOperateUser,
} from '@/features/admin/lib/permissions';
import {
  formatLastActive,
  formatLastActiveTooltip,
} from '@/features/admin/lib/userActivity';
import type { OAuthProvider } from '@/lib/oauth-identity';
import { resolveSourceAccessRule } from '@/lib/source-access';

export const LOGIN_PROVIDER_BADGES: Record<
  OAuthProvider,
  { label: string; Icon: ComponentType<{ className?: string }> }
> = {
  linuxdo: { label: 'LinuxDo', Icon: LinuxDoIcon },
};

interface User {
  username: string;
  nickname?: string | null;
  role: 'user' | 'admin' | 'owner';
  banned?: boolean;
  enabledApis?: string[];
  tags?: string[];
  inviteCode?: string | null;
  loginProviders?: OAuthProvider[];
}

interface UserTableSource {
  key: string;
  disabled?: boolean;
  adminOnly?: boolean;
}

interface UserTableProps {
  isFiltering?: boolean;
  users: User[];
  userGroups: readonly { name: string; enabledApis?: string[] }[];
  sources: readonly UserTableSource[];
  total?: number;
  lastActiveAt: Record<string, number>;
  currentUsername: string | null;
  permissionContext: PermissionContext;
  selectableUsersCount: number;
  selectedUsers: Set<string>;
  selectAllUsers: boolean;
  isLoading: (key: string) => boolean;
  onSelectAllUsers: (checked: boolean) => void;
  onSelectUser: (username: string, checked: boolean, range: boolean) => void;
  onConfigureUserGroup: (user: User) => void;
  onConfigureUserApis: (user: User) => void;
  onShowChangePassword: (username: string) => void;
  onSetAdmin: (username: string) => void;
  onRemoveAdmin: (username: string) => void;
  onRevokeSessions: (username: string) => void;
  onBanUser: (username: string) => void;
  onUnbanUser: (username: string) => void;
  onDeleteUser: (username: string) => void;
}

function formatSourceAccess(
  user: User,
  userGroups: UserTableProps['userGroups'],
  available: { staff: ReadonlySet<string>; user: ReadonlySet<string> },
) {
  const rule = resolveSourceAccessRule(user, userGroups);
  if (!rule) return '无限制';
  const pool = user.role === 'user' ? available.user : available.staff;
  let count = 0;
  rule.keys.forEach((key) => {
    if (pool.has(key)) count += 1;
  });
  return rule.origin === 'group' ? `${count} 个（用户组）` : `${count} 个`;
}

export function UserTable({
  isFiltering = false,
  users,
  userGroups,
  sources,
  total = users.length,
  lastActiveAt,
  currentUsername,
  permissionContext,
  selectableUsersCount,
  selectedUsers,
  selectAllUsers,
  isLoading,
  onSelectAllUsers,
  onSelectUser,
  onConfigureUserGroup,
  onConfigureUserApis,
  onShowChangePassword,
  onSetAdmin,
  onRemoveAdmin,
  onRevokeSessions,
  onBanUser,
  onUnbanUser,
  onDeleteUser,
}: UserTableProps) {
  const availableSources = useMemo(() => {
    const enabled = sources.filter((source) => !source.disabled);
    return {
      staff: new Set(enabled.map((source) => source.key)),
      user: new Set(
        enabled
          .filter((source) => !source.adminOnly)
          .map((source) => source.key),
      ),
    };
  }, [sources]);

  return (
    <div className='overflow-hidden rounded-xl ring-1 ring-gray-200 dark:ring-white/[0.06]'>
      <div className='flex h-10 items-center gap-3 bg-gray-50 px-3 dark:bg-white/[0.03]'>
        {selectableUsersCount > 0 ? (
          <input
            type='checkbox'
            aria-label='全选当前用户'
            checked={selectAllUsers}
            onChange={(event) => onSelectAllUsers(event.target.checked)}
            className={`${checkboxStyles} shrink-0`}
          />
        ) : (
          <span className='h-4 w-4 shrink-0' />
        )}
        <span className='text-xs text-gray-500 dark:text-gray-400'>
          共 {total} 人
        </span>
      </div>
      {users.length === 0 ? (
        <ListEmptyState
          className={ADMIN_LIST_EMPTY_CLASS}
          icon={isFiltering ? <SearchX /> : <Users />}
          label={isFiltering ? '没有匹配的用户' : '暂无用户'}
        />
      ) : (
        <ul
          aria-label='用户列表'
          className='divide-y divide-gray-200 dark:divide-white/[0.06]'
        >
          {users.map((user) => {
            const canConfigure = canConfigureUser(user, permissionContext);
            const items: MoreMenuItem[] = [];
            if (canConfigure) {
              items.push(
                {
                  label: '配置用户组',
                  onSelect: () => onConfigureUserGroup(user),
                  disabled: isLoading(`saveUserGroups_${user.username}`),
                },
                {
                  label: '配置视频源',
                  onSelect: () => onConfigureUserApis(user),
                  disabled: isLoading(`saveUserApis_${user.username}`),
                },
              );
            }
            if (canChangeUserPassword(user, permissionContext)) {
              items.push({
                label: '修改密码',
                onSelect: () => onShowChangePassword(user.username),
                disabled: isLoading(`changePassword_${user.username}`),
              });
            }
            if (canChangeUserAdminRole(user, permissionContext)) {
              if (user.role === 'user') {
                items.push({
                  label: '设为管理',
                  onSelect: () => onSetAdmin(user.username),
                  disabled: isLoading(`setAdmin_${user.username}`),
                });
              } else if (user.role === 'admin') {
                items.push({
                  label: '取消管理',
                  onSelect: () => onRemoveAdmin(user.username),
                  disabled: isLoading(`removeAdmin_${user.username}`),
                });
              }
            }
            if (canOperateUser(user, permissionContext)) {
              if (user.role !== 'owner') {
                items.push(
                  {
                    label: '强制下线',
                    onSelect: () => onRevokeSessions(user.username),
                    disabled: isLoading(`revokeSessions_${user.username}`),
                  },
                  user.banned
                    ? {
                        label: '解封用户',
                        onSelect: () => onUnbanUser(user.username),
                        disabled: isLoading(`unbanUser_${user.username}`),
                      }
                    : {
                        label: '封禁用户',
                        onSelect: () => onBanUser(user.username),
                        danger: true,
                        disabled: isLoading(`ban_${user.username}`),
                      },
                );
              }
            }
            if (canDeleteManagedUser(user, permissionContext)) {
              items.push({
                label: '删除用户',
                onSelect: () => onDeleteUser(user.username),
                danger: true,
                disabled: isLoading(`deleteUser_${user.username}`),
              });
            }
            return (
              <li
                key={user.username}
                className='flex items-center gap-3 bg-white px-3 py-3 transition-colors hover:bg-gray-50 dark:bg-gray-900 dark:hover:bg-white/[0.02]'
              >
                {canConfigure &&
                user.role !== 'owner' &&
                user.username !== currentUsername ? (
                  <input
                    type='checkbox'
                    aria-label={`选择用户 ${user.username}`}
                    checked={selectedUsers.has(user.username)}
                    onChange={(event) =>
                      onSelectUser(
                        user.username,
                        event.target.checked,
                        isRangeSelectEvent(event),
                      )
                    }
                    className={`${checkboxStyles} shrink-0`}
                  />
                ) : (
                  <span className='h-4 w-4 shrink-0' />
                )}
                <div className='min-w-0 flex-1'>
                  <div className='flex min-w-0 items-center gap-2'>
                    <span
                      title={user.username}
                      className='truncate text-sm font-medium text-gray-900 dark:text-gray-100'
                    >
                      {user.username}
                      {user.nickname && (
                        <span className='ml-2 font-normal text-gray-500'>
                          {user.nickname}
                        </span>
                      )}
                    </span>
                    {user.loginProviders?.map((provider) => {
                      const { label, Icon } = LOGIN_PROVIDER_BADGES[provider];
                      return (
                        <span
                          key={provider}
                          role='img'
                          aria-label={`已绑定 ${label}`}
                          title={`已绑定 ${label}`}
                          className='shrink-0'
                        >
                          <Icon className='h-4 w-4' />
                        </span>
                      );
                    })}
                    {user.role !== 'user' && (
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
                          user.role === 'owner'
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300'
                            : 'bg-brand-100 text-brand-800 dark:bg-brand-900/20 dark:text-brand-300'
                        }`}
                      >
                        {user.role === 'owner' ? '站长' : '管理员'}
                      </span>
                    )}
                    {user.banned && (
                      <span className='shrink-0 rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-800 dark:bg-red-900/20 dark:text-red-300'>
                        已封禁
                      </span>
                    )}
                    {user.username === currentUsername && (
                      <span className='shrink-0 text-xs text-gray-400'>我</span>
                    )}
                  </div>
                  <p className='mt-1 truncate text-xs text-gray-500 dark:text-gray-400'>
                    <span
                      title={formatLastActiveTooltip(
                        lastActiveAt[user.username],
                      )}
                    >
                      最后活跃 {formatLastActive(lastActiveAt[user.username])}
                    </span>
                    {user.inviteCode && (
                      <>
                        {' · 邀请码 '}
                        <span className='font-mono'>{user.inviteCode}</span>
                      </>
                    )}
                    {' · 用户组 '}
                    {user.tags?.length ? user.tags.join(', ') : '无'}
                    {' · 视频源 '}
                    {formatSourceAccess(user, userGroups, availableSources)}
                  </p>
                </div>
                <div className='shrink-0'>
                  <MoreMenu label={`${user.username} 的操作`} items={items} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
