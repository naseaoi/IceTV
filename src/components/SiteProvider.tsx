'use client';

import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { useAuthSession } from '@/components/AuthProvider';
import { clearSearchSnapshotCache } from '@/features/search/lib/searchSnapshotCache';
import { useVisibilityPolling } from '@/hooks/useVisibilityPolling';
import { watchDisplayLanguagePreference } from '@/lib/display-language';
import {
  type ServerConfigPayload,
  applyClientServerConfig,
  fetchClientServerConfig,
  invalidateClientServerConfig,
  SERVER_CONFIG_INVALIDATION_CHANNEL,
  SERVER_CONFIG_INVALIDATION_SOURCE,
  SERVER_CONFIG_UPDATED_EVENT,
} from '@/lib/runtime-config';
import {
  DEFAULT_SITE_FOOTER_TEXT,
  normalizeSiteFooterText,
} from '@/lib/site-footer';
import {
  DEFAULT_APPLE_TOUCH_ICON,
  DEFAULT_FAVICON,
  withSiteIconCacheBuster,
} from '@/lib/site-icon';
import { resolveSiteName } from '@/lib/site-name';

const SiteContext = createContext<{
  siteName: string;
  siteIcon?: string;
  announcement?: string;
  footerText: string;
}>({
  siteName: resolveSiteName(),
  siteIcon: '',
  announcement:
    '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。',
  footerText: DEFAULT_SITE_FOOTER_TEXT,
});

export const useSite = () => useContext(SiteContext);

function updateIconLink(selector: string, href: string) {
  const link = document.querySelector<HTMLLinkElement>(selector);
  if (link) {
    link.href = href;
  }
}

export function SiteProvider({
  children,
  siteName,
  serverSiteName = siteName,
  siteIcon,
  announcement,
  footerText,
}: {
  children: ReactNode;
  siteName: string;
  serverSiteName?: string;
  siteIcon?: string;
  announcement?: string;
  footerText?: string;
}) {
  useEffect(() => watchDisplayLanguagePreference(), []);
  const { session } = useAuthSession();
  const account =
    session.status === 'authenticated'
      ? `${session.username}:${session.role}`
      : '';
  const previousAccount = useRef(account);
  const pendingFresh = useRef(false);
  const refreshRef = useRef<() => void>(() => {});
  const defaultAnnouncement =
    announcement ||
    '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。';
  const defaultFooterText = normalizeSiteFooterText(footerText);
  const [siteState, setSiteState] = useState({
    siteName: resolveSiteName(siteName),
    siteIcon: siteIcon || '',
    announcement: defaultAnnouncement,
    footerText: defaultFooterText,
  });

  const router = useRouter();
  const pathname = usePathname();
  const lastMetadataRefreshAt = useRef<number | null>(null);
  const refreshMetadata = useCallback(() => {
    if (
      siteState.siteName === resolveSiteName(serverSiteName) ||
      document.visibilityState !== 'visible' ||
      pathname === '/play' ||
      pathname?.startsWith('/play/') ||
      pathname === '/live' ||
      pathname?.startsWith('/live/')
    )
      return;
    const now = Date.now();
    // refresh 返回 void；以服务端新快照确认，未确认时沿用可见性轮询限频重试。
    if (
      lastMetadataRefreshAt.current !== null &&
      now - lastMetadataRefreshAt.current < 60_000
    )
      return;
    lastMetadataRefreshAt.current = now;
    router.refresh();
  }, [pathname, router, serverSiteName, siteState.siteName]);

  useEffect(() => {
    refreshMetadata();
  }, [refreshMetadata]);

  useEffect(() => {
    let appliedData: ServerConfigPayload | undefined;
    const updateSite = (event: Event) => {
      const data = (event as CustomEvent<ServerConfigPayload>).detail;
      appliedData = data;
      const nextSiteName = resolveSiteName(data.SiteName);
      const nextSiteIcon = withSiteIconCacheBuster(
        data.SiteIcon || '',
        Date.now(),
      );
      const nextAnnouncement = data.Announcement || defaultAnnouncement;
      const nextFooterText = normalizeSiteFooterText(
        data.FooterText || defaultFooterText,
      );

      setSiteState({
        siteName: nextSiteName,
        siteIcon: nextSiteIcon,
        announcement: nextAnnouncement,
        footerText: nextFooterText,
      });

      updateIconLink("link[rel='icon']", nextSiteIcon || DEFAULT_FAVICON);
      updateIconLink(
        "link[rel='apple-touch-icon']",
        nextSiteIcon || DEFAULT_APPLE_TOUCH_ICON,
      );
    };
    window.addEventListener(SERVER_CONFIG_UPDATED_EVENT, updateSite);

    let cancelled = false;
    const refresh = (forceFresh = false) => {
      pendingFresh.current ||= forceFresh;
      if (document.visibilityState !== 'visible') return;
      const fresh = pendingFresh.current;
      pendingFresh.current = false;
      fetchClientServerConfig({ forceFresh: fresh })
        .then((data) => {
          if (!cancelled && data !== appliedData) applyClientServerConfig(data);
        })
        .catch(() => {
          if (!cancelled) window.__runtimeConfigReady = true;
        });
    };
    refreshRef.current = refresh;
    const accountChanged = previousAccount.current !== account;
    previousAccount.current = account;
    if (accountChanged) {
      invalidateClientServerConfig();
      if (!account) applyClientServerConfig({});
    }
    if (account || accountChanged) refresh();
    else window.__runtimeConfigReady = true;

    const channel =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(SERVER_CONFIG_INVALIDATION_CHANNEL)
        : null;
    if (channel)
      channel.onmessage = ({ data }) => {
        if (
          data?.type !== 'invalidate' ||
          data.source === SERVER_CONFIG_INVALIDATION_SOURCE
        )
          return;
        invalidateClientServerConfig();
        clearSearchSnapshotCache();
        refresh(true);
      };

    return () => {
      cancelled = true;
      channel?.close();
      window.removeEventListener(SERVER_CONFIG_UPDATED_EVENT, updateSite);
    };
  }, [account, defaultAnnouncement, defaultFooterText]);

  useVisibilityPolling({
    enabled: true,
    intervalMs: 60_000,
    minGapMs: 0,
    onPoll: () => {
      refreshRef.current();
      refreshMetadata();
    },
  });

  const value = useMemo(
    () => ({
      siteName: siteState.siteName,
      siteIcon: siteState.siteIcon,
      announcement: siteState.announcement,
      footerText: siteState.footerText,
    }),
    [siteState],
  );

  return <SiteContext.Provider value={value}>{children}</SiteContext.Provider>;
}
