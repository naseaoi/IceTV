import { act, fireEvent, render, screen } from '@testing-library/react';
import { usePathname, useSearchParams } from 'next/navigation';
import { type ReactNode, Suspense } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import ContinueWatchingLayout from '@/app/continue-watching/layout';
import AuthenticatedRoute from '@/components/AuthenticatedRoute';
import { useAuthSession } from '@/components/AuthProvider';
import { PAGE_VIEWPORT_CLASS } from '@/components/page-container';

jest.mock('next/navigation', () => ({
  usePathname: jest.fn(() => window.location.pathname),
  useSearchParams: jest.fn(() => new URLSearchParams(window.location.search)),
}));

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

jest.mock('@/components/LoadingStatePanel', () => ({
  __esModule: true,
  default: ({
    title,
    message,
    children,
  }: {
    title: string;
    message?: string;
    children?: ReactNode;
  }) => (
    <div>
      <span>{title}</span>
      <span>{message}</span>
      {children}
    </div>
  ),
}));

jest.mock('@/components/AuthProvider', () => ({
  useAuthSession: jest.fn(),
}));

installCryptoPolyfill();

const mockUseAuthSession = useAuthSession as jest.MockedFunction<
  typeof useAuthSession
>;
const mockRefreshSession = jest.fn().mockResolvedValue(undefined);

