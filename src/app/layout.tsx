import './globals.css';
import '@/features/season-skin/season-skin.css';

import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { cookies } from 'next/headers';
import Script from 'next/script';
import { cache } from 'react';

import { AuthProvider } from '@/components/AuthProvider';
import { CardInteractionProvider } from '@/components/CardInteractionProvider';
import { ClientErrorReporter } from '@/components/ClientErrorReporter';
import { LinuxDoBindNotifier } from '@/components/LinuxDoBindNotifier';
import { MessageCenterProvider } from '@/components/messages/MessageCenterProvider';
import { PageScrollRestorer } from '@/components/PageScrollRestorer';
import ReleaseNotifier from '@/components/ReleaseNotifier';
import { RouteShellPrefetcher } from '@/components/RouteShellPrefetcher';
import { RuntimeConfigProvider } from '@/components/RuntimeConfigProvider';
import { SiteChromeHostProvider } from '@/components/SiteChrome';
import { SiteProvider } from '@/components/SiteProvider';
import { SkeletonSweepSync } from '@/components/SkeletonSweepSync';
import { SWRegister } from '@/components/SWRegister';
import { ThemeProvider } from '@/components/ThemeProvider';
import ToastViewport from '@/components/ToastViewport';
import { AdminAlertsProvider } from '@/features/admin/components/AdminAlertsProvider';
import { ListPickerProvider } from '@/features/lists/components/ListPickerProvider';
import { SeasonClickBurst } from '@/features/season-skin/components/SeasonClickBurst';
import { SeasonSkinProvider } from '@/features/season-skin/components/SeasonSkinProvider';
import {
  buildSeasonSkinInitScript,
  isSeasonSkinDisabled,
  SEASON_SKIN_COOKIE,
} from '@/features/season-skin/lib/season-skin-preference';
import { WatchRecordProvider } from '@/features/watch-record/WatchRecordProvider';
import { getServerAuthSession } from '@/lib/auth-session.server';
import {
  getAvailableApiSites,
  getConfigForRead,
  getPublicConfig,
} from '@/lib/config';
import { toDisplayText } from '@/lib/display-text';
import { DISPLAY_CONVERTER_SRC } from '@/lib/display-text/asset.generated';
import { getRequestDisplayLanguage } from '@/lib/display-text/server';
import { canUserWatchLive } from '@/lib/live-access.server';
import { serializeForInlineScript } from '@/lib/script-serialization';
import { DEFAULT_SITE_FOOTER_TEXT } from '@/lib/site-footer';
import { DEFAULT_APPLE_TOUCH_ICON, DEFAULT_FAVICON } from '@/lib/site-icon';
import { resolveSiteName } from '@/lib/site-name';
import { getSourceBrowseConfig } from '@/lib/source-browse-config.server';
import { filterPublicCustomCategories } from '@/lib/source-category';
import { getStorageType } from '@/lib/storage-type';
import { buildThemeInitScript, DEFAULT_THEME } from '@/lib/theme-preference';
import { CURRENT_UPDATE_BRANCH } from '@/lib/version';

// 不用 next/font/google：构建时联网下载，Google 偶发异常会让构建失败。年度报告的细字重也取自这里
const inter = localFont({
  src: './fonts/inter-latin-wght.woff2',
  weight: '200 800',
  display: 'swap',
  fallback: [
    'system-ui',
    '-apple-system',
    'PingFang SC',
    'Microsoft YaHei',
    'Hiragino Sans GB',
    'Noto Sans SC',
    'sans-serif',
  ],
});

const storageType = getStorageType();
const siteIcon = process.env.NEXT_PUBLIC_SITE_ICON || '';
const announcement =
  process.env.ANNOUNCEMENT ||
  '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。';
const footerText = DEFAULT_SITE_FOOTER_TEXT;

const getLayoutConfig = cache(getConfigForRead);

export async function generateMetadata(): Promise<Metadata> {
  const config = await getLayoutConfig();
  const name = toDisplayText(resolveSiteName(config.SiteConfig.SiteName));
  return {
    title: { default: name, template: `%s - ${name}` },
    description: toDisplayText('影视聚合'),
    manifest: '/manifest.json',
  };
}

