import { act, render, screen, waitFor } from '@testing-library/react';

import { SiteProvider, useSite } from '@/components/SiteProvider';
import { getAuthInfoFromBrowserCookie } from '@/lib/auth.client';
import {
  applyClientServerConfig,
  invalidateClientServerConfig,
  SERVER_CONFIG_INVALIDATION_SOURCE,
  syncClientConfigAfterSave,
} from '@/lib/runtime-config';

jest.mock('@/components/AuthProvider', () => ({
  useAuthSession: () => {
    const auth = getAuthInfoFromBrowserCookie();
    return {
      session: auth
        ? { status: 'authenticated', ...auth }
        : { status: 'guest' },
    };
  },
}));

jest.mock('@/lib/auth.client', () => ({
  getAuthInfoFromBrowserCookie: jest.fn(),
}));

const mockRefresh = jest.fn();
const mockRouter = { refresh: mockRefresh };
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  usePathname: () => window.location.pathname,
}));

const mockGetAuthInfo = getAuthInfoFromBrowserCookie as jest.Mock;
const originalFetch = global.fetch;
const mockFetch = jest.fn();

const baseProps = {
  siteName: 'IceTV',
  siteIcon: '',
  announcement: '公告',
  footerText: '页脚',
};

function SiteDetails() {
  const site = useSite();
  return <output>{JSON.stringify(site)}</output>;
}

function respond(data: Record<string, unknown>) {
  return { ok: true, json: async () => data };
}

