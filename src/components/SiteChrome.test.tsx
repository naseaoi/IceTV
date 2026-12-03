import { render, screen } from '@testing-library/react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

import PageLayout from '@/components/PageLayout';
import {
  deriveSiteChromeState,
  SiteChromeHostProvider,
} from '@/components/SiteChrome';

jest.mock('next/navigation', () => ({
  usePathname: jest.fn(),
  useSearchParams: jest.fn(),
}));

const topNavMounts = jest.fn();

jest.mock('@/components/TopNav', () => ({
  __esModule: true,
  default: function MockTopNav({
    activePath,
    transparentAtTop,
  }: {
    activePath: string;
    transparentAtTop?: boolean;
  }) {
    useEffect(() => {
      topNavMounts();
    }, []);
    return (
      <nav
        data-testid='top-nav'
        data-active-path={activePath}
        data-transparent={String(Boolean(transparentAtTop))}
      />
    );
  },
}));

jest.mock('@/components/mobile/MobileChannelHeader', () => ({
  __esModule: true,
  default: () => <div data-testid='channel-header' />,
}));

jest.mock('@/components/MobileBottomNav', () => ({
  __esModule: true,
  default: () => <div data-testid='bottom-nav' />,
}));

jest.mock('@/components/MobileHeader', () => ({
  __esModule: true,
  default: ({ title }: { title?: string }) => (
    <div data-testid='mobile-header'>{title}</div>
  ),
}));

jest.mock('@/components/ScrollToTopButton', () => ({
  ScrollToTopButton: () => null,
}));

jest.mock('@/components/SiteFooter', () => ({
  SiteFooter: () => null,
}));

jest.mock('@/components/BackButton', () => ({
  BackButton: () => null,
}));

const mockUsePathname = usePathname as jest.MockedFunction<typeof usePathname>;
const mockUseSearchParams = useSearchParams as jest.MockedFunction<
  typeof useSearchParams
>;

function setLocation(pathname: string, search = '') {
  mockUsePathname.mockReturnValue(pathname);
  mockUseSearchParams.mockReturnValue(
    new URLSearchParams(search) as unknown as ReturnType<
      typeof useSearchParams
    >,
  );
}

describe('SiteChrome', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setLocation('/');
  });

  it('换页时常驻导航不重新挂载，页面内不再渲染第二套导航', () => {
    const { rerender } = render(
      <SiteChromeHostProvider>
        <PageLayout transparentTopNav>首页</PageLayout>
      </SiteChromeHostProvider>,
    );
    expect(screen.getAllByTestId('top-nav')).toHaveLength(1);

    setLocation('/settings');
    rerender(
      <SiteChromeHostProvider>
        <PageLayout activePath='/settings'>设置</PageLayout>
      </SiteChromeHostProvider>,
    );

    expect(screen.getAllByTestId('top-nav')).toHaveLength(1);
    expect(screen.getByTestId('top-nav')).toHaveAttribute(
      'data-active-path',
      '/settings',
    );
    expect(topNavMounts).toHaveBeenCalledTimes(1);
  });

  it('页面上报的状态覆盖按地址推导的默认值', () => {
    render(
      <SiteChromeHostProvider>
        <PageLayout transparentTopNav={false}>首页</PageLayout>
      </SiteChromeHostProvider>,
    );

    expect(screen.getByTestId('top-nav')).toHaveAttribute(
      'data-transparent',
      'false',
    );
  });

  it('全屏页面不挂常驻导航，其中的 PageLayout 自行渲染导航', () => {
    setLocation('/recap/2026');
    render(
      <SiteChromeHostProvider>
        <div data-testid='recap'>年度报告</div>
      </SiteChromeHostProvider>,
    );
    expect(screen.queryByTestId('top-nav')).not.toBeInTheDocument();

    render(<PageLayout activePath='/me'>登录提示</PageLayout>);
    expect(screen.getAllByTestId('top-nav')).toHaveLength(1);
    expect(screen.getByTestId('bottom-nav')).toBeInTheDocument();
  });

  it('首屏推导与各页面传给 PageLayout 的导航状态一致', () => {
    expect(deriveSiteChromeState('/', '')).toEqual({
      activePath: '/',
      transparentTopNav: true,
    });
    expect(deriveSiteChromeState('/douban', 'type=tv&c=x')).toEqual({
      activePath: '/douban?type=tv&c=x',
      transparentTopNav: false,
    });
    expect(deriveSiteChromeState('/douban', 'type=tv&sort=hot')).toEqual({
      activePath: '/douban?type=tv',
      transparentTopNav: false,
    });
    expect(deriveSiteChromeState('/play/src/1', '').activePath).toBe('/play');
    expect(deriveSiteChromeState('/play', 'title=a&year=2026').activePath).toBe(
      '/play',
    );
    expect(deriveSiteChromeState('/live', 'channel=1').activePath).toBe(
      '/live',
    );
    expect(deriveSiteChromeState('/lists/abc', '').transparentTopNav).toBe(
      true,
    );
    expect(deriveSiteChromeState('/lists', '').transparentTopNav).toBe(false);
  });
});
