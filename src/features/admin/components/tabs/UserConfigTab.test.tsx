import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';

import { CleanupInactiveUsersDialog } from '@/features/admin/components/tabs/user-config/CleanupInactiveUsersDialog';
import { UserGroupTable } from '@/features/admin/components/tabs/user-config/UserGroupTable';
import UserConfigTab from '@/features/admin/components/tabs/UserConfigTab';
import { showToast } from '@/lib/toast';
import { DisplayableError } from '@/lib/user-facing-error';

const mockBatchPost = jest.fn();
const mockReplace = jest.fn();
let mockSearchParams = new URLSearchParams();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => '/admin',
  useSearchParams: () => mockSearchParams,
}));
jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
  dismissToast: jest.fn(),
}));

jest.mock('@/features/admin/lib/api', () => ({
  adminPost: (...args: unknown[]) => mockBatchPost(...args),
  adminGet: jest.fn(),
}));
const mockUserAction = jest.fn();
const mockUserGroupAction = jest.fn();
let mockRows: Array<{
  username: string;
  role: string;
  banned?: boolean;
  tags?: string[];
  nickname?: string;
  loginProviders?: string[];
}> = [];
let mockUserLoading = false;
afterEach(() => {
  mockUserLoading = false;
});
let mockNextCursor: string | null = null;
jest.mock('@/features/admin/hooks/useAdminUsers', () => ({
  useAdminUsers: (query: {
    q: string;
    role: string;
    group: string;
    ungrouped: boolean;
    login: string;
  }) => {
    const q = query.q.trim().toLowerCase();
    const items = mockRows.filter(
      (row) =>
        (!q ||
          row.username.toLowerCase().includes(q) ||
          row.nickname?.toLowerCase().includes(q)) &&
        (query.role === 'all' ||
          (query.role === 'banned'
            ? !!row.banned && row.role !== 'owner'
            : row.role === query.role)) &&
        (!query.group || !!row.tags?.includes(query.group)) &&
        (!query.ungrouped || !row.tags?.length) &&
        (query.login === 'all' ||
          (query.login === 'none'
            ? !row.loginProviders?.length
            : query.login === 'any'
              ? !!row.loginProviders?.length
              : row.loginProviders?.includes(query.login.slice(9)))),
    );
    return {
      items,
      total: items.length,
      nextCursor: mockNextCursor,
      loading: mockUserLoading,
      error: '',
      refresh: jest.fn(),
      loadMore: jest.fn(),
    };
  },
}));
const mockIsLoading = jest.fn((_key: string) => false);
const mockGetAuthInfo = jest.fn(() => ({ username: 'owner' }));

jest.mock('@/features/admin/hooks/useSourceInsights', () => ({
  useSourceInsights: () => ({
    routeStats: [],
    health: new Map(),
  }),
}));

jest.mock(
  '@/features/admin/components/tabs/user-config/BatchUserGroupDialog',
  () => ({
    BatchUserGroupDialog: ({
      isOpen,
      onConfirm,
    }: {
      isOpen: boolean;
      onConfirm: () => void;
    }) => (isOpen ? <button onClick={onConfirm}>预估批量操作</button> : null),
  }),
);
jest.mock(
  '@/features/admin/components/tabs/user-config/DeleteUserConfirm',
  () => ({ DeleteUserConfirm: () => null }),
);
jest.mock(
  '@/features/admin/components/tabs/user-config/DeleteUserGroupConfirm',
  () => ({ DeleteUserGroupConfirm: () => null }),
);

jest.mock('@/features/admin/hooks/useAdminUserActions', () => ({
  useAdminUserActions: () => ({
    userGroupAction: mockUserGroupAction,
    assignUserGroups: jest.fn(),
    batchUpdateUserGroups: jest.fn(),
    updateUserApis: jest.fn(),
    userAction: mockUserAction,
  }),
}));

jest.mock('@/features/admin/hooks/useLoadingState', () => ({
  useLoadingState: () => ({
    isLoading: mockIsLoading,
    withLoading: async (_key: string, action: () => Promise<unknown>) =>
      action(),
  }),
}));

const mockLogout = jest.fn();
jest.mock('@/components/user-menu/account', () => ({
  logout: () => mockLogout(),
}));

