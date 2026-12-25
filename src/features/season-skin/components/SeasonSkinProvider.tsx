'use client';

import { usePathname } from 'next/navigation';
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';

import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import type { SeasonSkinId } from '@/features/season-skin/lib/season-skin';
import {
  isSeasonSkinExcludedPath,
  writeSeasonSkinEnabled,
} from '@/features/season-skin/lib/season-skin-preference';

interface SeasonSkinContextValue {
  // 当前页面实际生效的皮肤
  skin: SeasonSkinId | null;
  // 站点正在提供皮肤，与用户是否关闭无关
  available: boolean;
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

const SeasonSkinContext = createContext<SeasonSkinContextValue>({
  skin: null,
  available: false,
  enabled: true,
  setEnabled: () => {},
});

export const useSeasonSkin = () => useContext(SeasonSkinContext);

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function SeasonSkinProvider({
  initialEnabled,
  children,
}: {
  initialEnabled: boolean;
  children: ReactNode;
}) {
  const { SEASON_SKIN: siteSkin } = useRuntimeConfig();
  const pathname = usePathname() ?? '/';
  const [enabled, setEnabledState] = useState(initialEnabled);
  const skin = enabled && !isSeasonSkinExcludedPath(pathname) ? siteSkin : null;

  // 弹窗挂在 body 下，色阶只能标在 html 上；首屏由服务端直出，这里跟随换页、开关与档期变化
  useIsomorphicLayoutEffect(() => {
    const root = document.documentElement;
    if (skin) root.dataset.skin = skin;
    else delete root.dataset.skin;
  });

  const setEnabled = useCallback((next: boolean) => {
    writeSeasonSkinEnabled(next);
    setEnabledState(next);
    // 关闭后本设备不再收到皮肤消息，未读数随之更新
    window.dispatchEvent(new Event('messagesUpdated'));
  }, []);

  const value = useMemo(
    () => ({ skin, available: siteSkin !== null, enabled, setEnabled }),
    [skin, siteSkin, enabled, setEnabled],
  );

  return (
    <SeasonSkinContext.Provider value={value}>
      {children}
    </SeasonSkinContext.Provider>
  );
}
