import type { SeasonSkinMode } from '@/features/season-skin/lib/season-skin';
import type { SourceProxyMode } from '@/lib/proxy-modes';
export interface SiteConfig {
  SiteName: string;
  SiteIcon: string; // 站点图标 URL（外部链接或 /api/admin/site-icon 本地路径）
  Announcement: string;
  FooterText: string;
  EnableLiveEntry: boolean;
  LiveAccess: 'all' | 'groups';
  DefaultAggregateSearch: boolean;
  EnableOptimization: boolean;
  AutoSwitchSource: boolean;
  UpstreamProxyPoolSegments: boolean;
  UpstreamProxyPoolConfigured?: boolean;
  EnableDanmaku: boolean;
  EnableUserDanmaku: boolean;
  EnableSourceBrowse: boolean;
  SeasonSkinMode: SeasonSkinMode;
  EnableWatchParty: boolean;
  EnableDownload: boolean;
  EnableProxyDownload: boolean;
  DanmakuEpisodeLimit: number;
  DanmakuRequestTimeoutSeconds: number;
  SearchDownstreamMaxPage: number;
  SiteInterfaceCacheTime: number;
  VodPageTimeoutSeconds: number;
  VodFragmentTimeoutSeconds: number;
  SearchRequestTimeoutSeconds: number;
  SourceFailureCooldownSeconds: number;
  SourceCoverProxyMode: 'auto' | 'browser' | 'server';
  LivePrecheckTimeoutSeconds: number;
  ProxyRequestTimeoutSeconds: number;
  ImageProxyTimeoutSeconds: number;
  UpstreamSearchConcurrency: number;
  DoubanProxyType: string;
  DoubanImageProxyType: string;
  DisableYellowFilter: boolean;
  FluidSearch: boolean;
  // 后台响应恒为空字符串，密钥只写不读
  TmdbApiKey?: string;
  TmdbKeySource?: 'admin' | 'env' | 'none';
}

// 视频源数据类型
export interface DataSource {
  name: string;
  key: string;
  api: string;
  detail?: string;
  disabled?: boolean;
  from: 'config' | 'custom';
  proxyMode?: SourceProxyMode;
  adminOnly?: boolean;
  browseDisabled?: boolean;
  nsfw?: boolean;
}

// 直播源数据类型
export interface LiveDataSource {
  name: string;
  key: string;
  url: string;
  ua?: string;
  epg?: string;
  channelNumber?: number;
  disabled?: boolean;
  from: 'config' | 'custom';
}

// 自定义分类数据类型
export interface CustomCategory {
  name?: string;
  type: 'movie' | 'tv' | 'source';
  query: string;
  channel?: boolean;
  disabled?: boolean;
  from: 'config' | 'custom';
}