export const viewport: Viewport = {
  viewportFit: 'cover',
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const displayLanguage = getRequestDisplayLanguage();
  const sessionPromise = getServerAuthSession(cookieStore.get('auth')?.value);
  const configPromise = getLayoutConfig();
  const liveAccessPromise = Promise.all([sessionPromise, configPromise]).then(
    ([session, config]) =>
      canUserWatchLive(
        session.status === 'authenticated' ? session.username : undefined,
        config,
      ),
  );
  const sourceAccessPromise = Promise.all([sessionPromise, configPromise]).then(
    async ([session, config]) =>
      new Set(
        (
          await getAvailableApiSites(
            session.status === 'authenticated' ? session.username : null,
            config,
          )
        ).map((site) => site.key),
      ),
  );
  const [initialAuthSession, publicConfig, enableLiveEntry, accessibleSources] =
    await Promise.all([
      sessionPromise,
      configPromise.then(getPublicConfig),
      liveAccessPromise,
      sourceAccessPromise,
    ]);
  const customCategories = filterPublicCustomCategories(
    publicConfig.CustomCategories,
    accessibleSources,
    initialAuthSession.status !== 'authenticated',
  );
  const initialSiteName = resolveSiteName(publicConfig.SiteName);
  const initialSiteIcon = publicConfig.SiteIcon || siteIcon;
  const initialAnnouncement = publicConfig.Announcement || announcement;
  const initialFooterText = publicConfig.FooterText || footerText;
  const browse = getSourceBrowseConfig(
    await configPromise,
    accessibleSources,
    initialAuthSession.status === 'authenticated',
  );
  const runtimeConfig = {
    SOURCE_BROWSE: browse.SourceBrowse,
    SOURCE_BROWSE_AVAILABLE: browse.SourceBrowseAvailable,
    ENABLE_WATCH_PARTY: browse.EnableWatchParty,
    ENABLE_DOWNLOAD: browse.EnableDownload,
    ENABLE_PROXY_DOWNLOAD: browse.EnableProxyDownload,
    STORAGE_TYPE: storageType,
    PASSWORD_REGISTER: publicConfig.PasswordRegister,
    LINUXDO_LOGIN: publicConfig.LinuxDoLogin,
    REQUIRE_INVITE_CODE: publicConfig.RequireInviteCode,
    UPDATE_REPOS: process.env.NEXT_PUBLIC_UPDATE_REPOS || 'naseaoi/IceTV',
    UPDATE_BRANCH: CURRENT_UPDATE_BRANCH,
    DOUBAN_PROXY_TYPE: publicConfig.DoubanProxyType,
    DOUBAN_PROXY: process.env.NEXT_PUBLIC_DOUBAN_PROXY || '',
    DOUBAN_IMAGE_PROXY_TYPE: publicConfig.DoubanImageProxyType,
    DOUBAN_IMAGE_PROXY: process.env.NEXT_PUBLIC_DOUBAN_IMAGE_PROXY || '',
    ENABLE_LIVE_ENTRY: enableLiveEntry,
    DEFAULT_AGGREGATE_SEARCH: publicConfig.DefaultAggregateSearch,
    ENABLE_OPTIMIZATION: publicConfig.EnableOptimization,
    AUTO_SWITCH_SOURCE: publicConfig.AutoSwitchSource,
    ENABLE_DANMAKU: publicConfig.EnableDanmaku,
    ENABLE_USER_DANMAKU: publicConfig.EnableUserDanmaku,
    CUSTOM_CATEGORIES: customCategories,
    FLUID_SEARCH: publicConfig.FluidSearch,
    VOD_PAGE_TIMEOUT_SECONDS: publicConfig.VodPageTimeoutSeconds,
    VOD_FRAGMENT_TIMEOUT_SECONDS: publicConfig.VodFragmentTimeoutSeconds,
    IMAGE_PROXY_TIMEOUT_SECONDS: publicConfig.ImageProxyTimeoutSeconds,
    SOURCE_COVER_PROXY_MODE: publicConfig.SourceCoverProxyMode,
    SEASON_SKIN: publicConfig.SeasonSkin,
  };
  const seasonSkinEnabled = !isSeasonSkinDisabled(
    cookieStore.get(SEASON_SKIN_COOKIE)?.value,
  );
  const seasonSkin = seasonSkinEnabled ? publicConfig.SeasonSkin : null;
  const serializedRuntimeConfig = serializeForInlineScript(runtimeConfig);
  const runtimeConfigReadyForGuest = initialAuthSession.status === 'guest';

  return (
    <html
      lang={displayLanguage}
      className={DEFAULT_THEME}
      data-skin={seasonSkin ?? undefined}
      suppressHydrationWarning
    >
      <head>
        {displayLanguage !== 'zh-CN' && (
          <Script
            src={DISPLAY_CONVERTER_SRC[displayLanguage]}
            strategy='beforeInteractive'
          />
        )}
        <script
          dangerouslySetInnerHTML={{
            __html: buildThemeInitScript(),
          }}
        />
        {seasonSkin && (
          <script
            dangerouslySetInnerHTML={{ __html: buildSeasonSkinInitScript() }}
          />
        )}
        <link
          rel='apple-touch-icon'
          href={initialSiteIcon || DEFAULT_APPLE_TOUCH_ICON}
        />
        <link rel='icon' href={initialSiteIcon || DEFAULT_FAVICON} />
        <script
          dangerouslySetInnerHTML={{
            __html: `window.RUNTIME_CONFIG = ${serializedRuntimeConfig}; window.__runtimeConfigReady = ${runtimeConfigReadyForGuest ? 'true' : 'false'};`,
          }}
        />
      </head>
      <body
        className={`${inter.className} min-h-screen bg-white text-gray-900 dark:bg-gray-950 dark:text-gray-200`}
      >
        <ThemeProvider disableTransitionOnChange>
          <RuntimeConfigProvider initialConfig={runtimeConfig}>
            <AuthProvider initialSession={initialAuthSession}>
              <SiteProvider
                siteName={initialSiteName}
                serverSiteName={initialSiteName}
                siteIcon={initialSiteIcon}
                announcement={initialAnnouncement}
                footerText={initialFooterText}
              >
                <AdminAlertsProvider>
                  <MessageCenterProvider>
                    <CardInteractionProvider>
                      <WatchRecordProvider>
                        <ListPickerProvider>
                          <SeasonSkinProvider
                            initialEnabled={seasonSkinEnabled}
                          >
                            <SiteChromeHostProvider>
                              {children}
                            </SiteChromeHostProvider>
                            <SeasonClickBurst />
                          </SeasonSkinProvider>
                        </ListPickerProvider>
                      </WatchRecordProvider>
                      <PageScrollRestorer />
                      <RouteShellPrefetcher />
                      <ClientErrorReporter />
                      <SkeletonSweepSync />
                      <ToastViewport />
                      <LinuxDoBindNotifier />
                      <ReleaseNotifier />
                      <SWRegister />
                    </CardInteractionProvider>
                  </MessageCenterProvider>
                </AdminAlertsProvider>
              </SiteProvider>
            </AuthProvider>
          </RuntimeConfigProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
