'use client';

import { useCallback } from 'react';

import { adminPost } from '@/features/admin/lib/api';
import type { LinuxDoLoginSettings, RegisterChannels } from '@/types/admin';

type UserAction =
  | 'add'
  | 'ban'
  | 'unban'
  | 'setAdmin'
  | 'cancelAdmin'
  | 'changePassword'
  | 'deleteUser'
  | 'revokeSessions'
  | 'setOpenRegister';

export interface InviteCodeDraft {
  count: number;
  validDays: number;
  maxUses?: number;
  customCode?: string;
}

// clientSecret 为空表示保留已保存的值
export interface LinuxDoCredentialsDraft {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

interface UseAdminUserActionsOptions {
  refreshConfig: () => Promise<void>;
}

export function useAdminUserActions(options: UseAdminUserActionsOptions) {
  const { refreshConfig } = options;

  const runUserMutation = useCallback(
    async <T = Record<string, unknown>>(
      payload: Record<string, unknown>,
      fallbackPrefix = '操作失败',
    ): Promise<T> => {
      const data = await adminPost<T>(
        '/api/admin/user',
        payload,
        fallbackPrefix,
      );
      await refreshConfig();
      return data;
    },
    [refreshConfig],
  );

  const userGroupAction = useCallback(
    async (
      action: 'add' | 'edit' | 'delete',
      groupName: string,
      permissions?: { enabledApis: string[]; allowLive?: boolean },
    ) => {
      await runUserMutation({
        action: 'userGroup',
        groupAction: action,
        groupName,
        enabledApis: permissions?.enabledApis,
        allowLive: permissions?.allowLive === true,
      });
    },
    [runUserMutation],
  );

  const assignUserGroups = useCallback(
    async (username: string, userGroups: string[]) => {
      await runUserMutation({
        targetUsername: username,
        action: 'updateUserGroups',
        userGroups,
      });
    },
    [runUserMutation],
  );

  const batchUpdateUserGroups = useCallback(
    async (usernames: string[], userGroup: string) => {
      await runUserMutation({
        action: 'batchUpdateUserGroups',
        usernames,
        userGroups: userGroup === '' ? [] : [userGroup],
      });
    },
    [runUserMutation],
  );

  const previewInactiveUsers = useCallback(async (inactiveDays: number) => {
    const data = await adminPost<{ count: number; confirmation: string }>(
      '/api/admin/user',
      { action: 'previewInactiveUsers', inactiveDays, countOnly: true },
      '筛选不活跃用户失败',
    );
    return data;
  }, []);

  const deleteInactiveUsers = useCallback(
    async (inactiveDays: number, confirmation: string) => {
      const data = await adminPost<{
        deletedCount: number;
        skippedCount: number;
      }>(
        '/api/admin/user',
        { action: 'deleteInactiveUsers', inactiveDays, confirmation },
        '清理不活跃用户失败',
      );
      await refreshConfig();
      return data;
    },
    [refreshConfig],
  );

  const createInviteCodes = useCallback(
    async ({ count, validDays, maxUses, customCode }: InviteCodeDraft) => {
      const code = customCode?.trim();
      const data = await runUserMutation<{ code?: string; codes?: string[] }>(
        {
          action: 'createInviteCode',
          validDays,
          ...(code ? { code } : {}),
          ...(maxUses ? { maxUses } : {}),
          ...(count > 1 ? { count } : {}),
        },
        '生成邀请码失败',
      );
      return data.codes ?? (data.code ? [data.code] : []);
    },
    [runUserMutation],
  );

  const deleteInviteCode = useCallback(
    async (code: string) => {
      await runUserMutation(
        { action: 'deleteInviteCode', code },
        '删除邀请码失败',
      );
    },
    [runUserMutation],
  );

  const purgeInactiveInviteCodes = useCallback(async () => {
    const data = await runUserMutation<{ deleted?: number }>(
      { action: 'purgeInactiveInviteCodes' },
      '清理失效邀请码失败',
    );
    return data.deleted ?? 0;
  }, [runUserMutation]);

  const setRequireInviteCode = useCallback(
    async (requireInviteCode: boolean) => {
      await runUserMutation(
        { action: 'setRequireInviteCode', requireInviteCode },
        '设置邀请码要求失败',
      );
    },
    [runUserMutation],
  );

  const setInviteCodeChannels = useCallback(
    async (channels: RegisterChannels) => {
      await runUserMutation(
        { action: 'setInviteCodeChannels', channels },
        '设置邀请码适用通道失败',
      );
    },
    [runUserMutation],
  );

  const setLinuxDo = useCallback(
    async (
      linuxDo: Pick<LinuxDoLoginSettings, 'Enabled' | 'MinTrustLevel'>,
    ) => {
      await runUserMutation(
        { action: 'setLinuxDo', linuxDo },
        '设置 LinuxDo 登录失败',
      );
    },
    [runUserMutation],
  );

  const setLinuxDoCredentials = useCallback(
    async (credentials: LinuxDoCredentialsDraft) => {
      await runUserMutation(
        { action: 'setLinuxDoCredentials', ...credentials },
        '保存 LinuxDo 凭证失败',
      );
    },
    [runUserMutation],
  );

  const setRegisterChannels = useCallback(
    async (channels: RegisterChannels) => {
      await runUserMutation(
        { action: 'setRegisterChannels', channels },
        '设置注册通道失败',
      );
    },
    [runUserMutation],
  );

  const setDefaultUserGroup = useCallback(
    async (userGroup: string) => {
      await runUserMutation(
        { action: 'setDefaultUserGroup', userGroup },
        '设置默认用户组失败',
      );
    },
    [runUserMutation],
  );

  const updateUserApis = useCallback(
    async (username: string, enabledApis: string[]) => {
      await runUserMutation({
        targetUsername: username,
        action: 'updateUserApis',
        enabledApis,
      });
    },
    [runUserMutation],
  );

  const userAction = useCallback(
    async (
      action: UserAction,
      targetUsername?: string,
      targetPassword?: string,
      userGroup?: string,
      openRegister?: boolean,
    ) => {
      await runUserMutation({
        ...(targetUsername ? { targetUsername } : {}),
        ...(targetPassword ? { targetPassword } : {}),
        ...(userGroup ? { userGroup } : {}),
        ...(typeof openRegister === 'boolean' ? { openRegister } : {}),
        action,
      });
    },
    [runUserMutation],
  );

  return {
    userGroupAction,
    assignUserGroups,
    batchUpdateUserGroups,
    previewInactiveUsers,
    deleteInactiveUsers,
    createInviteCodes,
    deleteInviteCode,
    purgeInactiveInviteCodes,
    setRequireInviteCode,
    setInviteCodeChannels,
    setLinuxDo,
    setLinuxDoCredentials,
    setRegisterChannels,
    setDefaultUserGroup,
    updateUserApis,
    userAction,
  };
}
