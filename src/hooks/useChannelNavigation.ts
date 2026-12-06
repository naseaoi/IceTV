'use client';

import { useRouter } from 'next/navigation';
import type { MouseEvent } from 'react';
import { useCallback } from 'react';

import { LIVE_ROUTE } from '@/components/channel-nav';
import { useIntentPrefetch } from '@/hooks/useIntentPrefetch';
import {
  getCurrentNavigationPath,
  withReturnTo,
} from '@/lib/navigation-return';

const DOUBAN_ROUTE = '/douban';

function isInDoubanSwitch(href: string) {
  return (
    href.startsWith(`${DOUBAN_ROUTE}?`) &&
    window.location.pathname === DOUBAN_ROUTE
  );
}

// 直播页带上来源地址，退出直播时回到进入前的页面
export function useChannelNavigation() {
  const router = useRouter();
  const prefetchIntent = useIntentPrefetch();

  const prefetchRoute = useCallback(
    (href: string) => {
      if (href === LIVE_ROUTE || isInDoubanSwitch(href)) return;
      prefetchIntent(href);
    },
    [prefetchIntent],
  );

  const handleNavClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>, href: string) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }

      // 分类页之间只差查询参数，列表数据由客户端按参数拉取；
      // 直接改地址不等服务端往返，慢网下点击当帧就切到新分类的骨架
      if (isInDoubanSwitch(href)) {
        event.preventDefault();
        if (`${DOUBAN_ROUTE}${window.location.search}` === href) return;
        window.history.pushState(null, '', href);
        return;
      }

      if (href !== LIVE_ROUTE) return;

      const returnTo = getCurrentNavigationPath();
      if (returnTo.startsWith(LIVE_ROUTE)) return;

      event.preventDefault();
      router.push(withReturnTo(href, returnTo));
    },
    [router],
  );

  return { prefetchRoute, handleNavClick };
}