jest.mock('@/lib/auth.client', () => ({
  getAuthInfoFromBrowserCookie: () => mockGetAuthInfo(),
}));

describe('UserConfigTab sensitive actions', () => {
  const config = {
    UserConfig: {
      OpenRegister: false,
      Users: [{ username: 'demo', role: 'user', banned: false }],
      Tags: [],
    },
    SourceConfig: [],
  } as never;

  beforeEach(() => {
    jest.clearAllMocks();
    mockNextCursor = null;
    mockUserAction.mockResolvedValue(undefined);
    mockUserGroupAction.mockResolvedValue(undefined);
    mockRows = [{ username: 'demo', role: 'user' }];
  });

  it('新增用户组失败保留名称且使用统一 loading key', async () => {
    mockUserGroupAction.mockRejectedValueOnce(
      new DisplayableError('用户组已存在'),
    );
    render(
      <UserConfigTab config={config} role='owner' refreshConfig={jest.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '添加用户组' }));
    fireEvent.change(screen.getByPlaceholderText('请输入用户组名称'), {
      target: { value: 'VIP' },
    });
    const dialog = screen
      .getByRole('heading', { name: '添加新用户组' })
      .closest('.motion-dialog')!;
    fireEvent.click(
      within(dialog as HTMLElement).getByRole('button', { name: '添加用户组' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('用户组已存在');
    expect(screen.getByPlaceholderText('请输入用户组名称')).toHaveValue('VIP');
    expect(mockIsLoading).toHaveBeenCalledWith('userGroup_add_new');
    expect(showToast).not.toHaveBeenCalled();
  });

  it('添加用户失败保留输入并就地反馈一次', async () => {
    mockUserAction.mockRejectedValueOnce(new DisplayableError('用户名已存在'));
    render(
      <UserConfigTab config={config} role='owner' refreshConfig={jest.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '添加用户' }));
    fireEvent.change(screen.getByPlaceholderText('用户名'), {
      target: { value: 'new-user' },
    });
    fireEvent.change(screen.getByPlaceholderText('密码'), {
      target: { value: 'draft-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('用户名已存在');
    expect(screen.getByPlaceholderText('用户名')).toHaveValue('new-user');
    expect(screen.getByPlaceholderText('密码')).toHaveValue('draft-password');
    expect(showToast).not.toHaveBeenCalled();
  });

  it('改密失败保留密码输入和对话框', async () => {
    mockUserAction.mockRejectedValueOnce(new DisplayableError('修改密码失败'));
    render(
      <UserConfigTab config={config} role='owner' refreshConfig={jest.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'demo 的操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '修改密码' }));
    fireEvent.change(screen.getByPlaceholderText('新密码'), {
      target: { value: 'new-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: '修改密码' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('修改密码失败');
    expect(screen.getByPlaceholderText('新密码')).toHaveValue('new-password');
    expect(showToast).not.toHaveBeenCalled();
  });

  it.each([
    ['配置视频源', '配置用户视频源权限 - demo'],
    ['配置用户组', '配置用户组 - demo'],
  ])('%s 关闭后保留内容直到退出动画结束', async (action, title) => {
    render(
      <UserConfigTab config={config} role='owner' refreshConfig={jest.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'demo 的操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: action }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(
      screen.getByRole('heading', { name: title }).closest('.motion-dialog'),
    ).toHaveAttribute('data-open', 'false');
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: title })).toBeNull(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'demo 的操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: action }));
    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
  });

  it('用户列表按用户组显示实际可用的视频源数量', () => {
    mockRows = [
      { username: 'demo', role: 'user', tags: ['VIP'] },
      { username: 'free', role: 'user' },
    ];
    const groupConfig = {
      UserConfig: {
        OpenRegister: false,
        Tags: [{ name: 'VIP', enabledApis: ['a', 'off', 'staff'] }],
      },
      SourceConfig: [
        { key: 'a', name: 'A', api: 'https://a.example.com' },
        {
          key: 'off',
          name: 'Off',
          api: 'https://off.example.com',
          disabled: true,
        },
        {
          key: 'staff',
          name: 'Staff',
          api: 'https://s.example.com',
          adminOnly: true,
        },
      ],
    } as never;
    render(
      <UserConfigTab
        config={groupConfig}
        role='owner'
        refreshConfig={jest.fn()}
      />,
    );
    expect(screen.getByText(/视频源 1 个（用户组）$/)).toBeInTheDocument();
    expect(screen.getByText(/用户组 无 · 视频源 无限制$/)).toBeInTheDocument();
  });

  it('编辑用户组关闭时保留名称与选择，重新打开恢复原始选择', async () => {
    const groupConfig = {
      UserConfig: {
        OpenRegister: false,
        Users: [],
        Tags: [{ name: 'VIP', enabledApis: ['a'] }],
      },
      SourceConfig: [
        { key: 'a', name: '源甲', api: 'https://example.com', disabled: false },
      ],
    } as never;
    render(
      <UserConfigTab
        config={groupConfig}
        role='owner'
        refreshConfig={jest.fn()}
      />,
    );
    const open = () => {
      fireEvent.click(screen.getByRole('button', { name: 'VIP 的操作' }));
      fireEvent.click(screen.getByRole('menuitem', { name: '编辑' }));
    };
    open();
    fireEvent.click(screen.getByRole('checkbox', { name: '全选' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(
      screen
        .getByRole('heading', { name: '编辑用户组 - VIP' })
        .closest('.motion-dialog'),
    ).toHaveAttribute('data-open', 'false');
    expect(screen.getByRole('checkbox', { name: '全选' })).not.toBeChecked();
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: '编辑用户组 - VIP' }),
      ).toBeNull(),
    );
    open();
    expect(screen.getByRole('checkbox', { name: '全选' })).toBeChecked();
  });

  it('confirms administrator authorization before executing it', async () => {
    render(
      <UserConfigTab config={config} role='owner' refreshConfig={jest.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'demo 的操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '设为管理' }));
    expect(mockUserAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认授权' }));

    await waitFor(() => {
      expect(mockUserAction).toHaveBeenCalledWith(
        'setAdmin',
        'demo',
        undefined,
        undefined,
      );
    });
  });

  it('强制下线先弹出确认框，确认后才提交 revokeSessions', async () => {
    render(
      <UserConfigTab config={config} role='owner' refreshConfig={jest.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'demo 的操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '强制下线' }));
    expect(
      screen.getByRole('heading', { name: '确认强制下线' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '用户「demo」所有设备上的登录将立即失效，需要重新登录。',
      ),
    ).toBeInTheDocument();
    expect(mockUserAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '强制下线' }));
    await waitFor(() => {
      expect(mockUserAction).toHaveBeenCalledWith(
        'revokeSessions',
        'demo',
        undefined,
        undefined,
      );
    });
    expect(showToast).toHaveBeenCalledWith(
      '已让「demo」所有设备下线',
      'success',
    );
  });

  it('管理员修改自己的密码后直接退出登录，不刷新列表', async () => {
    mockGetAuthInfo.mockReturnValue({ username: 'demo' });
    mockRows = [{ username: 'demo', role: 'admin' }];
    mockBatchPost.mockResolvedValueOnce({ ok: true });
    try {
      render(
        <UserConfigTab
          config={config}
          role='admin'
          refreshConfig={jest.fn()}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'demo 的操作' }));
      fireEvent.click(screen.getByRole('menuitem', { name: '修改密码' }));
      fireEvent.change(screen.getByPlaceholderText('新密码'), {
        target: { value: 'new-password' },
      });
      fireEvent.click(screen.getByRole('button', { name: '修改密码' }));
      await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
      expect(mockBatchPost).toHaveBeenCalledWith(
        '/api/admin/user',
        {
          action: 'changePassword',
          targetUsername: 'demo',
          targetPassword: 'new-password',
        },
        '修改密码失败',
      );
      expect(mockUserAction).not.toHaveBeenCalled();
    } finally {
      mockGetAuthInfo.mockReturnValue({ username: 'owner' });
      mockBatchPost.mockClear();
    }
  });
});

describe('UserConfigTab user search and selection', () => {
  const users = [
    { username: 'owner', role: 'owner' },
    { username: 'manager', role: 'admin' },
    { username: 'Alice', role: 'user', tags: ['VIP'] },
    {
      username: 'Bob',
      role: 'user',
      tags: ['Standard'],
      loginProviders: ['linuxdo'],
    },
    { username: 'Blocked', role: 'user', banned: true, tags: ['VIP'] },
  ];
  const config = {
    UserConfig: {
      Users: users,
      Tags: [{ name: 'VIP' }, { name: 'Standard' }, { name: 'ungrouped' }],
      OpenRegister: false,
    },
    SourceConfig: [],
  } as never;

  beforeEach(() => {
    mockNextCursor = null;
    mockSearchParams = new URLSearchParams();
  });

  function setup(role: 'owner' | 'admin' = 'owner') {
    mockRows = users.map((user) => ({ ...user, nickname: user.tags?.[0] }));
    mockGetAuthInfo.mockReturnValue({
      username: role === 'owner' ? 'owner' : 'current-admin',
    });
    render(
      <UserConfigTab config={config} role={role} refreshConfig={jest.fn()} />,
    );
    return screen.getByRole('searchbox', { name: '搜索用户名、昵称或邀请码' });
  }

  function filterUsers(label: string, dimension = '筛选用户角色') {
    fireEvent.click(screen.getByRole('button', { name: dimension }));
    fireEvent.click(screen.getByRole('option', { name: label }));
  }

  function expectVisibleUsers(usernames: string[]) {
    const list = screen.getByRole('list', { name: '用户列表' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(
      usernames.length,
    );
    usernames.forEach((username) => {
      expect(
        within(list).getByText(username, { exact: true }),
      ).toBeInTheDocument();
    });
  }

  it('prefills the search from the URL and removes the parameter', () => {
    mockSearchParams = new URLSearchParams('tab=user&q=ALICE');
    setup();
    expect(
      screen.getByRole('searchbox', { name: '搜索用户名、昵称或邀请码' }),
    ).toHaveValue('ALICE');
    expectVisibleUsers(['Alice']);
    expect(mockReplace).toHaveBeenCalledWith('/admin?tab=user', {
      scroll: false,
    });
  });

  it('searches usernames and groups case-insensitively after trimming', () => {
    const search = setup();
    fireEvent.change(search, { target: { value: '  aLiCe  ' } });
    expectVisibleUsers(['Alice']);
    fireEvent.change(search, { target: { value: '  vip  ' } });
    expectVisibleUsers(['Alice', 'Blocked']);
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expectVisibleUsers(users.map((user) => user.username));
    fireEvent.change(search, { target: { value: '   ' } });
    expectVisibleUsers(users.map((user) => user.username));
  });

  it.each([
    [
      '筛选用户角色',
      '全部角色',
      ['owner', 'manager', 'Alice', 'Bob', 'Blocked'],
    ],
    ['筛选用户角色', '管理员', ['manager']],
    ['筛选用户角色', '普通用户', ['Alice', 'Bob', 'Blocked']],
    ['筛选用户角色', '封禁用户', ['Blocked']],
    ['筛选登录方式', '未绑定第三方', ['owner', 'manager', 'Alice', 'Blocked']],
    ['筛选登录方式', '已绑定第三方', ['Bob']],
    ['筛选登录方式', '已绑定 LinuxDo', ['Bob']],
  ])('filters by %s / %s', (dimension, label, usernames) => {
    setup();
    filterUsers(label as string, dimension as string);
    expectVisibleUsers(usernames as string[]);
  });

  it('combines role and login filters', () => {
    setup();
    filterUsers('普通用户', '筛选用户角色');
    filterUsers('未绑定第三方', '筛选登录方式');
    expectVisibleUsers(['Alice', 'Blocked']);
    filterUsers('已绑定第三方', '筛选登录方式');
    expectVisibleUsers(['Bob']);
    filterUsers('封禁用户');
    expect(screen.getByText('没有匹配的用户')).toBeInTheDocument();
  });

  it.each([
    ['筛选用户角色', '普通用户'],
    ['筛选用户组', 'Standard'],
    ['筛选登录方式', '已绑定第三方'],
  ])('clears all-matching selections when %s changes', (dimension, label) => {
    mockNextCursor = 'next-page';
    setup();
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前用户' }));
    fireEvent.click(
      screen.getByRole('button', { name: '选择全部 5 个匹配用户' }),
    );
    filterUsers(label, dimension);
    expect(
      screen.queryByText(/已选全部 \d+ 个匹配用户/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: '选择用户 Bob' }),
    ).not.toBeChecked();
  });

  it('搜索或条件筛选尚无结果时显示查找动画', () => {
    mockUserLoading = true;
    mockRows = [];
    const search = setup();
    fireEvent.change(search, { target: { value: 'missing' } });
    expect(
      screen.getByRole('status', { name: '正在搜索' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    mockRows = [];
    filterUsers('封禁用户');
    expect(
      screen.getByRole('status', { name: '正在搜索' }),
    ).toBeInTheDocument();
  });

  it('combines search with the banned role filter and shows an empty state', () => {
    const search = setup();
    filterUsers('封禁用户');
    fireEvent.change(search, { target: { value: 'VIP' } });
    expectVisibleUsers(['Blocked']);
    fireEvent.change(search, { target: { value: 'Alice' } });
    expect(screen.getByText('没有匹配的用户')).toBeInTheDocument();
    expect(
      screen.queryByRole('list', { name: '用户列表' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('resets selections when conditions change and offers all matching users', () => {
    mockNextCursor = 'next-page';
    const search = setup();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择用户 Bob' }));
    fireEvent.change(search, { target: { value: 'VIP' } });
    const selectAll = screen.getByRole('checkbox', { name: '全选当前用户' });
    expect(selectAll).not.toBeChecked();
    fireEvent.click(selectAll);
    expect(
      screen.getByRole('button', { name: '选择全部 2 个匹配用户' }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: '选择全部 2 个匹配用户' }),
    );
    expect(screen.getByText('已选全部 2 个匹配用户')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择用户 Alice' }));
    expect(screen.getByText('已选全部 1 个匹配用户')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(
      screen.getByRole('checkbox', { name: '选择用户 Bob' }),
    ).not.toBeChecked();
    expect(
      screen.queryByText(/已选全部 \d+ 个匹配用户/),
    ).not.toBeInTheDocument();
  });

  it('底部操作栏的取消选择清空全部匹配用户的选择', () => {
    mockNextCursor = 'next-page';
    setup();
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前用户' }));
    fireEvent.click(
      screen.getByRole('button', { name: '选择全部 5 个匹配用户' }),
    );
    const bar = screen.getByRole('region', { name: '批量操作' });
    expect(within(bar).getByText('已选全部 5 个匹配用户')).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole('button', { name: '取消选择' }));
    expect(
      screen.queryByRole('region', { name: '批量操作' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: '选择用户 Bob' }),
    ).not.toBeChecked();
  });

  it('does not mistake equally sized hidden selections for all visible users being selected', () => {
    const search = setup();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择用户 Alice' }));
    fireEvent.change(search, { target: { value: 'Bob' } });
    expect(
      screen.getByRole('checkbox', { name: '全选当前用户' }),
    ).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前用户' }));
    expect(screen.getByText('已选 1 人')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /选择全部 \d+ 个匹配用户/ }),
    ).not.toBeInTheDocument();
  });

  it('uses server preview counts and submits filters with exclusions', async () => {
    mockBatchPost
      .mockResolvedValueOnce({ affectedCount: 2, skippedCount: 1 })
      .mockResolvedValueOnce({ processedCount: 2, skippedCount: 1 });
    mockNextCursor = 'next-page';
    setup();
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前用户' }));
    fireEvent.click(
      screen.getByRole('button', { name: '选择全部 5 个匹配用户' }),
    );
    fireEvent.click(screen.getByRole('checkbox', { name: '选择用户 Bob' }));
    fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '设置用户组' }));
    fireEvent.click(screen.getByRole('button', { name: '预估批量操作' }));
    expect(
      await screen.findByText('预计处理 2 个用户，跳过 1 个。'),
    ).toBeInTheDocument();
    expect(mockBatchPost).toHaveBeenLastCalledWith(
      '/api/admin/user',
      expect.objectContaining({
        dryRun: true,
        selection: {
          mode: 'all',
          filter: {
            q: '',
            role: 'all',
            login: 'all',
            group: '',
            ungrouped: false,
          },
          excluded: ['Bob'],
        },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    await waitFor(() => expect(mockBatchPost).toHaveBeenCalledTimes(2));
  });

  it('submits all three selected dimensions for all-matching batch actions', async () => {
    mockBatchPost.mockResolvedValueOnce({ affectedCount: 1, skippedCount: 0 });
    mockNextCursor = 'next-page';
    setup();
    filterUsers('封禁用户');
    filterUsers('VIP', '筛选用户组');
    filterUsers('未绑定第三方', '筛选登录方式');
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前用户' }));
    fireEvent.click(
      screen.getByRole('button', { name: '选择全部 1 个匹配用户' }),
    );
    fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '设置用户组' }));
    fireEvent.click(screen.getByRole('button', { name: '预估批量操作' }));
    await screen.findByText('预计处理 1 个用户，跳过 0 个。');
    expect(mockBatchPost).toHaveBeenLastCalledWith(
      '/api/admin/user',
      expect.objectContaining({
        selection: {
          mode: 'all',
          filter: {
            q: '',
            role: 'banned',
            login: 'none',
            group: 'VIP',
            ungrouped: false,
          },
          excluded: [],
        },
      }),
    );
  });

  it('keeps ungrouped distinct from literal group names and submits its selection', async () => {
    mockBatchPost.mockResolvedValueOnce({ affectedCount: 1, skippedCount: 1 });
    mockNextCursor = 'next-page';
    setup();
    filterUsers('未分组', '筛选用户组');
    expectVisibleUsers(['owner', 'manager']);
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前用户' }));
    fireEvent.click(
      screen.getByRole('button', { name: '选择全部 2 个匹配用户' }),
    );
    fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '设置用户组' }));
    fireEvent.click(screen.getByRole('button', { name: '预估批量操作' }));
    await screen.findByText('预计处理 1 个用户，跳过 1 个。');
    expect(mockBatchPost).toHaveBeenLastCalledWith(
      '/api/admin/user',
      expect.objectContaining({
        selection: {
          mode: 'all',
          filter: {
            q: '',
            role: 'all',
            login: 'all',
            group: '',
            ungrouped: true,
          },
          excluded: [],
        },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    filterUsers('ungrouped', '筛选用户组');
    expect(screen.getByText('没有匹配的用户')).toBeInTheDocument();
    expect(
      screen.queryByText(/已选全部 \d+ 个匹配用户/),
    ).not.toBeInTheDocument();
  });

  it('shows owner actions in a portal menu with destructive deletion last', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Alice 的操作' }));
    const menu = screen.getByRole('menu', { name: 'Alice 的操作' });
    expect(menu.parentElement).toBe(document.body);
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      '配置用户组',
      '配置视频源',
      '修改密码',
      '设为管理',
      '强制下线',
      '封禁用户',
      '删除用户',
    ]);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'manager 的操作' }));
    expect(
      screen.getByRole('menuitem', { name: '取消管理' }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Blocked 的操作' }));
    expect(
      screen.getByRole('menuitem', { name: '解封用户' }),
    ).toBeInTheDocument();
  });

  it('hides unauthorized menus and restricts current owner actions', () => {
    setup('admin');
    expect(
      screen.queryByRole('button', { name: 'owner 的操作' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'manager 的操作' }),
    ).not.toBeInTheDocument();
  });

  it('管理员看不到设为管理与取消管理菜单项', () => {
    setup('admin');
    fireEvent.click(screen.getByRole('button', { name: 'Alice 的操作' }));
    const menu = screen.getByRole('menu', { name: 'Alice 的操作' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      '配置用户组',
      '配置视频源',
      '修改密码',
      '强制下线',
      '封禁用户',
      '删除用户',
    ]);
    expect(
      within(menu).queryByRole('menuitem', { name: '设为管理' }),
    ).not.toBeInTheDocument();
    expect(
      within(menu).queryByRole('menuitem', { name: '取消管理' }),
    ).not.toBeInTheDocument();
  });

  it('批量封禁流程走预估确认并提示处理结果', async () => {
    mockBatchPost.mockReset();
    (showToast as jest.Mock).mockClear();
    mockBatchPost
      .mockResolvedValueOnce({ affectedCount: 1, skippedCount: 1 })
      .mockResolvedValueOnce({
        ok: true,
        processedCount: 1,
        skippedCount: 1,
        failedCount: 0,
      });
    setup();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择用户 Alice' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择用户 Blocked' }));
    fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '封禁用户' }));

    expect(
      await screen.findByRole('heading', { name: '确认批量封禁' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '将封禁 1 个用户，封禁后无法登录，跳过 1 个（无权限或已封禁）',
      ),
    ).toBeInTheDocument();
    expect(mockBatchPost).toHaveBeenNthCalledWith(1, '/api/admin/user', {
      action: 'batchBanUsers',
      selection: { mode: 'explicit', usernames: ['Alice', 'Blocked'] },
      dryRun: true,
    });

    fireEvent.click(screen.getByRole('button', { name: '确认封禁' }));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        '已处理 1 个用户，跳过 1 个',
        'success',
      ),
    );
    expect(mockBatchPost).toHaveBeenNthCalledWith(2, '/api/admin/user', {
      action: 'batchBanUsers',
      selection: { mode: 'explicit', usernames: ['Alice', 'Blocked'] },
    });
    expect(
      screen.queryByRole('region', { name: '批量操作' }),
    ).not.toBeInTheDocument();
  });

  it('批量解封流程使用解封文案并支持提交', async () => {
    mockBatchPost.mockReset();
    (showToast as jest.Mock).mockClear();
    mockBatchPost
      .mockResolvedValueOnce({ affectedCount: 1, skippedCount: 0 })
      .mockResolvedValueOnce({
        ok: true,
        processedCount: 1,
        skippedCount: 0,
        failedCount: 0,
      });
    setup();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择用户 Blocked' }));
    fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '解封用户' }));

    expect(
      await screen.findByRole('heading', { name: '确认批量解封' }),
    ).toBeInTheDocument();
    expect(screen.getByText('将解封 1 个用户')).toBeInTheDocument();
    expect(mockBatchPost).toHaveBeenNthCalledWith(1, '/api/admin/user', {
      action: 'batchUnbanUsers',
      selection: { mode: 'explicit', usernames: ['Blocked'] },
      dryRun: true,
    });

    fireEvent.click(screen.getByRole('button', { name: '确认解封' }));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        '已处理 1 个用户，跳过 0 个',
        'success',
      ),
    );
    expect(mockBatchPost).toHaveBeenNthCalledWith(2, '/api/admin/user', {
      action: 'batchUnbanUsers',
      selection: { mode: 'explicit', usernames: ['Blocked'] },
    });
  });

  it('批量删除流程展示风险提示并在部分失败时显示失败数', async () => {
    mockBatchPost.mockReset();
    (showToast as jest.Mock).mockClear();
    mockBatchPost
      .mockResolvedValueOnce({ affectedCount: 0, skippedCount: 1 })
      .mockResolvedValueOnce({ affectedCount: 2, skippedCount: 1 })
      .mockResolvedValueOnce({
        ok: true,
        processedCount: 1,
        skippedCount: 1,
        failedCount: 1,
      });
    setup();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择用户 Alice' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择用户 Bob' }));

    // 预估人数为 0 时确认按钮禁用
    fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '删除用户' }));
    expect(
      await screen.findByRole('heading', { name: '确认批量删除' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认删除' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: '确认批量删除' }),
      ).not.toBeInTheDocument(),
    );

    // 正常批量删除并包含失败数
    fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '删除用户' }));
    expect(
      await screen.findByText(
        '将永久删除 2 个账号及其观看记录、收藏、评价、弹幕等数据，无法恢复，跳过 1 个（无权限）',
      ),
    ).toBeInTheDocument();
    expect(mockBatchPost).toHaveBeenNthCalledWith(2, '/api/admin/user', {
      action: 'batchDeleteUsers',
      selection: { mode: 'explicit', usernames: ['Alice', 'Bob'] },
      dryRun: true,
    });

    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        '已处理 1 个用户，跳过 1 个，失败 1 个',
        'success',
      ),
    );
    expect(mockBatchPost).toHaveBeenNthCalledWith(3, '/api/admin/user', {
      action: 'batchDeleteUsers',
      selection: { mode: 'explicit', usernames: ['Alice', 'Bob'] },
    });
  });

  it('disables actions using the existing loading keys', () => {
    mockIsLoading.mockImplementation((key) =>
      ['revokeSessions_Alice', 'ban_Alice', 'deleteUser_Alice'].includes(key),
    );
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Alice 的操作' }));
    expect(screen.getByRole('menuitem', { name: '强制下线' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: '封禁用户' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: '删除用户' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: '配置用户组' })).toBeEnabled();
    mockIsLoading.mockReturnValue(false);
  });

  it('keeps administrator selection limited to configurable visible users', () => {
    setup('admin');
    filterUsers('管理员', '筛选用户角色');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    filterUsers('全部角色', '筛选用户角色');
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前用户' }));
    expect(screen.getByText('已选 3 人')).toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: '选择用户 owner' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: '选择用户 manager' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: '选择用户 Alice' }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: '选择用户 Bob' }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: '选择用户 Blocked' }),
    ).toBeChecked();
  });
});

