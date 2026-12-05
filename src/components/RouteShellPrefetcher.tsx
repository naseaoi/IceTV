'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { useAuthSession } from '@/components/AuthProvider';

// 外壳缓存按 staleTimes.static（默认 5 分钟）在取回时定好到期时间，未过期时再预取不会延期，
// 只是一次内存命中、不发请求。因此短周期检查，过期后至多空档一个周期就补回
const RECHECK_INTERVAL_MS = 30_000;
const IDLE_TIMEOUT_MS = 3_000;

type IdleWindow = Window & {
  requestIdleCallback?: (
    callback: () => void,
    options?: { timeout: number },
  ) => number;
  cancelIdleCallback?: (handle: number) => void;
};

function prefersSaveData() {
  return Boolean(
    (navigator as Navigator & { connection?: { saveData?: boolean } })
      .connection?.saveData,
  );
}

// 常用入口的目标路由预取到 loading 外壳：慢网下点击当帧就提交导航并显示骨架，
// 页面数据与代码随后到达。外壳只有几 KB，弱网同样预取，只尊重省流量设置
export function RouteShellPrefetcher() {
  const router = useRouter();
  const { session } = useAuthSession();
  const authenticated = session.status === 'authenticated';

  useEffect(() => {
    const routes = authenticated ? ['/play', '/douban'] : ['/douban'];
    const idleWindow = window as IdleWindow;

    const prefetch = () => {
      if (document.visibilityState !== 'visible' || prefersSaveData()) return;
      routes.forEach((route) => router.prefetch(route));
    };

    const idleHandle = idleWindow.requestIdleCallback?.(prefetch, {
      timeout: IDLE_TIMEOUT_MS,
    });
    const fallbackTimer =
      idleHandle === undefined ? window.setTimeout(prefetch, 1_000) : null;
    const interval = window.setInterval(prefetch, RECHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', prefetch);

    return () => {
      if (idleHandle !== undefined) idleWindow.cancelIdleCallback?.(idleHandle);
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', prefetch);
    };
  }, [authenticated, router]);

  return null;
}
