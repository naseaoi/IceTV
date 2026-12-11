'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';

import ConfirmModal from '@/components/modals/ConfirmModal';
import Select from '@/components/Select';
import { logout } from '@/components/user-menu/account';
import { AdminUserRowsSkeleton } from '@/features/admin/components/AdminContentSkeleton';
import AdminListToolbar from '@/features/admin/components/AdminListToolbar';
import { AdminFloatingDock } from '@/features/admin/components/AdminSaveBar';
import AdminSearchField from '@/features/admin/components/AdminSearchField';
import AdminSelectionBar from '@/features/admin/components/AdminSelectionBar';
import { AddUserForm } from '@/features/admin/components/tabs/user-config/AddUserForm';
import { BatchUserGroupDialog } from '@/features/admin/components/tabs/user-config/BatchUserGroupDialog';
import { BatchUserMenu } from '@/features/admin/components/tabs/user-config/BatchUserMenu';
import { ChangePasswordForm } from '@/features/admin/components/tabs/user-config/ChangePasswordForm';
import { CleanupInactiveUsersDialog } from '@/features/admin/components/tabs/user-config/CleanupInactiveUsersDialog';
import { ConfigureUserApisDialog } from '@/features/admin/components/tabs/user-config/ConfigureUserApisDialog';
import { ConfigureUserGroupDialog } from '@/features/admin/components/tabs/user-config/ConfigureUserGroupDialog';
import { DeleteUserConfirm } from '@/features/admin/components/tabs/user-config/DeleteUserConfirm';
import { DeleteUserGroupConfirm } from '@/features/admin/components/tabs/user-config/DeleteUserGroupConfirm';
import {
  type UserGroupDraft,
  EMPTY_USER_GROUP_DRAFT,
  UserGroupFormDialog,
} from '@/features/admin/components/tabs/user-config/UserGroupFormDialog';
import { UserGroupTable } from '@/features/admin/components/tabs/user-config/UserGroupTable';
import {
  LOGIN_PROVIDER_BADGES,
  UserTable,
} from '@/features/admin/components/tabs/user-config/UserTable';
import { useAdminUserActions } from '@/features/admin/hooks/useAdminUserActions';
import { useAdminUsers } from '@/features/admin/hooks/useAdminUsers';
import { useRangeKeys } from '@/features/admin/hooks/useKeySelection';
import { useLoadingState } from '@/features/admin/hooks/useLoadingState';
import { ADMIN_USER_SEARCH_PARAM } from '@/features/admin/lib/admin-tabs';
import { adminGet, adminPost } from '@/features/admin/lib/api';
import { buttonStyles } from '@/features/admin/lib/buttonStyles';
import { showError, showSuccess } from '@/features/admin/lib/notifications';
import { getSelectableUsers } from '@/features/admin/lib/permissions';
import {
  type AdminUserFilter,
  type AdminUserPage,
  type AdminUserQuery,
  type AdminUserSelection,
} from '@/features/admin/lib/user-query';
import { useModalState } from '@/hooks/useModalState';
import { useRetainedValue } from '@/hooks/useRetainedValue';
import { getAuthInfoFromBrowserCookie } from '@/lib/auth.client';
import { OAUTH_PROVIDERS } from '@/lib/oauth-identity';
import { getErrorMessage } from '@/lib/user-facing-error';
import { AdminConfig } from '@/types/admin';

interface UserConfigProps {
  config: AdminConfig | null;
  role: 'owner' | 'admin' | null;
  refreshConfig: () => Promise<void>;
}

type SensitiveUserAction =
  | 'ban'
  | 'setAdmin'
  | 'cancelAdmin'
  | 'revokeSessions';

type BatchUserAction = 'group' | 'ban' | 'unban' | 'delete';

type BatchUserPreview =
  | {
      action: 'group';
      affectedCount: number;
      skippedCount: number;
      selection: AdminUserSelection;
      group: string;
    }
  | {
      action: 'ban' | 'unban' | 'delete';
      affectedCount: number;
      skippedCount: number;
      selection: AdminUserSelection;
    };

const BATCH_USER_ACTION_LOADING_KEY = 'batchUserAction';

const BATCH_ACTION_API: Record<BatchUserAction, string> = {
  group: 'batchUpdateUserGroups',
  ban: 'batchBanUsers',
  unban: 'batchUnbanUsers',
  delete: 'batchDeleteUsers',
};

function getBatchConfirmMeta(preview: BatchUserPreview | null | undefined) {
  const affectedCount = preview?.affectedCount ?? 0;
  const skippedCount = preview?.skippedCount ?? 0;
  switch (preview?.action) {
    case 'ban':
      return {
        title: '确认批量封禁',
        message: `将封禁 ${affectedCount} 个用户，封禁后无法登录${
          skippedCount > 0 ? `，跳过 ${skippedCount} 个（无权限或已封禁）` : ''
        }`,
        confirmText: '确认封禁',
        danger: true,
        errorFallback: '批量封禁用户失败',
      };
    case 'unban':
      return {
        title: '确认批量解封',
        message: `将解封 ${affectedCount} 个用户${
          skippedCount > 0 ? `，跳过 ${skippedCount} 个（无权限或未封禁）` : ''
        }`,
        confirmText: '确认解封',
        danger: false,
        errorFallback: '批量解封用户失败',
      };
    case 'delete':
      return {
        title: '确认批量删除',
        message: `将永久删除 ${affectedCount} 个账号及其观看记录、收藏、评价、弹幕等数据，无法恢复${
          skippedCount > 0 ? `，跳过 ${skippedCount} 个（无权限）` : ''
        }`,
        confirmText: '确认删除',
        danger: true,
        errorFallback: '批量删除用户失败',
      };
    default:
      return {
        title: '确认批量设置用户组',
        message: `预计处理 ${affectedCount} 个用户，跳过 ${skippedCount} 个。`,
        confirmText: '确认',
        danger: false,
        errorFallback: '批量设置用户组失败',
      };
  }
}