describe('UserGroupTable responsive list', () => {
  it('opens edit and delete actions through the row menu', () => {
    const group = { name: 'VIP', enabledApis: ['source-a'] };
    const onEdit = jest.fn();
    const onDelete = jest.fn();
    render(
      <UserGroupTable
        showLiveAccess={false}
        userGroups={[group]}
        isEditLoading={() => false}
        onEdit={onEdit}
        onDelete={onDelete}
      />,
    );
    expect(screen.getByRole('list', { name: '用户组' })).toBeInTheDocument();
    expect(screen.getByText('可用视频源: 1 个')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'VIP 的操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '编辑' }));
    expect(onEdit).toHaveBeenCalledWith(group);
    fireEvent.click(screen.getByRole('button', { name: 'VIP 的操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '删除' }));
    expect(onDelete).toHaveBeenCalledWith('VIP');
  });

  it('disables an editing group and shows unlimited sources', () => {
    render(
      <UserGroupTable
        showLiveAccess={false}
        userGroups={[{ name: 'VIP' }]}
        isEditLoading={() => true}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
      />,
    );
    expect(screen.getByText('可用视频源: 无限制')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'VIP 的操作' }));
    expect(screen.getByRole('menuitem', { name: '编辑' })).toBeDisabled();
  });

  it('shows an empty state without a table', () => {
    render(
      <UserGroupTable
        showLiveAccess={false}
        userGroups={[]}
        isEditLoading={() => false}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
      />,
    );
    expect(screen.getByText('暂无用户组')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe('CleanupInactiveUsersDialog', () => {
  const renderDialog = (
    onPreview: (days: number) => Promise<{
      count: number;
      confirmation: string;
    }>,
  ) => {
    const onConfirm = jest.fn();
    render(
      <CleanupInactiveUsersDialog
        isOpen
        isDeleting={false}
        onPreview={onPreview}
        onConfirm={onConfirm}
        onClose={jest.fn()}
      />,
    );
    return { onConfirm };
  };

  it('打开即按默认天数筛选，无匹配时禁用清理', async () => {
    const onPreview = jest
      .fn()
      .mockResolvedValue({ count: 0, confirmation: 'empty' });
    renderDialog(onPreview);
    expect(
      screen.getByRole('status', { name: '正在筛选用户' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清理用户' })).toBeDisabled();
    expect(await screen.findByText('没有符合条件的用户')).toBeInTheDocument();
    expect(onPreview).toHaveBeenCalledWith(90);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清理用户' })).toBeDisabled();
  });

  it('改天数后丢弃旧结果，确认时提交当前天数与凭据', async () => {
    let resolveFirst!: (value: { count: number; confirmation: string }) => void;
    const onPreview = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValue({ count: 3, confirmation: 'days-30' });
    const { onConfirm } = renderDialog(onPreview);
    await waitFor(() => expect(onPreview).toHaveBeenCalledWith(90));
    fireEvent.change(screen.getByLabelText('未活跃天数超过'), {
      target: { value: '30' },
    });
    await act(async () => {
      resolveFirst({ count: 9, confirmation: 'days-90' });
    });
    expect(screen.queryByText('9')).not.toBeInTheDocument();
    fireEvent.click(
      await screen.findByRole('button', { name: '清理 3 个用户' }),
    );
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(onConfirm).toHaveBeenCalledWith(30, 'days-30');
  });

  it('天数越界时提示范围且不发起筛选', async () => {
    const onPreview = jest
      .fn()
      .mockResolvedValue({ count: 2, confirmation: 'ok' });
    renderDialog(onPreview);
    fireEvent.change(screen.getByLabelText('未活跃天数超过'), {
      target: { value: '0' },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('请输入');
    expect(screen.getByRole('button', { name: '清理用户' })).toBeDisabled();
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(onPreview).not.toHaveBeenCalled();
  });
});
