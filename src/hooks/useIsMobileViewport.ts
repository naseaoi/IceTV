'use client';

import { useCallback, useSyncExternalStore } from 'react';

export const MOBILE_QUERY = '(max-width: 767px)';

const getServerSnapshot = () => null;

export function useViewportQuery(query: string): boolean | null {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const mediaQuery = window.matchMedia(query);
      mediaQuery.addEventListener('change', onChange);
      return () => mediaQuery.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    getServerSnapshot,
  );
}

// 服务端与水合阶段返回 null（视口未知），需要两套布局都渲染时由 CSS 断点兜底
export function useIsMobileViewport(): boolean | null {
  return useViewportQuery(MOBILE_QUERY);
}
