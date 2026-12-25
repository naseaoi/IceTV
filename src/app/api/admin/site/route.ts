import { NextRequest, NextResponse } from 'next/server';

import { normalizeSeasonSkinMode } from '@/features/season-skin/lib/season-skin';
import { isGuardFailure, requireAdmin } from '@/lib/api-auth';
import { configConflictResponse } from '@/lib/api-config-error';
import { getConfig, invalidateConfigCache, saveConfig } from '@/lib/config';
import {
  normalizeSiteDoubanImageProxyType,
  normalizeSiteDoubanProxyType,
} from '@/lib/douban-options';
import {
  commitStagedSiteIcon,
  hasStagedSiteIcon,
  removeSiteIcon,
} from '@/lib/site-icon-storage.server';
import { normalizeSourceCoverProxyMode } from '@/lib/source-cover-proxy';
import { validateTmdbApiKey } from '@/lib/tmdb.server';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const guardResult = await requireAdmin(request);
    if (isGuardFailure(guardResult)) return guardResult.response;

    const body = await request.json();

    const {
      SiteName,
      SiteIcon,
      Announcement,
      FooterText,
      EnableLiveEntry,
      LiveAccess,
      DefaultAggregateSearch,
      EnableOptimization,
      AutoSwitchSource,
      UpstreamProxyPoolSegments,
      EnableDanmaku,
      EnableUserDanmaku,
      EnableSourceBrowse,
      SeasonSkinMode,
      EnableWatchParty,
      EnableDownload,
      EnableProxyDownload,
      SearchDownstreamMaxPage,
      SiteInterfaceCacheTime,
      DoubanProxyType,
      DoubanImageProxyType,
      SourceCoverProxyMode,
      DisableYellowFilter,
      FluidSearch,
      SiteIconStagingToken,
      RemoveSiteIcon,
      TmdbApiKey,
      ClearTmdbApiKey,
    } = body as {
      SiteName: string;
      SiteIcon: string;
      Announcement: string;
      FooterText: string;
      EnableLiveEntry: boolean;
      LiveAccess?: 'all' | 'groups';
      DefaultAggregateSearch: boolean;
      EnableOptimization: boolean;
      AutoSwitchSource?: boolean;
      UpstreamProxyPoolSegments?: boolean;
      EnableDanmaku?: boolean;
      EnableUserDanmaku?: boolean;
      EnableSourceBrowse?: boolean;
      SeasonSkinMode?: unknown;
      EnableWatchParty?: boolean;
      EnableDownload?: boolean;
      EnableProxyDownload?: boolean;
      SearchDownstreamMaxPage: number;
      SiteInterfaceCacheTime: number;
      DoubanProxyType: string;
      DoubanImageProxyType: string;
      SourceCoverProxyMode?: string;
      DisableYellowFilter: boolean;
      FluidSearch: boolean;
      SiteIconStagingToken?: string;
      RemoveSiteIcon?: boolean;
      TmdbApiKey?: string;
      ClearTmdbApiKey?: boolean;
    };

    // 参数校验
    if (
      typeof SiteName !== 'string' ||
      typeof SiteIcon !== 'string' ||
      typeof Announcement !== 'string' ||
      typeof FooterText !== 'string' ||
      typeof EnableLiveEntry !== 'boolean' ||
      typeof DefaultAggregateSearch !== 'boolean' ||
      typeof EnableOptimization !== 'boolean' ||
      (AutoSwitchSource !== undefined &&
        typeof AutoSwitchSource !== 'boolean') ||
      (UpstreamProxyPoolSegments !== undefined &&
        typeof UpstreamProxyPoolSegments !== 'boolean') ||
      (EnableDanmaku !== undefined && typeof EnableDanmaku !== 'boolean') ||
      (EnableSourceBrowse !== undefined &&
        typeof EnableSourceBrowse !== 'boolean') ||
      (EnableWatchParty !== undefined &&
        typeof EnableWatchParty !== 'boolean') ||
      (EnableDownload !== undefined && typeof EnableDownload !== 'boolean') ||
      (EnableProxyDownload !== undefined &&
        typeof EnableProxyDownload !== 'boolean') ||
      (EnableUserDanmaku !== undefined &&
        typeof EnableUserDanmaku !== 'boolean') ||
      typeof SearchDownstreamMaxPage !== 'number' ||
      typeof SiteInterfaceCacheTime !== 'number' ||
      typeof DoubanProxyType !== 'string' ||
      typeof DoubanImageProxyType !== 'string' ||
      (SourceCoverProxyMode !== undefined &&
        typeof SourceCoverProxyMode !== 'string') ||
      typeof DisableYellowFilter !== 'boolean' ||
      typeof FluidSearch !== 'boolean' ||
      (SiteIconStagingToken !== undefined &&
        typeof SiteIconStagingToken !== 'string') ||
      (RemoveSiteIcon !== undefined && typeof RemoveSiteIcon !== 'boolean')
    ) {
      return NextResponse.json({ error: '参数格式错误' }, { status: 400 });
    }

    if (
      LiveAccess !== undefined &&
      LiveAccess !== 'all' &&
      LiveAccess !== 'groups'
    ) {
      return NextResponse.json({ error: '直播权限范围无效' }, { status: 400 });
    }

    if (SiteIconStagingToken && RemoveSiteIcon) {
      return NextResponse.json({ error: '站点图标操作冲突' }, { status: 400 });
    }

    if (
      SiteIconStagingToken &&
      (!SiteIcon.startsWith('/api/admin/site-icon') ||
        !hasStagedSiteIcon(SiteIconStagingToken))
    ) {
      return NextResponse.json(
        { error: '暂存的站点图标不存在' },
        { status: 400 },
      );
    }

    if (DoubanProxyType === 'custom' || DoubanImageProxyType === 'custom') {
      return NextResponse.json(
        { error: '站点配置不支持自定义代理，请在本地设置中配置' },
        { status: 400 },
      );
    }

    if (
      SeasonSkinMode !== undefined &&
      normalizeSeasonSkinMode(SeasonSkinMode) !== SeasonSkinMode
    ) {
      return NextResponse.json({ error: '节日皮肤设置无效' }, { status: 400 });
    }

    if (
      SourceCoverProxyMode !== undefined &&
      normalizeSourceCoverProxyMode(SourceCoverProxyMode) !==
        SourceCoverProxyMode
    ) {
      return NextResponse.json(
        { error: '源站封面加载模式无效' },
        { status: 400 },
      );
    }

    if (
      (TmdbApiKey !== undefined && typeof TmdbApiKey !== 'string') ||
      (ClearTmdbApiKey !== undefined && typeof ClearTmdbApiKey !== 'boolean')
    ) {
      return NextResponse.json({ error: '参数格式错误' }, { status: 400 });
    }
    const tmdbKey = TmdbApiKey?.trim() || '';
    if (tmdbKey.length > 512 || /[\s\p{Cc}]/u.test(tmdbKey)) {
      return NextResponse.json({ error: 'TMDB 密钥格式错误' }, { status: 400 });
    }
    if (ClearTmdbApiKey && tmdbKey) {
      return NextResponse.json({ error: 'TMDB 密钥操作冲突' }, { status: 400 });
    }
    if (tmdbKey && !(await validateTmdbApiKey(tmdbKey))) {
      return NextResponse.json({ error: 'TMDB 密钥无效' }, { status: 400 });
    }

    invalidateConfigCache();
    const adminConfig = await getConfig();

    // 更新缓存中的站点设置
    adminConfig.SiteConfig = {
      ...adminConfig.SiteConfig,
      TmdbApiKey: ClearTmdbApiKey
        ? ''
        : tmdbKey || adminConfig.SiteConfig.TmdbApiKey,
      SiteName,
      SiteIcon:
        typeof SiteIcon === 'string'
          ? SiteIcon
          : adminConfig.SiteConfig.SiteIcon || '',
      Announcement,
      FooterText,
      EnableLiveEntry,
      LiveAccess: LiveAccess ?? adminConfig.SiteConfig.LiveAccess,
      DefaultAggregateSearch,
      EnableOptimization,
      AutoSwitchSource:
        AutoSwitchSource ?? adminConfig.SiteConfig.AutoSwitchSource,
      UpstreamProxyPoolSegments:
        UpstreamProxyPoolSegments ??
        adminConfig.SiteConfig.UpstreamProxyPoolSegments,
      EnableDanmaku: EnableDanmaku ?? adminConfig.SiteConfig.EnableDanmaku,
      SeasonSkinMode: normalizeSeasonSkinMode(
        SeasonSkinMode ?? adminConfig.SiteConfig.SeasonSkinMode,
      ),
      EnableSourceBrowse:
        EnableSourceBrowse ?? adminConfig.SiteConfig.EnableSourceBrowse,
      EnableWatchParty:
        EnableWatchParty ?? adminConfig.SiteConfig.EnableWatchParty,
      EnableDownload: EnableDownload ?? adminConfig.SiteConfig.EnableDownload,
      EnableProxyDownload:
        EnableProxyDownload ?? adminConfig.SiteConfig.EnableProxyDownload,
      EnableUserDanmaku:
        EnableUserDanmaku ?? adminConfig.SiteConfig.EnableUserDanmaku,
      SearchDownstreamMaxPage,
      SiteInterfaceCacheTime,
      DoubanProxyType: normalizeSiteDoubanProxyType(DoubanProxyType),
      DoubanImageProxyType:
        normalizeSiteDoubanImageProxyType(DoubanImageProxyType),
      SourceCoverProxyMode: normalizeSourceCoverProxyMode(
        SourceCoverProxyMode ?? adminConfig.SiteConfig.SourceCoverProxyMode,
      ),
      DisableYellowFilter,
      FluidSearch,
    };

    // 写入数据库
    await saveConfig(adminConfig);

    if (SiteIconStagingToken) {
      commitStagedSiteIcon(SiteIconStagingToken);
    } else if (RemoveSiteIcon) {
      removeSiteIcon();
    }

    return NextResponse.json(
      { ok: true },
      {
        headers: {
          'Cache-Control': 'no-store', // 不缓存结果
        },
      },
    );
  } catch (error) {
    const conflict = configConflictResponse(error);
    if (conflict) return conflict;
    console.error('更新站点配置失败:', error);
    return NextResponse.json({ error: '更新站点配置失败' }, { status: 500 });
  }
}
