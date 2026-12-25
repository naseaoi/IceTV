import type { SeasonSkinMode } from '@/features/season-skin/lib/season-skin';
import type { TrafficSettings } from '@/lib/host-traffic';
import type { SourceProxyMode } from '@/lib/proxy-modes';

export interface AdminConfig {
  // 仅后台响应与旧数据迁移；运行时配置由 configSelfCheck 剥离。
  ConfigSubscribtion: {
    URL: string;
    AutoUpdate: boolean;
    LastCheck: string;
  };
  // 订阅原文的真相源是 config_subscription。
  ConfigFile: string;
  SiteConfig: {
    SiteName: string;
    TmdbApiKey?: string;
    // 仅后台响应：当前有效 TMDB 密钥来源，配置规范化时剥离
    TmdbKeySource?: 'admin' | 'env' | 'none';
    SiteIcon: string;
    Announcement: string;
    FooterText: string;
    EnableLiveEntry: boolean;
    LiveAccess?: 'all' | 'groups';
    DefaultAggregateSearch: boolean;
    EnableOptimization: boolean;
    AutoSwitchSource: boolean;
    SearchDownstreamMaxPage: number;
    SiteInterfaceCacheTime: number;
    VodPageTimeoutSeconds: number;
    VodFragmentTimeoutSeconds: number;
    SearchRequestTimeoutSeconds: number;
    SourceFailureCooldownSeconds: number;
    SourceCoverProxyMode?: 'auto' | 'browser' | 'server';
    LivePrecheckTimeoutSeconds: number;
    ProxyRequestTimeoutSeconds: number;
    ImageProxyTimeoutSeconds: number;
    UpstreamSearchConcurrency: number;
    DoubanProxyType: string;
    DoubanImageProxyType: string;
    DisableYellowFilter: boolean;
    FluidSearch: boolean;
    EnableDanmaku: boolean;
    EnableUserDanmaku: boolean;
    EnableSourceBrowse: boolean;
    SeasonSkinMode?: SeasonSkinMode;
    EnableWatchParty: boolean;
    EnableDownload: boolean;
    EnableProxyDownload: boolean;
    DanmakuEpisodeLimit: number;
    DanmakuRequestTimeoutSeconds: number;
    UpstreamProxyPoolSegments?: boolean;
    // 仅后台响应：服务端是否配置了 UPSTREAM_PROXY_POOL
    UpstreamProxyPoolConfigured?: boolean;
    // 仅后台响应：公告条数，供骨架按实际行数占位
    AnnouncementCount?: number;
  };
  UserConfig: {
    TotalUsers?: number;
    Users?: {
      username: string;
      role: 'user' | 'admin' | 'owner';
      banned?: boolean;
      enabledApis?: string[];
      tags?: string[];
    }[];
    OpenRegister?: boolean;
    RegisterChannels?: RegisterChannels;
    RequireInviteCode?: boolean;
    // 仅在 RequireInviteCode 开启时生效，用 isInviteCodeRequired() 判断
    InviteCodeChannels?: RegisterChannels;
    LinuxDo?: LinuxDoLoginSettings;
    LinuxDoConfigured?: boolean;
    DefaultUserGroup?: string;
    inviteCodeCount?: number;
    activeInviteCodeCount?: number;
    InviteCodes?: {
      code: string;
      createdAt: number;
      expiresAt: number;
      createdBy: string;
      maxUses?: number;
      usedCount?: number;
    }[];
    Tags?: {
      name: string;
      enabledApis: string[];
      allowLive?: boolean;
    }[];
  };
  SourceConfig: {
    key: string;
    name: string;
    api: string;
    detail?: string;
    from: 'config' | 'custom';
    disabled?: boolean;
    proxyMode?: SourceProxyMode;
    // 仅站长与管理员可见，普通用户的搜索、详情与播放都不提供该源
    adminOnly?: boolean;
    browseDisabled?: boolean;
    nsfw?: boolean;
  }[];
  CustomCategories: {
    name?: string;
    type: 'movie' | 'tv' | 'source';
    channel?: boolean;
    query: string;
    from: 'config' | 'custom';
    disabled?: boolean;
  }[];
  LiveConfig?: {
    key: string;
    name: string;
    url: string;
    ua?: string;
    epg?: string;
    from: 'config' | 'custom';
    // 仅后台响应与旧数据迁移，真相源是 live_source_state。
    channelNumber?: number;
    disabled?: boolean;
  }[];
  TrafficConfig?: TrafficSettings;
}

export interface AdminConfigResult {
  Role: 'owner' | 'admin';
  Config: AdminConfig;
}

export type LinuxDoTrustLevel = 0 | 1 | 2 | 3 | 4;

export interface LinuxDoLoginSettings {
  Enabled: boolean;
  MinTrustLevel: LinuxDoTrustLevel;
  ClientId: string;
  // 仅存储层持有；后台配置接口响应恒为空字符串
  ClientSecret: string;
  // 空串表示按请求推导
  RedirectUri: string;
}

export interface RegisterChannels {
  Password: boolean;
  LinuxDo: boolean;
}