describe('SiteProvider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState(null, '', '/');
    invalidateClientServerConfig();
    global.fetch = mockFetch;
    window.__runtimeConfigReady = false;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete window.RUNTIME_CONFIG;
    delete window.__runtimeConfigReady;
    document.head
      .querySelectorAll('link[data-test-icon]')
      .forEach((link) => link.remove());
  });

  it('同名与非名称字段更新只更新共享状态', () => {
    mockGetAuthInfo.mockReturnValue(null);
    render(
      <SiteProvider {...baseProps}>
        <SiteDetails />
      </SiteProvider>,
    );
    act(() =>
      applyClientServerConfig({ SiteName: 'IceTV', Announcement: '新公告' }),
    );
    expect(screen.getByRole('status')).toHaveTextContent('新公告');
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it('改名刷新一次，服务端确认后停止，迟到旧快照保留客户端名称', async () => {
    mockGetAuthInfo.mockReturnValue(null);
    mockFetch.mockResolvedValue(respond({ SiteName: '新站点' }));
    const view = render(
      <SiteProvider {...baseProps} serverSiteName='IceTV'>
        <SiteDetails />
      </SiteProvider>,
    );
    act(() => applyClientServerConfig({ SiteName: '新站点' }));
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    act(() =>
      applyClientServerConfig({ SiteName: '新站点', SiteIcon: '/icon.png' }),
    );
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    view.rerender(
      <SiteProvider {...baseProps} siteName='新站点' serverSiteName='新站点'>
        <SiteDetails />
      </SiteProvider>,
    );
    act(() => window.dispatchEvent(new Event('focus')));
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    view.rerender(
      <SiteProvider {...baseProps} serverSiteName='IceTV'>
        <SiteDetails />
      </SiteProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('新站点');
    await act(async () => {});
  });

  it.each(['环境默认站点', ''])(
    '清空自定义站点名后回退到环境默认名（%s），服务端确认后停止刷新',
    async (environmentName) => {
      const originalName = process.env.NEXT_PUBLIC_SITE_NAME;
      process.env.NEXT_PUBLIC_SITE_NAME = environmentName;
      jest.useFakeTimers();
      try {
        mockGetAuthInfo.mockReturnValue(null);
        mockFetch.mockResolvedValue(respond({ SiteName: '' }));
        const defaultName = environmentName || 'IceTV';
        const view = render(
          <SiteProvider
            {...baseProps}
            siteName='自定义 A'
            serverSiteName='自定义 A'
          >
            <SiteDetails />
          </SiteProvider>,
        );
        expect(screen.getByRole('status')).toHaveTextContent('自定义 A');
        expect(mockRefresh).not.toHaveBeenCalled();

        act(() => applyClientServerConfig({ SiteName: '' }));
        expect(
          JSON.parse(screen.getByRole('status').textContent || '{}').siteName,
        ).toBe(defaultName);
        expect(mockRefresh).toHaveBeenCalledTimes(1);

        view.rerender(
          <SiteProvider
            {...baseProps}
            siteName={defaultName}
            serverSiteName={defaultName}
          >
            <SiteDetails />
          </SiteProvider>,
        );
        await act(async () => {
          jest.advanceTimersByTime(120_000);
          window.dispatchEvent(new Event('focus'));
        });
        expect(mockRefresh).toHaveBeenCalledTimes(1);
        expect(
          JSON.parse(screen.getByRole('status').textContent || '{}').siteName,
        ).toBe(defaultName);
        view.unmount();
      } finally {
        jest.useRealTimers();
        if (originalName === undefined)
          delete process.env.NEXT_PUBLIC_SITE_NAME;
        else process.env.NEXT_PUBLIC_SITE_NAME = originalName;
      }
    },
  );

  it.each(['/play', '/play/source/id', '/live', '/live/channel'])(
    '%s 延后刷新，离开媒体路由时补做',
    (path) => {
      mockGetAuthInfo.mockReturnValue(null);
      window.history.replaceState(null, '', path);
      const view = render(
        <SiteProvider {...baseProps}>
          <SiteDetails />
        </SiteProvider>,
      );
      act(() => applyClientServerConfig({ SiteName: '新站点' }));
      expect(mockRefresh).not.toHaveBeenCalled();
      window.history.replaceState(null, '', '/settings');
      view.rerender(
        <SiteProvider {...baseProps}>
          <SiteDetails />
        </SiteProvider>,
      );
      expect(mockRefresh).toHaveBeenCalledTimes(1);
    },
  );

  it('隐藏时延后 metadata 刷新，恢复可见时补做', async () => {
    mockGetAuthInfo.mockReturnValue(null);
    mockFetch.mockResolvedValue(respond({ SiteName: '新站点' }));
    const visibility = jest
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden');
    try {
      render(
        <SiteProvider {...baseProps}>
          <SiteDetails />
        </SiteProvider>,
      );
      act(() => applyClientServerConfig({ SiteName: '新站点' }));
      expect(mockRefresh).not.toHaveBeenCalled();
      visibility.mockReturnValue('visible');
      await act(async () =>
        document.dispatchEvent(new Event('visibilitychange')),
      );
      expect(mockRefresh).toHaveBeenCalledTimes(1);
    } finally {
      visibility.mockRestore();
    }
  });

  it('未确认每分钟最多重试一次，确认后持续轮询也不刷新', async () => {
    jest.useFakeTimers();
    try {
      mockGetAuthInfo.mockReturnValue(null);
      mockFetch.mockResolvedValue(respond({ SiteName: '新站点' }));
      const view = render(
        <SiteProvider {...baseProps}>
          <SiteDetails />
        </SiteProvider>,
      );
      act(() => applyClientServerConfig({ SiteName: '新站点' }));
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      await act(async () => {
        jest.advanceTimersByTime(59_999);
        window.dispatchEvent(new Event('focus'));
      });
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      await act(async () => jest.advanceTimersByTime(1));
      expect(mockRefresh).toHaveBeenCalledTimes(2);
      view.rerender(
        <SiteProvider {...baseProps} serverSiteName='新站点'>
          <SiteDetails />
        </SiteProvider>,
      );
      await act(async () => jest.advanceTimersByTime(120_000));
      expect(mockRefresh).toHaveBeenCalledTimes(2);
      view.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it('未确认刷新期间卸载后，计时器与可见性事件停止刷新', async () => {
    jest.useFakeTimers();
    try {
      mockGetAuthInfo.mockReturnValue(null);
      const view = render(
        <SiteProvider {...baseProps}>
          <SiteDetails />
        </SiteProvider>,
      );
      act(() => applyClientServerConfig({ SiteName: '待确认站点' }));
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      view.unmount();

      await act(async () => {
        jest.advanceTimersByTime(120_000);
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('游客直接使用根布局注入的运行时配置', async () => {
    mockGetAuthInfo.mockReturnValue(null);

    render(
      <SiteProvider {...baseProps}>
        <SiteDetails />
      </SiteProvider>,
    );

    await waitFor(() => expect(window.__runtimeConfigReady).toBe(true));
    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('IceTV');
  });

  it('登录用户挂载与保存后通过同一更新路径同步站点信息', async () => {
    mockGetAuthInfo.mockReturnValue({ username: 'alice', role: 'owner' });
    mockFetch.mockResolvedValueOnce(respond({ SiteName: '初始站点' }));
    for (const rel of ['icon', 'apple-touch-icon']) {
      const link = document.createElement('link');
      link.rel = rel;
      link.dataset.testIcon = '';
      document.head.appendChild(link);
    }
    render(
      <SiteProvider {...baseProps}>
        <SiteDetails />
      </SiteProvider>,
    );
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('初始站点'),
    );

    mockFetch.mockResolvedValueOnce(
      respond({
        SiteName: '新站点',
        SiteIcon: '/api/site-icon',
        Announcement: '新公告',
        FooterText: '新页脚',
        EnableLiveEntry: true,
      }),
    );
    await act(async () => {
      await syncClientConfigAfterSave();
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toHaveTextContent('新站点');
    expect(screen.getByRole('status')).toHaveTextContent('新公告');
    expect(screen.getByRole('status')).toHaveTextContent('新页脚');
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    for (const rel of ['icon', 'apple-touch-icon']) {
      expect(
        document.querySelector<HTMLLinkElement>(`link[rel='${rel}']`)?.href,
      ).toContain('/api/site-icon');
    }
    expect(window.RUNTIME_CONFIG?.ENABLE_LIVE_ENTRY).toBe(true);

    mockFetch.mockResolvedValueOnce(
      respond({ SiteName: '新站点', SiteIcon: '', Announcement: '' }),
    );
    await act(async () => {
      await syncClientConfigAfterSave();
    });
    expect(
      JSON.parse(screen.getByRole('status').textContent || '{}').announcement,
    ).toBe(baseProps.announcement);
    expect(
      document.querySelector<HTMLLinkElement>("link[rel='icon']")?.href,
    ).toContain('/favicon.ico');
  });

  it('可见页在五分钟内复用成功结果，过期自动刷新', async () => {
    jest.useFakeTimers();
    try {
      mockGetAuthInfo.mockReturnValue({ username: 'alice', role: 'owner' });
      mockFetch.mockResolvedValue(respond({ SiteName: '初始站点' }));
      const view = render(
        <SiteProvider {...baseProps}>
          <SiteDetails />
        </SiteProvider>,
      );
      await act(async () => {});
      expect(mockFetch).toHaveBeenCalledTimes(1);
      await act(async () => {
        jest.advanceTimersByTime(240_000);
        window.dispatchEvent(new Event('focus'));
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      mockFetch.mockResolvedValue(respond({ SiteName: '远程保存' }));
      await act(async () => {
        jest.advanceTimersByTime(60_000);
      });
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('status')).toHaveTextContent('远程保存');
      view.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it('收到跨标签失效通知立即刷新，隐藏时等恢复可见', async () => {
    const original = global.BroadcastChannel;
    let receive!: (event: { data: { type: string; source?: number } }) => void;
    const close = jest.fn();
    Object.defineProperty(global, 'BroadcastChannel', {
      configurable: true,
      value: class {
        set onmessage(callback: typeof receive) {
          receive = callback;
        }
        close = close;
      },
    });
    try {
      mockGetAuthInfo.mockReturnValue({ username: 'alice', role: 'owner' });
      mockFetch.mockResolvedValue(respond({ SiteName: '初始站点' }));
      const view = render(
        <SiteProvider {...baseProps}>
          <SiteDetails />
        </SiteProvider>,
      );
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent('初始站点'),
      );
      await act(async () =>
        receive({
          data: {
            type: 'invalidate',
            source: SERVER_CONFIG_INVALIDATION_SOURCE,
          },
        }),
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const visible = jest
        .spyOn(document, 'visibilityState', 'get')
        .mockReturnValue('hidden');
      await act(async () => receive({ data: { type: 'invalidate' } }));
      expect(mockFetch).toHaveBeenCalledTimes(1);
      visible.mockReturnValue('visible');
      mockFetch.mockResolvedValue(respond({ SiteName: '其他标签保存' }));
      await act(async () =>
        document.dispatchEvent(new Event('visibilitychange')),
      );
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('status')).toHaveTextContent('其他标签保存');
      expect(mockFetch).toHaveBeenLastCalledWith('/api/server-config?fresh=1', {
        method: 'GET',
        cache: 'no-store',
      });
      view.unmount();
      expect(close).toHaveBeenCalled();
      visible.mockRestore();
    } finally {
      Object.defineProperty(global, 'BroadcastChannel', {
        configurable: true,
        value: original,
      });
    }
  });

  it('隐藏期强制失效后切换账号，丢弃旧响应并在可见时为新身份强制读取', async () => {
    const original = global.BroadcastChannel;
    let receive!: (event: { data: { type: string } }) => void;
    Object.defineProperty(global, 'BroadcastChannel', {
      configurable: true,
      value: class {
        set onmessage(callback: typeof receive) {
          receive = callback;
        }
        close = jest.fn();
      },
    });
    const visibility = jest
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');
    try {
      mockGetAuthInfo.mockReturnValue({ username: 'alice', role: 'owner' });
      let resolveOld!: (response: ReturnType<typeof respond>) => void;
      mockFetch.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      );
      const view = render(
        <SiteProvider {...baseProps}>
          <SiteDetails />
        </SiteProvider>,
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
      visibility.mockReturnValue('hidden');
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
        receive({ data: { type: 'invalidate' } });
      });
      mockGetAuthInfo.mockReturnValue({ username: 'bob', role: 'user' });
      view.rerender(
        <SiteProvider {...baseProps}>
          <SiteDetails />
        </SiteProvider>,
      );
      await act(async () => {
        resolveOld(respond({ SiteName: '旧身份站点', EnableLiveEntry: true }));
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('status')).toHaveTextContent('IceTV');
      expect(window.RUNTIME_CONFIG).toBeUndefined();
      expect(window.__runtimeConfigReady).toBe(false);
      expect(mockRefresh).not.toHaveBeenCalled();

      mockFetch.mockResolvedValueOnce(
        respond({ SiteName: '新身份站点', EnableLiveEntry: false }),
      );
      visibility.mockReturnValue('visible');
      await act(async () =>
        document.dispatchEvent(new Event('visibilitychange')),
      );
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch).toHaveBeenLastCalledWith('/api/server-config?fresh=1', {
        method: 'GET',
        cache: 'no-store',
      });
      expect(screen.getByRole('status')).toHaveTextContent('新身份站点');
      expect(window.RUNTIME_CONFIG?.ENABLE_LIVE_ENTRY).toBe(false);
      expect(window.__runtimeConfigReady).toBe(true);
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      await act(async () => window.dispatchEvent(new Event('focus')));
      expect(mockFetch).toHaveBeenCalledTimes(2);
      view.unmount();
    } finally {
      visibility.mockRestore();
      Object.defineProperty(global, 'BroadcastChannel', {
        configurable: true,
        value: original,
      });
    }
  });

  it('退出账号立即清除私有运行配置并重新读取游客配置', async () => {
    mockGetAuthInfo.mockReturnValue({ username: 'alice', role: 'owner' });
    mockFetch.mockResolvedValueOnce(respond({ EnableLiveEntry: true }));
    const view = render(
      <SiteProvider {...baseProps}>
        <SiteDetails />
      </SiteProvider>,
    );
    await waitFor(() =>
      expect(window.RUNTIME_CONFIG?.ENABLE_LIVE_ENTRY).toBe(true),
    );
    mockGetAuthInfo.mockReturnValue(null);
    mockFetch.mockResolvedValueOnce(respond({ EnableLiveEntry: false }));
    view.rerender(
      <SiteProvider {...baseProps}>
        <SiteDetails />
      </SiteProvider>,
    );
    expect(window.RUNTIME_CONFIG?.ENABLE_LIVE_ENTRY).toBe(false);
    await act(async () => {});
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
