'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';

import { SeasonCorners } from '@/features/season-skin/components/SeasonDecor';

import { isChannelPath } from './channel-nav';
import MobileChannelHeader from './mobile/MobileChannelHeader';
import MobileBottomNav from './MobileBottomNav';
import TopNav from './TopNav';

export interface SiteChromeState {
  activePath: string;
  transparentTopNav: boolean;
}

interface PublishedChromeState extends SiteChromeState {
  pathname: string;
}

interface SiteChromeHost {
  publish: (state: PublishedChromeState) => void;
  retract: (state: PublishedChromeState) => void;
}

const SiteChromeContext = createContext<SiteChromeHost | null>(null);

// 自带全屏布局的页面不挂站点导航；它们若渲染 PageLayout（如登录提示），由 PageLayout 自行挂导航
export function isChromelessPath(pathname: string): boolean {
  return (
    pathname === '/login' ||
    pathname === '/warning' ||
    pathname.startsWith('/recap/') ||
    /^\/u\/[^/]+\/recap(\/|$)/.test(pathname)
  );
}

export function isPlayerRoute(activePath: string): boolean {
  return activePath === '/play' || activePath === '/live';
}

// 只有分类页靠查询参数区分频道（与 getDoubanActivePath 一致只取 type 与 c），其余路由忽略参数
function deriveActivePath(pathname: string, search: string): string {
  if (pathname.startsWith('/play/')) return '/play';
  if (pathname !== '/douban') return pathname;
  const params = new URLSearchParams(search);
  const channel = new URLSearchParams();
  const type = params.get('type');
  const categoryId = params.get('c');
  if (type) channel.set('type', type);
  if (categoryId) channel.set('c', categoryId);
  const query = channel.toString();
  return query ? `${pathname}?${query}` : pathname;
}

// 服务端首屏与页面上报前按地址推导；与各页面传给 PageLayout 的值保持一致，否则首屏导航状态会在水合后跳变
export function deriveSiteChromeState(
  pathname: string,
  search: string,
): SiteChromeState {
  return {
    activePath: deriveActivePath(pathname, search),
    transparentTopNav: pathname === '/' || /^\/lists\/[^/]+$/.test(pathname),
  };
}

export function SiteFrame({
  activePath,
  transparentTopNav,
  channelHeader,
  children,
}: SiteChromeState & { channelHeader: boolean; children: ReactNode }) {
  return (
    <div className='min-h-screen w-full'>
      <SeasonCorners />
      {channelHeader && (
        <MobileChannelHeader
          activePath={activePath}
          transparentAtTop={transparentTopNav}
        />
      )}

      <div className='flex min-h-screen w-full'>
        {/* 播放页正文带 data-player-main，整列锁定一屏高 */}
        <div className='flex min-w-0 flex-1 flex-col has-[>[data-player-main]]:h-dvh has-[>[data-player-main]]:min-h-0'>
          <TopNav
            activePath={activePath}
            transparentAtTop={transparentTopNav}
          />
          {children}
        </div>
      </div>

      {!isPlayerRoute(activePath) && (
        <div className='md:hidden'>
          <MobileBottomNav />
        </div>
      )}
    </div>
  );
}

// 站点导航常驻在根布局，换页时不随页面卸载重挂
export function SiteChromeHostProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '/';
  const search = useSearchParams()?.toString() ?? '';
  const [published, setPublished] = useState<PublishedChromeState | null>(null);

  const publish = useCallback((next: PublishedChromeState) => {
    setPublished((current) =>
      current &&
      current.pathname === next.pathname &&
      current.activePath === next.activePath &&
      current.transparentTopNav === next.transparentTopNav
        ? current
        : next,
    );
  }, []);
  const retract = useCallback((state: PublishedChromeState) => {
    setPublished((current) => (current === state ? null : current));
  }, []);
  const host = useMemo(() => ({ publish, retract }), [publish, retract]);

  if (isChromelessPath(pathname)) return children;

  const state =
    published?.pathname === pathname
      ? published
      : deriveSiteChromeState(pathname, search);

  return (
    <SiteChromeContext.Provider value={host}>
      <SiteFrame
        activePath={state.activePath}
        transparentTopNav={state.transparentTopNav}
        channelHeader={isChannelPath(state.activePath)}
      >
        {children}
      </SiteFrame>
    </SiteChromeContext.Provider>
  );
}

// 页面把导航所需的状态交给常驻导航；返回 false 表示没有常驻导航，调用方需自行渲染 SiteFrame
export function usePublishSiteChrome(state: SiteChromeState): boolean {
  const host = useContext(SiteChromeContext);
  const pathname = usePathname() ?? '/';
  const { activePath, transparentTopNav } = state;

  useLayoutEffect(() => {
    if (!host) return;
    const entry = { pathname, activePath, transparentTopNav };
    host.publish(entry);
    return () => host.retract(entry);
  }, [host, pathname, activePath, transparentTopNav]);

  return host !== null;
}