describe('AuthenticatedRoute', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseAuthSession.mockReturnValue({
      session: { status: 'guest' },
      isRefreshing: false,
      refreshSession: mockRefreshSession,
    });
  });

  it('继续观看布局在 Suspense 骨架之前阻止游客挂载且保持当前地址', () => {
    window.history.replaceState(null, '', '/continue-watching');
    const pending = new Promise<never>(() => {});
    const protectedContent = jest.fn(() => {
      throw pending;
    });
    const ProtectedContent = protectedContent;

    render(
      <ContinueWatchingLayout>
        <Suspense fallback={<div>继续观看骨架</div>}>
          <ProtectedContent />
        </Suspense>
      </ContinueWatchingLayout>,
    );

    expect(screen.getByText('需要登录')).toBeInTheDocument();
    expect(
      screen.getByText('需要登录').parentElement?.parentElement,
    ).toHaveClass(...PAGE_VIEWPORT_CLASS.split(' '));
    expect(
      screen.getByText('请先登录后再查看继续观看记录。'),
    ).toBeInTheDocument();
    expect(screen.queryByText('继续观看骨架')).not.toBeInTheDocument();
    expect(protectedContent).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/continue-watching');
    expect(screen.getByRole('link', { name: '前往登录' })).toHaveAttribute(
      'href',
      '/login?redirect=%2Fcontinue-watching',
    );
    window.history.replaceState(null, '', '/');
  });

  it.each([
    ['/play', '/play/xingya/546', 'episode=2&title=测试'],
    ['/settings', '/settings', 'tab=player'],
  ])(
    '登录链接在 %s 服务端输出与水合时保留完整路由',
    async (activePath, pathname, query) => {
      const searchParams = new URLSearchParams(query);
      jest.mocked(usePathname).mockReturnValue(pathname);
      jest
        .mocked(useSearchParams)
        .mockReturnValue(searchParams as ReturnType<typeof useSearchParams>);
      // 模拟 SSR：路由上下文提供请求地址，浏览器全局不是请求地址来源。
      window.history.replaceState(null, '', '/');
      const element = (
        <AuthenticatedRoute activePath={activePath} message='请先登录'>
          <div>受保护业务</div>
        </AuthenticatedRoute>
      );
      const container = document.createElement('div');
      container.innerHTML = renderToString(element);
      const expectedHref = `/login?redirect=${encodeURIComponent(`${pathname}?${searchParams}`)}`;
      expect(container.querySelector('a')).toHaveAttribute(
        'href',
        expectedHref,
      );
      expect(container.textContent).not.toContain('受保护业务');

      window.history.replaceState(null, '', `${pathname}?${searchParams}`);
      const onRecoverableError = jest.fn();
      const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      let root: ReturnType<typeof hydrateRoot> | undefined;
      try {
        await act(async () => {
          root = hydrateRoot(container, element, { onRecoverableError });
        });
        expect(container.querySelector('a')).toHaveAttribute(
          'href',
          expectedHref,
        );
        expect(onRecoverableError).not.toHaveBeenCalled();
        expect(consoleError).not.toHaveBeenCalled();
      } finally {
        await act(async () => root?.unmount());
        consoleError.mockRestore();
        jest
          .mocked(usePathname)
          .mockImplementation(() => window.location.pathname);
        jest
          .mocked(useSearchParams)
          .mockImplementation(
            () =>
              new URLSearchParams(window.location.search) as ReturnType<
                typeof useSearchParams
              >,
          );
        window.history.replaceState(null, '', '/');
      }
    },
  );

  it('游客直接显示登录提示且不挂载受保护内容', () => {
    render(
      <AuthenticatedRoute activePath='/search' message='请先登录后再搜索'>
        <div>搜索业务内容</div>
      </AuthenticatedRoute>,
    );

    expect(screen.getByText('需要登录')).toBeInTheDocument();
    expect(screen.getByText('请先登录后再搜索')).toBeInTheDocument();
    expect(screen.queryByText('搜索业务内容')).not.toBeInTheDocument();
  });

  it('服务端确认的有效会话首次渲染就挂载受保护内容', () => {
    mockUseAuthSession.mockReturnValue({
      session: {
        status: 'authenticated',
        level: 1,
        profileId: 'profileAlice',
        avatarSeed: null,
        nickname: '爱丽丝',
        username: 'alice',
        role: 'user',
      },
      isRefreshing: false,
      refreshSession: mockRefreshSession,
    });

    render(
      <AuthenticatedRoute activePath='/live' message='请先登录后再看直播'>
        <div>直播业务内容</div>
      </AuthenticatedRoute>,
    );

    expect(screen.getByText('直播业务内容')).toBeInTheDocument();
    expect(screen.queryByText('正在验证登录状态')).not.toBeInTheDocument();
  });

  it('普通用户不能挂载管理员页面', () => {
    mockUseAuthSession.mockReturnValue({
      session: {
        status: 'authenticated',
        level: 1,
        profileId: 'profileAlice',
        avatarSeed: null,
        nickname: '爱丽丝',
        username: 'alice',
        role: 'user',
      },
      isRefreshing: false,
      refreshSession: mockRefreshSession,
    });

    render(
      <AuthenticatedRoute
        activePath='/admin'
        forbiddenMessage='当前账号没有后台访问权限。'
        message='请先登录管理员账号后再进入后台。'
        requiredRole='admin'
      >
        <div>后台业务内容</div>
      </AuthenticatedRoute>,
    );

    expect(screen.getByText('权限不足')).toBeInTheDocument();
    expect(screen.getByText('当前账号没有后台访问权限。')).toBeInTheDocument();
    expect(screen.queryByText('后台业务内容')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: '前往登录' }),
    ).not.toBeInTheDocument();
  });

  it.each(['admin', 'owner'] as const)('%s 可以挂载管理员页面', (role) => {
    mockUseAuthSession.mockReturnValue({
      session: {
        status: 'authenticated',
        level: 1,
        profileId: 'profileAlice',
        avatarSeed: null,
        nickname: '爱丽丝',
        username: 'alice',
        role,
      },
      isRefreshing: false,
      refreshSession: mockRefreshSession,
    });

    render(
      <AuthenticatedRoute
        activePath='/admin'
        message='请先登录管理员账号后再进入后台。'
        requiredRole='admin'
      >
        <div>后台业务内容</div>
      </AuthenticatedRoute>,
    );

    expect(screen.getByText('后台业务内容')).toBeInTheDocument();
  });

  it('只在用户主动重试时显示重新验证状态', () => {
    mockUseAuthSession.mockReturnValue({
      session: { status: 'error' },
      isRefreshing: true,
      refreshSession: mockRefreshSession,
    });

    render(
      <AuthenticatedRoute activePath='/search' message='请先登录后再搜索'>
        <div>搜索业务内容</div>
      </AuthenticatedRoute>,
    );

    expect(screen.getByText('正在重新验证登录状态')).toBeInTheDocument();
    expect(screen.queryByText('搜索业务内容')).not.toBeInTheDocument();
  });

  it('会话检查失败时允许用户主动重试', () => {
    mockUseAuthSession.mockReturnValue({
      session: { status: 'error' },
      isRefreshing: false,
      refreshSession: mockRefreshSession,
    });

    render(
      <AuthenticatedRoute activePath='/search' message='请先登录后再搜索'>
        <div>搜索业务内容</div>
      </AuthenticatedRoute>,
    );

    fireEvent.click(screen.getByRole('button', { name: '重新验证' }));
    expect(mockRefreshSession).toHaveBeenCalledTimes(1);
  });
});

it('昵称未设置时先展示资料门禁，业务内容保持未挂载', () => {
  mockUseAuthSession.mockReturnValue({
    session: {
      status: 'authenticated',
      level: 1,
      username: 'private-login',
      role: 'user',
      profileId: 'profileAlice',
      avatarSeed: null,
      nickname: null,
    },
    isRefreshing: false,
    refreshSession: mockRefreshSession,
  });
  render(
    <AuthenticatedRoute activePath='/me' message='请登录'>
      <div>受保护业务</div>
    </AuthenticatedRoute>,
  );
  expect(screen.getByText('设置你的昵称')).toBeInTheDocument();
  expect(screen.queryByText('受保护业务')).not.toBeInTheDocument();
});