interface PendingSensitiveUserAction {
  action: SensitiveUserAction;
  username: string;
  title: string;
  message: string;
  confirmText: string;
}

const SELECTION_LINK_CLASS =
  'font-medium text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300';

const UserConfig = ({ config, role, refreshConfig }: UserConfigProps) => {
  const [formError, setFormError] = useState('');
  const { isLoading, withLoading } = useLoadingState();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const presetSearch = searchParams.get(ADMIN_USER_SEARCH_PARAM);
  const [userSearch, setUserSearch] = useState(() => presetSearch ?? '');
  // 从其他页面带搜索词跳来时预填，读取后移除地址参数
  useEffect(() => {
    if (presetSearch === null) return;
    setUserSearch(presetSearch);
    const params = new URLSearchParams(searchParams.toString());
    params.delete(ADMIN_USER_SEARCH_PARAM);
    router.replace(`${pathname}?${params}`, { scroll: false });
  }, [presetSearch, searchParams, router, pathname]);
  const [userRole, setUserRole] = useState<AdminUserFilter['role']>('all');
  const [userLogin, setUserLogin] = useState<AdminUserFilter['login']>('all');
  const [userGroupFilter, setUserGroupFilter] = useState('');
  const [userSort, setUserSort] = useState<AdminUserQuery['sort']>('priority');
  const userFilter: AdminUserFilter = {
    q: userSearch,
    role: userRole,
    login: userLogin,
    group: userGroupFilter.startsWith('group:')
      ? userGroupFilter.slice('group:'.length)
      : '',
    ungrouped: userGroupFilter === 'ungrouped',
  };
  const isFiltering =
    !!userSearch.trim() ||
    userRole !== 'all' ||
    userLogin !== 'all' ||
    !!userGroupFilter;
  const userList = useAdminUsers({ ...userFilter, sort: userSort });
  const refreshUsersAndConfig = async () => {
    setSelectedUsers(new Set());
    setAllMatching(false);
    setExcludedUsers(new Set());
    setBatchPreview(null);
    await Promise.all([refreshConfig(), userList.refresh()]);
  };
  const lastActiveAt = Object.fromEntries(
    userList.items.map((user) => [user.username, user.lastActiveAt || 0]),
  );
  const [allMatching, setAllMatching] = useState(false);
  const [excludedUsers, setExcludedUsers] = useState<Set<string>>(new Set());
  const [batchPreview, setBatchPreview] = useState<BatchUserPreview | null>(
    null,
  );
  const retainedBatchPreview = useRetainedValue(batchPreview);
  const {
    userGroupAction,
    assignUserGroups,
    previewInactiveUsers,
    deleteInactiveUsers,
    updateUserApis,
    userAction,
  } = useAdminUserActions({
    refreshConfig: refreshUsersAndConfig,
  });
  const [showAddUserForm, setShowAddUserForm] = useState(false);
  const [showChangePasswordForm, setShowChangePasswordForm] = useState(false);
  const [showAddUserGroupForm, setShowAddUserGroupForm] = useModalState(false);
  const [showEditUserGroupForm, setShowEditUserGroupForm] =
    useModalState(false);
  const [newUser, setNewUser] = useState({
    username: '',
    password: '',
    userGroup: '',
  });
  const [changePasswordUser, setChangePasswordUser] = useState({
    username: '',
    password: '',
  });
  const [newUserGroup, setNewUserGroup] = useState<UserGroupDraft>(
    EMPTY_USER_GROUP_DRAFT,
  );
  const [editingUserGroup, setEditingUserGroup] =
    useState<UserGroupDraft | null>(null);
  const [showConfigureApisModal, setShowConfigureApisModal] =
    useModalState(false);
  const [selectedUser, setSelectedUser] = useState<{
    username: string;
    role: 'user' | 'admin' | 'owner';
    enabledApis?: string[];
    tags?: string[];
  } | null>(null);
  const [selectedApis, setSelectedApis] = useState<string[]>([]);
  const [showConfigureUserGroupModal, setShowConfigureUserGroupModal] =
    useModalState(false);
  const [selectedUserForGroup, setSelectedUserForGroup] = useState<{
    username: string;
    role: 'user' | 'admin' | 'owner';
    tags?: string[];
  } | null>(null);
  const retainedUser = useRetainedValue(selectedUser);
  const retainedUserForGroup = useRetainedValue(selectedUserForGroup);
  const retainedEditingGroup = useRetainedValue(editingUserGroup);
  const [selectedUserGroups, setSelectedUserGroups] = useState<string[]>([]);
  const [selectedUsers, setSelectedUsers] = useState<Set<string>>(new Set());
  const [showBatchUserGroupModal, setShowBatchUserGroupModal] =
    useModalState(false);
  const [selectedUserGroup, setSelectedUserGroup] = useState<string>('');
  const [showDeleteUserGroupModal, setShowDeleteUserGroupModal] =
    useModalState(false);
  const [deletingUserGroup, setDeletingUserGroup] = useState<{
    name: string;
    affectedCount: number;
  } | null>(null);
  const [showDeleteUserModal, setShowDeleteUserModal] = useModalState(false);
  const [deletingUser, setDeletingUser] = useState<string | null>(null);
  const [pendingSensitiveUserAction, setPendingSensitiveUserAction] =
    useState<PendingSensitiveUserAction | null>(null);
  const [showCleanupInactiveModal, setShowCleanupInactiveModal] =
    useModalState(false);

  const currentUsername = getAuthInfoFromBrowserCookie()?.username || null;
  const permissionContext = useMemo(
    () => ({ role, currentUsername }),
    [role, currentUsername],
  );

  const visibleUsers = userList.items;
  useEffect(() => {
    setSelectedUsers(new Set());
    setAllMatching(false);
    setExcludedUsers(new Set());
    setBatchPreview(null);
  }, [userSearch, userRole, userLogin, userGroupFilter, userSort]);
  const selectedCount = allMatching
    ? Math.max(0, userList.total - excludedUsers.size)
    : selectedUsers.size;
  const displayedSelection = allMatching
    ? new Set(
        visibleUsers
          .filter((user) => !excludedUsers.has(user.username))
          .map((user) => user.username),
      )
    : selectedUsers;

  const selectableVisibleUsers = useMemo(
    () =>
      getSelectableUsers(visibleUsers, permissionContext).filter(
        (user) => user.username !== currentUsername && user.role !== 'owner',
      ),
    [visibleUsers, permissionContext, currentUsername],
  );

  const selectableVisibleUsernames = useMemo(
    () => selectableVisibleUsers.map((user) => user.username),
    [selectableVisibleUsers],
  );
  const rangeUsernames = useRangeKeys(selectableVisibleUsernames);

  const selectAllUsers =
    selectableVisibleUsers.length > 0 &&
    selectableVisibleUsers.every((user) =>
      displayedSelection.has(user.username),
    );

  const userGroups = config?.UserConfig?.Tags || [];
  const isLiveGrantedByGroup =
    config?.SiteConfig?.EnableLiveEntry === true &&
    config.SiteConfig.LiveAccess === 'groups';

  const handleUserGroupAction = async (
    action: 'add' | 'edit' | 'delete',
    groupName: string,
    draft?: UserGroupDraft,
  ) => {
    setFormError('');
    return withLoading(
      `userGroup_${action}_${action === 'add' ? 'new' : groupName}`,
      async () => {
        try {
          await userGroupAction(action, groupName, draft);

          if (action === 'add') {
            setNewUserGroup(EMPTY_USER_GROUP_DRAFT);
            setShowAddUserGroupForm(false);
          } else if (action === 'edit') {
            setEditingUserGroup(null);
            setShowEditUserGroupForm(false);
          }
        } catch (err) {
          setFormError(getErrorMessage(err, '操作失败'));
          throw err;
        }
      },
    );
  };

  const handleAddUserGroup = () => {
    if (!newUserGroup.name.trim()) return;
    void handleUserGroupAction('add', newUserGroup.name, newUserGroup).catch(
      () => undefined,
    );
  };

  const handleEditUserGroup = () => {
    if (!editingUserGroup?.name.trim()) return;
    void handleUserGroupAction(
      'edit',
      editingUserGroup.name,
      editingUserGroup,
    ).catch(() => undefined);
  };

  const handleDeleteUserGroup = async (groupName: string) => {
    try {
      const page = await adminGet<AdminUserPage>(
        `/api/admin/user?${new URLSearchParams({ group: groupName, limit: '1' })}`,
      );
      setDeletingUserGroup({ name: groupName, affectedCount: page.total });
      setFormError('');
      setShowDeleteUserGroupModal(true);
    } catch (error) {
      showError(error, '获取用户组人数失败');
    }
  };

  const handleConfirmDeleteUserGroup = async () => {
    if (!deletingUserGroup) return;

    try {
      await handleUserGroupAction('delete', deletingUserGroup.name);
      setShowDeleteUserGroupModal(false);
      setDeletingUserGroup(null);
    } catch (error) {
      setFormError(getErrorMessage(error, '操作失败'));
    }
  };

  const handleStartEditUserGroup = (group: {
    name: string;
    enabledApis?: string[];
    allowLive?: boolean;
  }) => {
    setEditingUserGroup({
      name: group.name,
      enabledApis: group.enabledApis || [],
      allowLive: group.allowLive === true,
    });
    setFormError('');
    setShowEditUserGroupForm(true);
    setShowAddUserGroupForm(false);
  };

  const handleAssignUserGroup = async (
    username: string,
    nextUserGroups: string[],
  ) =>
    withLoading(`assignUserGroup_${username}`, () =>
      assignUserGroups(username, nextUserGroups),
    );

  const handleUserAction = async (
    action:
      | 'add'
      | 'ban'
      | 'unban'
      | 'setAdmin'
      | 'cancelAdmin'
      | 'changePassword'
      | 'deleteUser'
      | 'revokeSessions',
    targetUsername: string,
    targetPassword?: string,
    userGroup?: string,
  ) => {
    await userAction(action, targetUsername, targetPassword, userGroup);
  };

  const handleRevokeSessions = (username: string) => {
    setPendingSensitiveUserAction({
      action: 'revokeSessions',
      username,
      title: '确认强制下线',
      message: `用户「${username}」所有设备上的登录将立即失效，需要重新登录。`,
      confirmText: '强制下线',
    });
  };

  const handleBanUser = (username: string) => {
    setPendingSensitiveUserAction({
      action: 'ban',
      username,
      title: '确认封禁用户',
      message: `封禁后，用户「${username}」将无法登录。`,
      confirmText: '确认封禁',
    });
  };

  const handleUnbanUser = async (uname: string) => {
    setFormError('');
    await withLoading(`unbanUser_${uname}`, () =>
      handleUserAction('unban', uname),
    ).catch((error) => showError(error, '解封失败'));
  };

  const handleSetAdmin = (username: string) => {
    setPendingSensitiveUserAction({
      action: 'setAdmin',
      username,
      title: '确认设为管理员',
      message: `用户「${username}」将获得后台管理权限。`,
      confirmText: '确认授权',
    });
  };

  const handleRemoveAdmin = (username: string) => {
    setPendingSensitiveUserAction({
      action: 'cancelAdmin',
      username,
      title: '确认取消管理员',
      message: `用户「${username}」将失去后台管理权限。`,
      confirmText: '确认取消',
    });
  };

  const handleConfirmSensitiveUserAction = async () => {
    const pending = pendingSensitiveUserAction;
    if (!pending) return;
    const loadingKey =
      pending.action === 'cancelAdmin'
        ? `removeAdmin_${pending.username}`
        : `${pending.action}_${pending.username}`;
    setPendingSensitiveUserAction(null);
    setFormError('');
    await withLoading(loadingKey, async () => {
      await handleUserAction(pending.action, pending.username);
      if (pending.action === 'revokeSessions')
        showSuccess(`已让「${pending.username}」所有设备下线`);
    }).catch((error) => showError(error));
  };

  const handleAddUser = async () => {
    if (!newUser.username || !newUser.password) return;
    setFormError('');
    await withLoading('addUser', async () => {
      await handleUserAction(
        'add',
        newUser.username,
        newUser.password,
        newUser.userGroup,
      );
      setNewUser({ username: '', password: '', userGroup: '' });
      setShowAddUserForm(false);
    }).catch((error) => setFormError(getErrorMessage(error, '添加用户失败')));
  };

  const handleChangePassword = async () => {
    const { username, password } = changePasswordUser;
    if (!username || !password) return;
    setFormError('');
    await withLoading(`changePassword_${username}`, async () => {
      // 改密会让该账号所有会话失效；改的是自己时不再刷新列表（会话已失效），
      // 与设置页改密一致直接退出
      if (username === currentUsername) {
        await adminPost(
          '/api/admin/user',
          {
            action: 'changePassword',
            targetUsername: username,
            targetPassword: password,
          },
          '修改密码失败',
        );
        await logout();
        return;
      }
      await handleUserAction('changePassword', username, password);
      setChangePasswordUser({ username: '', password: '' });
      setShowChangePasswordForm(false);
    }).catch((error) => setFormError(getErrorMessage(error, '修改密码失败')));
  };

  const handleShowChangePasswordForm = (username: string) => {
    setChangePasswordUser({ username, password: '' });
    setFormError('');
    setShowChangePasswordForm(true);
    setShowAddUserForm(false);
  };

  const handleDeleteUser = (username: string) => {
    setDeletingUser(username);
    setFormError('');
    setShowDeleteUserModal(true);
  };

  const handleConfigureUserApis = (user: {
    username: string;
    role: 'user' | 'admin' | 'owner';
    enabledApis?: string[];
  }) => {
    setSelectedUser(user);
    setSelectedApis(user.enabledApis || []);
    setFormError('');
    setShowConfigureApisModal(true);
  };

  const handleConfigureUserGroup = (user: {
    username: string;
    role: 'user' | 'admin' | 'owner';
    tags?: string[];
  }) => {
    setSelectedUserForGroup(user);
    setSelectedUserGroups(user.tags || []);
    setFormError('');
    setShowConfigureUserGroupModal(true);
  };

  const handleSaveUserGroups = async () => {
    if (!selectedUserForGroup) return;

    setFormError('');
    await withLoading(
      `saveUserGroups_${selectedUserForGroup.username}`,
      async () => {
        try {
          await handleAssignUserGroup(
            selectedUserForGroup.username,
            selectedUserGroups,
          );
          setShowConfigureUserGroupModal(false);
          setSelectedUserForGroup(null);
          setSelectedUserGroups([]);
        } catch (error) {
          setFormError(getErrorMessage(error, '操作失败'));
        }
      },
    );
  };

  const closeConfigureApisModal = () => {
    setShowConfigureApisModal(false);
    setSelectedUser(null);
    setSelectedApis([]);
  };

  const closeAddUserGroupModal = () => {
    setShowAddUserGroupForm(false);
    setNewUserGroup({ name: '', enabledApis: [] });
  };

  const closeEditUserGroupModal = () => {
    setShowEditUserGroupForm(false);
    setEditingUserGroup(null);
  };

  const closeConfigureUserGroupModal = () => {
    setShowConfigureUserGroupModal(false);
    setSelectedUserForGroup(null);
    setSelectedUserGroups([]);
  };

  const closeBatchUserGroupModal = () => {
    setShowBatchUserGroupModal(false);
    setSelectedUserGroup('');
  };

  const closeCleanupInactiveModal = () => {
    if (!isLoading('cleanupInactiveUsers')) setShowCleanupInactiveModal(false);
  };

  const handleSelectUser = useCallback(
    (username: string, checked: boolean, range = false) => {
      const usernames = rangeUsernames(username, range);
      if (allMatching) {
        setExcludedUsers((previous) => {
          const next = new Set(previous);
          usernames.forEach((name) => {
            if (checked) next.delete(name);
            else next.add(name);
          });
          return next;
        });
        return;
      }
      setSelectedUsers((prev) => {
        const next = new Set(prev);
        usernames.forEach((name) => {
          if (checked) next.add(name);
          else next.delete(name);
        });
        return next;
      });
    },
    [allMatching, rangeUsernames],
  );

  const handleSelectAllUsers = useCallback(
    (checked: boolean) => {
      setAllMatching(false);
      setExcludedUsers(new Set());
      setSelectedUsers((previous) => {
        const next = new Set(previous);
        selectableVisibleUsers.forEach(({ username }) => {
          if (checked) next.add(username);
          else next.delete(username);
        });
        return next;
      });
    },
    [selectableVisibleUsers],
  );

  const clearUserSelection = () => {
    setSelectedUsers(new Set());
    setAllMatching(false);
    setExcludedUsers(new Set());
  };

  const buildUserSelection = (): AdminUserSelection =>
    allMatching
      ? {
          mode: 'all',
          filter: userFilter,
          excluded: [...excludedUsers],
        }
      : { mode: 'explicit', usernames: [...selectedUsers] };

  const handleBatchSetUserGroup = async (userGroup: string) => {
    if (!selectedCount) return;
    const selection = buildUserSelection();
    setFormError('');
    await withLoading(BATCH_USER_ACTION_LOADING_KEY, async () => {
      try {
        const result = await adminPost<{
          affectedCount: number;
          skippedCount: number;
        }>('/api/admin/user', {
          action: BATCH_ACTION_API.group,
          selection,
          userGroups: userGroup ? [userGroup] : [],
          dryRun: true,
        });
        setBatchPreview({
          action: 'group',
          ...result,
          selection,
          group: userGroup,
        });
        closeBatchUserGroupModal();
      } catch (error) {
        setFormError(getErrorMessage(error, '预估操作人数失败'));
      }
    });
  };

  const handleBatchPreview = async (action: 'ban' | 'unban' | 'delete') => {
    if (!selectedCount) return;
    const selection = buildUserSelection();
    setFormError('');
    await withLoading(BATCH_USER_ACTION_LOADING_KEY, async () => {
      try {
        const result = await adminPost<{
          affectedCount: number;
          skippedCount: number;
        }>('/api/admin/user', {
          action: BATCH_ACTION_API[action],
          selection,
          dryRun: true,
        });
        setBatchPreview({ action, ...result, selection });
      } catch (error) {
        showError(error, '预估操作人数失败');
      }
    });
  };

  const confirmBatch = async () => {
    if (!batchPreview) return;
    const preview = batchPreview;
    const meta = getBatchConfirmMeta(preview);
    setFormError('');
    await withLoading(BATCH_USER_ACTION_LOADING_KEY, async () => {
      try {
        const payload =
          preview.action === 'group'
            ? {
                action: BATCH_ACTION_API.group,
                selection: preview.selection,
                userGroups: preview.group ? [preview.group] : [],
              }
            : {
                action: BATCH_ACTION_API[preview.action],
                selection: preview.selection,
              };
        const result = await adminPost<{
          processedCount: number;
          skippedCount: number;
          failedCount?: number;
        }>('/api/admin/user', payload);
        setBatchPreview(null);
        setSelectedUsers(new Set());
        setAllMatching(false);
        setExcludedUsers(new Set());
        await refreshUsersAndConfig();
        const failedSuffix =
          result.failedCount && result.failedCount > 0
            ? `，失败 ${result.failedCount} 个`
            : '';
        showSuccess(
          `已处理 ${result.processedCount} 个用户，跳过 ${result.skippedCount} 个${failedSuffix}`,
        );
      } catch (error) {
        setFormError(getErrorMessage(error, meta.errorFallback));
      }
    });
  };

  const handleSaveUserApis = async () => {
    if (!selectedUser) return;

    setFormError('');
    await withLoading(`saveUserApis_${selectedUser.username}`, async () => {
      try {
        await updateUserApis(selectedUser.username, selectedApis);
        await refreshConfig();
        closeConfigureApisModal();
      } catch (err) {
        setFormError(getErrorMessage(err, '操作失败'));
      }
    });
  };

  const handleOpenCleanupInactive = () => {
    setFormError('');
    setShowCleanupInactiveModal(true);
  };

  const handleConfirmCleanupInactive = async (
    inactiveDays: number,
    confirmation: string,
  ) => {
    setFormError('');
    await withLoading('cleanupInactiveUsers', async () => {
      try {
        const result = await deleteInactiveUsers(inactiveDays, confirmation);
        await userList.refresh();
        setShowCleanupInactiveModal(false);
        if (result.skippedCount > 0)
          showSuccess(
            `已删除 ${result.deletedCount} 个用户，${result.skippedCount} 个因期间有活跃被跳过`,
          );
      } catch (error) {
        setFormError(getErrorMessage(error, '操作失败'));
      }
    });
  };

  const handleConfirmDeleteUser = async () => {
    if (!deletingUser || isLoading(`deleteUser_${deletingUser}`)) return;

    setFormError('');
    await withLoading(`deleteUser_${deletingUser}`, async () => {
      try {
        await handleUserAction('deleteUser', deletingUser);
        await userList.refresh();
        setShowDeleteUserModal(false);
        setDeletingUser(null);
      } catch (error) {
        setFormError(getErrorMessage(error, '操作失败'));
      }
    });
  };

  if (!config) {
    return (
      <div className='text-center text-gray-500 dark:text-gray-400'>
        加载中...
      </div>
    );
  }

  const isBatchLoading = isLoading(BATCH_USER_ACTION_LOADING_KEY);
  const batchConfirmMeta = getBatchConfirmMeta(retainedBatchPreview);

  return (
    <div className='space-y-6'>
      <div>
        <h2 className='mb-3 text-base font-semibold text-gray-900 dark:text-gray-100'>
          用户列表
        </h2>
        <div className='mb-4'>
          <AdminListToolbar
            onReset={
              userSearch ||
              userRole !== 'all' ||
              userLogin !== 'all' ||
              userGroupFilter ||
              userSort !== 'priority'
                ? () => {
                    setUserSearch('');
                    setUserRole('all');
                    setUserLogin('all');
                    setUserGroupFilter('');
                    setUserSort('priority');
                  }
                : undefined
            }
            search={
              <AdminSearchField
                value={userSearch}
                onChange={setUserSearch}
                label='搜索用户名、昵称或邀请码'
              />
            }
            filters={
              <>
                <Select
                  value={userRole || 'all'}
                  onChange={(value) =>
                    setUserRole(value as AdminUserFilter['role'])
                  }
                  ariaLabel='筛选用户角色'
                  variant='pill'
                  align='end'
                  showSelectedIcon={false}
                  className='shrink-0'
                  options={[
                    { value: 'all', label: '全部角色' },
                    { value: 'admin', label: '管理员' },
                    { value: 'user', label: '普通用户' },
                    { value: 'banned', label: '封禁用户' },
                  ]}
                />
                <Select
                  value={userLogin || 'all'}
                  onChange={(value) =>
                    setUserLogin(value as AdminUserFilter['login'])
                  }
                  ariaLabel='筛选登录方式'
                  variant='pill'
                  align='end'
                  showSelectedIcon={false}
                  className='shrink-0'
                  options={[
                    { value: 'all', label: '全部登录方式' },
                    { value: 'none', label: '未绑定第三方' },
                    { value: 'any', label: '已绑定第三方' },
                    ...OAUTH_PROVIDERS.map((provider) => ({
                      value: `provider:${provider}`,
                      label: `已绑定 ${LOGIN_PROVIDER_BADGES[provider].label}`,
                    })),
                  ]}
                />
                {(userGroups.length > 0 || userGroupFilter) && (
                  <Select
                    value={userGroupFilter}
                    onChange={setUserGroupFilter}
                    ariaLabel='筛选用户组'
                    variant='pill'
                    align='end'
                    showSelectedIcon={false}
                    className='shrink-0'
                    options={[
                      { value: '', label: '全部用户组' },
                      { value: 'ungrouped', label: '未分组' },
                      ...userGroups.map((group) => ({
                        value: `group:${group.name}`,
                        label: group.name,
                      })),
                    ]}
                  />
                )}
                <Select
                  value={userSort || 'priority'}
                  onChange={(value) =>
                    setUserSort(value as AdminUserQuery['sort'])
                  }
                  ariaLabel='用户排序'
                  variant='pill'
                  align='end'
                  showSelectedIcon={false}
                  className='shrink-0'
                  options={[
                    { value: 'priority', label: '默认排序' },
                    { value: 'username', label: '用户名' },
                    { value: 'activeDesc', label: '最近活跃' },
                    { value: 'activeAsc', label: '最久未活跃' },
                  ]}
                />
              </>
            }
            actions={
              <>
                <button
                  onClick={handleOpenCleanupInactive}
                  className={buttonStyles.outline}
                >
                  清理不活跃
                </button>
                <button
                  onClick={() => {
                    setNewUser({
                      username: '',
                      password: '',
                      userGroup: config?.UserConfig?.DefaultUserGroup || '',
                    });
                    setFormError('');
                    setShowAddUserForm(true);
                    if (showChangePasswordForm) {
                      setShowChangePasswordForm(false);
                      setChangePasswordUser({ username: '', password: '' });
                    }
                  }}
                  className={buttonStyles.primary}
                >
                  添加用户
                </button>
              </>
            }
          />
        </div>

        <AddUserForm
          error={formError}
          value={newUser}
          isOpen={showAddUserForm}
          onChange={setNewUser}
          userGroups={userGroups}
          onSubmit={handleAddUser}
          onCancel={() => {
            setShowAddUserForm(false);
            setNewUser({ username: '', password: '', userGroup: '' });
          }}
          isSubmitting={isLoading('addUser')}
        />

        <ChangePasswordForm
          error={formError}
          username={changePasswordUser.username}
          password={changePasswordUser.password}
          isOpen={showChangePasswordForm}
          onPasswordChange={(next) =>
            setChangePasswordUser((prev) => ({ ...prev, password: next }))
          }
          onSubmit={handleChangePassword}
          onCancel={() => {
            setShowChangePasswordForm(false);
            setChangePasswordUser({ username: '', password: '' });
          }}
          isSubmitting={isLoading(
            `changePassword_${changePasswordUser.username}`,
          )}
        />

        {/* 全选只覆盖已加载的用户，在表头旁提示可扩展到全部匹配用户；已扩展后由底部操作栏展示范围 */}
        {!allMatching && selectAllUsers && userList.nextCursor && (
          <div className='mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-brand-50 px-3 py-2 text-sm text-gray-700 dark:bg-brand-500/10 dark:text-gray-300'>
            <span>已选择已加载的 {selectedUsers.size} 个用户</span>
            <button
              type='button'
              className={SELECTION_LINK_CLASS}
              onClick={() => {
                setAllMatching(true);
                setExcludedUsers(new Set());
              }}
            >
              选择全部 {userList.total} 个匹配用户
            </button>
          </div>
        )}
        {userList.error && (
          <p role='alert' className='mb-3 text-sm text-red-600'>
            {userList.error}{' '}
            <button
              type='button'
              className={buttonStyles.quickAction}
              onClick={() => void userList.refresh()}
            >
              重试
            </button>
          </p>
        )}
        {userList.loading && visibleUsers.length === 0 ? (
          <AdminUserRowsSkeleton
            count={config.UserConfig.TotalUsers}
            searching={isFiltering}
          />
        ) : (
          <UserTable
            isFiltering={isFiltering}
            total={userList.total}
            users={visibleUsers}
            userGroups={userGroups}
            sources={config.SourceConfig}
            lastActiveAt={lastActiveAt}
            currentUsername={currentUsername}
            permissionContext={permissionContext}
            selectableUsersCount={selectableVisibleUsers.length}
            selectedUsers={displayedSelection}
            selectAllUsers={selectAllUsers}
            isLoading={isLoading}
            onSelectAllUsers={handleSelectAllUsers}
            onSelectUser={handleSelectUser}
            onConfigureUserGroup={handleConfigureUserGroup}
            onConfigureUserApis={handleConfigureUserApis}
            onShowChangePassword={handleShowChangePasswordForm}
            onSetAdmin={handleSetAdmin}
            onRemoveAdmin={handleRemoveAdmin}
            onRevokeSessions={handleRevokeSessions}
            onBanUser={handleBanUser}
            onUnbanUser={handleUnbanUser}
            onDeleteUser={handleDeleteUser}
          />
        )}
        {userList.nextCursor && (
          <div className='mt-4 flex justify-center'>
            <button
              type='button'
              disabled={userList.loading}
              onClick={() => void userList.loadMore()}
              className={buttonStyles.outline}
            >
              {userList.loading ? '加载中...' : '加载更多'}
            </button>
          </div>
        )}
      </div>

      <div>
        <div className='mb-3 flex items-center justify-between'>
          <h2 className='text-base font-semibold text-gray-900 dark:text-gray-100'>
            用户组
          </h2>
          <button
            onClick={() => {
              setFormError('');
              setShowAddUserGroupForm(true);
              if (showEditUserGroupForm) {
                setShowEditUserGroupForm(false);
                setEditingUserGroup(null);
              }
            }}
            className={buttonStyles.primary}
          >
            添加用户组
          </button>
        </div>

        <UserGroupTable
          userGroups={userGroups}
          showLiveAccess={isLiveGrantedByGroup}
          isEditLoading={(groupName) =>
            isLoading(`userGroup_edit_${groupName}`)
          }
          onEdit={handleStartEditUserGroup}
          onDelete={handleDeleteUserGroup}
        />
      </div>

      {selectedCount > 0 && (
        <AdminFloatingDock>
          <AdminSelectionBar
            message={
              allMatching
                ? `已选全部 ${selectedCount} 个匹配用户`
                : `已选 ${selectedCount} 人`
            }
            onClear={clearUserSelection}
            clearDisabled={isBatchLoading}
          >
            <BatchUserMenu
              disabled={isBatchLoading}
              onSetUserGroup={() => {
                setFormError('');
                setShowBatchUserGroupModal(true);
              }}
              onBanUsers={() => void handleBatchPreview('ban')}
              onUnbanUsers={() => void handleBatchPreview('unban')}
              onDeleteUsers={() => void handleBatchPreview('delete')}
            />
          </AdminSelectionBar>
        </AdminFloatingDock>
      )}

      <ConfigureUserApisDialog
        error={formError}
        isOpen={showConfigureApisModal && Boolean(selectedUser)}
        username={retainedUser?.username ?? ''}
        sources={config.SourceConfig || []}
        selectedApis={selectedApis}
        onSelectedApisChange={setSelectedApis}
        onClose={closeConfigureApisModal}
        onSave={handleSaveUserApis}
        isSaving={isLoading(`saveUserApis_${retainedUser?.username}`)}
      />

      <UserGroupFormDialog
        error={formError}
        mode='add'
        isOpen={showAddUserGroupForm}
        value={newUserGroup}
        onChange={setNewUserGroup}
        sources={config.SourceConfig || []}
        showLiveAccess={isLiveGrantedByGroup}
        onClose={closeAddUserGroupModal}
        onSubmit={handleAddUserGroup}
        isSubmitting={isLoading('userGroup_add_new')}
      />

      <UserGroupFormDialog
        error={formError}
        mode='edit'
        isOpen={showEditUserGroupForm && Boolean(editingUserGroup)}
        value={retainedEditingGroup ?? EMPTY_USER_GROUP_DRAFT}
        onChange={(next) =>
          setEditingUserGroup((current) =>
            current
              ? {
                  ...current,
                  enabledApis: next.enabledApis,
                  allowLive: next.allowLive,
                }
              : current,
          )
        }
        sources={config.SourceConfig || []}
        showLiveAccess={isLiveGrantedByGroup}
        onClose={closeEditUserGroupModal}
        onSubmit={handleEditUserGroup}
        isSubmitting={isLoading(`userGroup_edit_${retainedEditingGroup?.name}`)}
      />

      <ConfigureUserGroupDialog
        error={formError}
        isOpen={showConfigureUserGroupModal && Boolean(selectedUserForGroup)}
        username={retainedUserForGroup?.username ?? ''}
        selectedGroup={
          selectedUserGroups.length > 0 ? selectedUserGroups[0] : ''
        }
        userGroups={userGroups}
        onSelectedGroupChange={(next) =>
          setSelectedUserGroups(next ? [next] : [])
        }
        onClose={closeConfigureUserGroupModal}
        onSave={handleSaveUserGroups}
        isSaving={isLoading(`saveUserGroups_${retainedUserForGroup?.username}`)}
      />

      <DeleteUserGroupConfirm
        error={formError}
        isOpen={showDeleteUserGroupModal && !!deletingUserGroup}
        groupName={deletingUserGroup?.name || ''}
        affectedCount={deletingUserGroup?.affectedCount || 0}
        onCancel={() => {
          setShowDeleteUserGroupModal(false);
          setDeletingUserGroup(null);
        }}
        onConfirm={handleConfirmDeleteUserGroup}
        isDeleting={isLoading(`userGroup_delete_${deletingUserGroup?.name}`)}
      />

      <DeleteUserConfirm
        error={formError}
        isDeleting={isLoading(`deleteUser_${deletingUser}`)}
        isOpen={showDeleteUserModal && !!deletingUser}
        username={deletingUser || ''}
        onCancel={() => {
          setShowDeleteUserModal(false);
          setDeletingUser(null);
        }}
        onConfirm={handleConfirmDeleteUser}
      />

      <BatchUserGroupDialog
        error={formError}
        isOpen={showBatchUserGroupModal}
        selectedGroup={selectedUserGroup}
        userGroups={userGroups}
        onSelectedGroupChange={setSelectedUserGroup}
        onClose={closeBatchUserGroupModal}
        onConfirm={() => handleBatchSetUserGroup(selectedUserGroup)}
        isSaving={isBatchLoading}
      />

      <ConfirmModal
        isOpen={!!batchPreview}
        title={batchConfirmMeta.title}
        onClose={() => {
          if (!isBatchLoading) setBatchPreview(null);
        }}
        onConfirm={() => void confirmBatch()}
        confirmText={batchConfirmMeta.confirmText}
        danger={batchConfirmMeta.danger}
        confirmDisabled={isBatchLoading || !batchPreview?.affectedCount}
      >
        <p>{batchConfirmMeta.message}</p>
        {formError && (
          <p role='alert' className='mt-3 text-sm text-red-600'>
            {formError}
          </p>
        )}
      </ConfirmModal>
      <CleanupInactiveUsersDialog
        error={formError}
        isOpen={showCleanupInactiveModal}
        isDeleting={isLoading('cleanupInactiveUsers')}
        onPreview={previewInactiveUsers}
        onConfirm={handleConfirmCleanupInactive}
        onClose={closeCleanupInactiveModal}
      />

      <ConfirmModal
        isOpen={pendingSensitiveUserAction !== null}
        title={pendingSensitiveUserAction?.title || '确认操作'}
        message={pendingSensitiveUserAction?.message}
        onClose={() => setPendingSensitiveUserAction(null)}
        onConfirm={() => void handleConfirmSensitiveUserAction()}
        confirmText={pendingSensitiveUserAction?.confirmText}
        danger={
          pendingSensitiveUserAction?.action === 'ban' ||
          pendingSensitiveUserAction?.action === 'revokeSessions'
        }
      />
    </div>
  );
};

export default UserConfig;
