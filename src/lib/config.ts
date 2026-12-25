import 'server-only';

import {
  DEFAULT_SEASON_SKIN_MODE,
  normalizeSeasonSkinMode,
  resolveSeasonSkin,
} from '@/features/season-skin/lib/season-skin';
import { isCatalogFavoriteSource } from '@/lib/catalog-favorites';
import { type ConfigStateUpdate, stripConfigState } from '@/lib/config-state';
import { db } from '@/lib/db';
import { PUBLIC_DOUBAN_IMAGE_PROXY_TYPES } from '@/lib/douban-image-url';
import {
  normalizeSiteDoubanImageProxyType,
  normalizeSiteDoubanProxyType,
} from '@/lib/douban-options';
import {
  type DoubanImageProxyType,
  DEFAULT_DOUBAN_IMAGE_PROXY_TYPE,
  DEFAULT_DOUBAN_PROXY_TYPE,
} from '@/lib/douban-source';
import { getOwnerUsername } from '@/lib/env.server';
import { normalizeTrafficSettings } from '@/lib/host-traffic';
import { isLinuxDoLoginEnabled } from '@/lib/linuxdo-config.server';
import { isInviteCodeRequired } from '@/lib/register-channels';
import {
  DEFAULT_RUNTIME_PARAMS,
  normalizeRuntimeParams,
} from '@/lib/runtime-params';
import {
  DEFAULT_SITE_FOOTER_TEXT,
  normalizeSiteFooterText,
} from '@/lib/site-footer';
import { resolveSourceAccessRule } from '@/lib/source-access';
import { parseSourceCategoryQuery } from '@/lib/source-category';
import {
  DEFAULT_SOURCE_COVER_PROXY_MODE,
  normalizeSourceCoverProxyMode,
} from '@/lib/source-cover-proxy';
import {
  type SourceProxyMode,
  DEFAULT_SOURCE_PROXY_MODE,
} from '@/lib/source-proxy-mode';
import type { UserAccess } from '@/lib/user-access';
import { normalizeUsername } from '@/lib/username';
import { isAdultSourceBlocked } from '@/lib/yellow';
import { AdminConfig } from '@/types/admin';

export interface ApiSite {
  key: string;
  api: string;
  name: string;
  detail?: string;
  nsfw?: boolean;
}

interface LiveCfg {
  name: string;
  url: string;
  ua?: string;
  epg?: string; // 节目单
  disabled?: boolean;
}

interface ConfigFileStruct {
  cache_time?: number;
  api_site?: {
    [key: string]: Omit<ApiSite, 'key'> & {
      disabled?: boolean;
      proxy_mode?: SourceProxyMode;
      admin_only?: boolean;
      browse_disabled?: boolean;
    };
  };
  custom_category?: {
    name?: string;
    type: 'movie' | 'tv' | 'source';
    channel?: boolean;
    query: string;
    disabled?: boolean;
  }[];
  lives?: {
    [key: string]: LiveCfg;
  };
}

export const API_CONFIG = {
  search: {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
  },
  detail: {
    path: '?ac=videolist&ids=',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
  },
};

let cachedConfig: AdminConfig;
let cachedConfigVersion = '';
let cachedConfigLoadedAt = 0;
let inflightConfigLoad: Promise<AdminConfig> | null = null;
let configCacheGeneration = 0;
const DEFAULT_CONFIG_CACHE_TTL_MS = 60_000;
const PUBLIC_DOUBAN_PROXY_TYPES = new Set([
  'auto',
  'direct',
  'cors-proxy-zwei',
  'cmliussss-cdn-tencent',
  'cmliussss-cdn-ali',
  'cors-anywhere',
]);
const configVersionByObject = new WeakMap<AdminConfig, string>();

export function getPublicDoubanProxyType(
  proxyType: string | undefined,
): string {
  return proxyType && PUBLIC_DOUBAN_PROXY_TYPES.has(proxyType)
    ? proxyType
    : DEFAULT_DOUBAN_PROXY_TYPE;
}

export function getPublicDoubanImageProxyType(
  proxyType: string | undefined,
): string {
  return proxyType &&
    PUBLIC_DOUBAN_IMAGE_PROXY_TYPES.has(proxyType as DoubanImageProxyType)
    ? proxyType
    : DEFAULT_DOUBAN_IMAGE_PROXY_TYPE;
}

export class ConfigFileValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigFileValidationError';
  }
}

function validateConfigFileStates(file: ConfigFileStruct): void {
  const validateBooleans = (entry: object, path: string, fields: string[]) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ConfigFileValidationError(`${path} 必须为对象`);
    }
    const values = entry as Record<string, unknown>;
    for (const field of fields) {
      if (values[field] !== undefined && typeof values[field] !== 'boolean') {
        throw new ConfigFileValidationError(`${path}.${field} 必须为布尔值`);
      }
    }
  };
  for (const [key, site] of Object.entries(file.api_site || {})) {
    const path = `api_site.${key}`;
    validateBooleans(site, path, [
      'disabled',
      'admin_only',
      'browse_disabled',
      'nsfw',
    ]);
    if (
      site.proxy_mode !== undefined &&
      site.proxy_mode !== 'browser' &&
      site.proxy_mode !== 'server' &&
      site.proxy_mode !== 'relay' &&
      site.proxy_mode !== 'auto'
    ) {
      throw new ConfigFileValidationError(
        `${path}.proxy_mode 必须为 browser、server、relay 或 auto`,
      );
    }
  }
  for (const [key, live] of Object.entries(file.lives || {})) {
    validateBooleans(live, `lives.${key}`, ['disabled']);
  }
  for (const [index, category] of (file.custom_category || []).entries()) {
    validateBooleans(category, `custom_category[${index}]`, [
      'disabled',
      'channel',
    ]);
    if (
      !['movie', 'tv', 'source'].includes(category.type) ||
      typeof category.query !== 'string' ||
      (category.type === 'source' && !parseSourceCategoryQuery(category.query))
    ) {
      throw new ConfigFileValidationError(
        `custom_category[${index}] 分类参数格式错误`,
      );
    }
  }
}

// Map 保留原槽位并在末尾追加新项；只用文件顺序填充文件条目的槽位。
function orderConfigFileEntries<T>(
  entries: Map<string, T>,
  fileKeys: Set<string>,
  fileFirst: boolean,
): T[] {
  const ordered = Array.from(fileKeys, (key) => entries.get(key)!);
  let index = 0;
  return Array.from(entries, ([key, value]) =>
    fileFirst && fileKeys.has(key) ? ordered[index++] : value,
  );
}

// 默认用于订阅更新；手动保存显式选择文件优先。
export function refineConfig(
  adminConfig: AdminConfig,
  configFile: string,
  options: { mode?: 'local-first' | 'file-first' } = {},
): AdminConfig {
  let fileConfig: ConfigFileStruct;
  try {
    fileConfig = JSON.parse(configFile) as ConfigFileStruct;
  } catch (e) {
    console.warn('解析配置文件失败:', e);
    fileConfig = {} as ConfigFileStruct;
  }

  validateConfigFileStates(fileConfig);
  const fileFirst = options.mode === 'file-first';

  // 合并文件中的源信息
  const apiSitesFromFile = Object.entries(fileConfig.api_site || []);
  const currentApiSites = new Map(
    (adminConfig.SourceConfig || []).map((s) => [s.key, s]),
  );

  apiSitesFromFile.forEach(([key, site]) => {
    if (isCatalogFavoriteSource(key))
      throw new Error('目录收藏标识不能用于播放源');
    const existingSource = currentApiSites.get(key);
    if (existingSource) {
      // 本地显式标记优先，订阅只补齐尚未设置的标记。
      if (existingSource.nsfw === undefined && site.nsfw !== undefined) {
        existingSource.nsfw = site.nsfw;
      }
      if (fileFirst) {
        if (site.disabled !== undefined)
          existingSource.disabled = site.disabled;
        if (site.proxy_mode !== undefined)
          existingSource.proxyMode = site.proxy_mode;
        if (site.admin_only !== undefined)
          existingSource.adminOnly = site.admin_only;
        if (site.browse_disabled !== undefined)
          existingSource.browseDisabled = site.browse_disabled;
      }
      existingSource.name = site.name;
      existingSource.api = site.api;
      existingSource.detail = site.detail;
      existingSource.from = 'config';
    } else {
      // 如果不存在，创建新条目
      currentApiSites.set(key, {
        key,
        name: site.name,
        api: site.api,
        detail: site.detail,
        ...(site.nsfw !== undefined ? { nsfw: site.nsfw } : {}),
        from: 'config',
        disabled: site.disabled ?? false,
        proxyMode: site.proxy_mode ?? DEFAULT_SOURCE_PROXY_MODE,
        adminOnly: site.admin_only ?? false,
        browseDisabled: site.browse_disabled ?? false,
      });
    }
  });

  // 检查现有源是否在 fileConfig.api_site 中，如果不在则标记为 custom
  const apiSitesFromFileKey = new Set(apiSitesFromFile.map(([key]) => key));
  currentApiSites.forEach((source) => {
    if (!apiSitesFromFileKey.has(source.key)) {
      source.from = 'custom';
    }
  });

  // 将 Map 转换回数组
  adminConfig.SourceConfig = orderConfigFileEntries(
    currentApiSites,
    apiSitesFromFileKey,
    fileFirst,
  );

  // 覆盖 CustomCategories
  const customCategoriesFromFile = fileConfig.custom_category || [];
  const currentCustomCategories = new Map(
    (adminConfig.CustomCategories || []).map((c) => [
      JSON.stringify([c.query, c.type]),
      c,
    ]),
  );

  customCategoriesFromFile.forEach((category) => {
    const key = JSON.stringify([category.query, category.type]);
    const existedCategory = currentCustomCategories.get(key);
    if (existedCategory) {
      if (fileFirst && category.disabled !== undefined) {
        existedCategory.disabled = category.disabled;
      }
      if (fileFirst && category.channel !== undefined) {
        existedCategory.channel = category.channel;
      }
      existedCategory.channel ??= false;
      existedCategory.name = category.name;
      existedCategory.query = category.query;
      existedCategory.type = category.type;
      existedCategory.from = 'config';
    } else {
      currentCustomCategories.set(key, {
        name: category.name,
        type: category.type,
        query: category.query,
        from: 'config',
        disabled: category.disabled ?? false,
        channel: category.channel ?? false,
      });
    }
  });

  // 检查现有 CustomCategories 是否在 fileConfig.custom_category 中，如果不在则标记为 custom
  const customCategoriesFromFileKeys = new Set(
    customCategoriesFromFile.map((c) => JSON.stringify([c.query, c.type])),
  );
  currentCustomCategories.forEach((category) => {
    if (
      !customCategoriesFromFileKeys.has(
        JSON.stringify([category.query, category.type]),
      )
    ) {
      category.from = 'custom';
    }
  });

  // 将 Map 转换回数组
  adminConfig.CustomCategories = orderConfigFileEntries(
    currentCustomCategories,
    customCategoriesFromFileKeys,
    fileFirst,
  );

  const livesFromFile = Object.entries(fileConfig.lives || []);
  const currentLives = new Map(
    (adminConfig.LiveConfig || []).map((l) => [l.key, l]),
  );
  livesFromFile.forEach(([key, site]) => {
    const existingLive = currentLives.get(key);
    if (existingLive) {
      if (fileFirst && site.disabled !== undefined) {
        existingLive.disabled = site.disabled;
      }
      existingLive.from = 'config';
      existingLive.name = site.name;
      existingLive.url = site.url;
      existingLive.ua = site.ua;
      existingLive.epg = site.epg;
    } else {
      // 如果不存在，创建新条目
      currentLives.set(key, {
        key,
        name: site.name,
        url: site.url,
        ua: site.ua,
        epg: site.epg,
        from: 'config',
        disabled: site.disabled ?? false,
      });
    }
  });

  // 检查现有 LiveConfig 是否在 fileConfig.lives 中，如果不在则标记为 custom
  const livesFromFileKeys = new Set(livesFromFile.map(([key]) => key));
  currentLives.forEach((live) => {
    if (!livesFromFileKeys.has(live.key)) {
      live.from = 'custom';
    }
  });

  // 将 Map 转换回数组
  adminConfig.LiveConfig = orderConfigFileEntries(
    currentLives,
    livesFromFileKeys,
    fileFirst,
  );

  return stripConfigState(adminConfig);
}

async function getInitConfig(
  configFile: string,
  subConfig: {
    URL: string;
    AutoUpdate: boolean;
    LastCheck: string;
  } = {
    URL: '',
    AutoUpdate: false,
    LastCheck: '',
  },
): Promise<AdminConfig> {
  let cfgFile: ConfigFileStruct = {};
  if (configFile.trim()) {
    try {
      cfgFile = JSON.parse(configFile) as ConfigFileStruct;
    } catch (e) {
      console.warn(
        '解析初始配置文件失败：配置重置使用的 config_subscription.config_file 不是有效 JSON，沿用默认配置',
        { contentLength: configFile.length },
        e,
      );
    }
  }
  validateConfigFileStates(cfgFile);
  const adminConfig: AdminConfig = {
    ConfigFile: configFile,
    ConfigSubscribtion: subConfig,
    SiteConfig: {
      SiteName: process.env.NEXT_PUBLIC_SITE_NAME || 'IceTV',
      SiteIcon: '',
      Announcement:
        process.env.ANNOUNCEMENT ||
        '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。',
      FooterText: DEFAULT_SITE_FOOTER_TEXT,
      EnableLiveEntry: false,
      LiveAccess: 'all',
      DefaultAggregateSearch: true,
      EnableOptimization: true,
      AutoSwitchSource: true,
      EnableDanmaku: false,
      EnableUserDanmaku: false,
      EnableSourceBrowse: true,
      SeasonSkinMode: DEFAULT_SEASON_SKIN_MODE,
      EnableWatchParty: false,
      EnableDownload: false,
      EnableProxyDownload: false,
      ...normalizeRuntimeParams({
        ...DEFAULT_RUNTIME_PARAMS,
        SiteInterfaceCacheTime: cfgFile.cache_time || 7200,
      }),
      DoubanProxyType:
        process.env.NEXT_PUBLIC_DOUBAN_PROXY_TYPE || DEFAULT_DOUBAN_PROXY_TYPE,
      DoubanImageProxyType:
        process.env.NEXT_PUBLIC_DOUBAN_IMAGE_PROXY_TYPE ||
        DEFAULT_DOUBAN_IMAGE_PROXY_TYPE,
      SourceCoverProxyMode: normalizeSourceCoverProxyMode(
        process.env.NEXT_PUBLIC_SOURCE_COVER_PROXY_MODE,
      ),
      DisableYellowFilter:
        process.env.NEXT_PUBLIC_DISABLE_YELLOW_FILTER === 'true',
      FluidSearch: process.env.NEXT_PUBLIC_FLUID_SEARCH !== 'false',
    },
    UserConfig: {
      OpenRegister: false,
      RegisterChannels: { Password: true, LinuxDo: true },
      LinuxDo: {
        Enabled: false,
        MinTrustLevel: 1,
        ClientId: '',
        ClientSecret: '',
        RedirectUri: '',
      },
    },
    SourceConfig: [],
    CustomCategories: [],
    LiveConfig: [],
  };

  // 从配置文件中补充源信息
  Object.entries(cfgFile.api_site || []).forEach(([key, site]) => {
    adminConfig.SourceConfig.push({
      key: key,
      name: site.name,
      api: site.api,
      detail: site.detail,
      ...(site.nsfw !== undefined ? { nsfw: site.nsfw } : {}),
      from: 'config',
      disabled: site.disabled ?? false,
      proxyMode: site.proxy_mode ?? DEFAULT_SOURCE_PROXY_MODE,
      adminOnly: site.admin_only ?? false,
      browseDisabled: site.browse_disabled ?? false,
    });
  });

  // 从配置文件中补充自定义分类信息
  cfgFile.custom_category?.forEach((category) => {
    adminConfig.CustomCategories.push({
      name: category.name || category.query,
      type: category.type,
      query: category.query,
      from: 'config',
      disabled: category.disabled ?? false,
      channel: category.channel ?? false,
    });
  });

  // 从配置文件中补充直播源信息
  Object.entries(cfgFile.lives || []).forEach(([key, live]) => {
    if (!adminConfig.LiveConfig) {
      adminConfig.LiveConfig = [];
    }
    adminConfig.LiveConfig.push({
      key,
      name: live.name,
      url: live.url,
      ua: live.ua,
      epg: live.epg,
      from: 'config',
      disabled: live.disabled ?? false,
    });
  });

  return stripConfigState(adminConfig);
}

async function loadConfig(): Promise<AdminConfig> {
  if (cachedConfig && isCachedConfigFresh()) {
    return cachedConfig;
  }
  if (inflightConfigLoad) {
    return inflightConfigLoad;
  }

  const generation = configCacheGeneration;
  inflightConfigLoad = loadConfigUncached(generation).finally(() => {
    inflightConfigLoad = null;
  });
  return inflightConfigLoad;
}

const CONFIG_PERSIST_MAX_ATTEMPTS = 3;

async function loadConfigUncached(
  generation: number,
  attempt = 1,
): Promise<AdminConfig> {
  let adminConfig: AdminConfig | null;
  try {
    adminConfig = await db.getAdminConfig();
  } catch (e) {
    console.error('获取管理员配置失败:', e);
    if (cachedConfig) {
      return cachedConfig;
    }
    throw e;
  }

  const wasMissing = !adminConfig;
  let shouldPersist = false;
  if (!adminConfig) {
    adminConfig = await getInitConfig('');
    shouldPersist = true;
  }
  const originalConfigJson = JSON.stringify(adminConfig);
  adminConfig = configSelfCheck(adminConfig);

  if (generation !== configCacheGeneration) {
    return cachedConfig;
  }

  cachedConfig = adminConfig;
  cachedConfigVersion = getConfigVersion(cachedConfig);
  cachedConfigLoadedAt = Date.now();
  bindConfigVersion(cachedConfig, cachedConfigVersion);

  if (!shouldPersist) {
    shouldPersist = JSON.stringify(cachedConfig) !== originalConfigJson;
  }

  if (shouldPersist) {
    try {
      const original = wasMissing
        ? null
        : (JSON.parse(originalConfigJson) as AdminConfig);
      if (!(await db.compareAndSetAdminConfig(original, cachedConfig))) {
        // 补写期间配置被并发改写：重读后再补，超过上限沿用本次结果，下次加载继续补齐。
        if (attempt >= CONFIG_PERSIST_MAX_ATTEMPTS) return cachedConfig;
        invalidateConfigCache();
        return loadConfigUncached(configCacheGeneration, attempt + 1);
      }
    } catch (e) {
      console.error('保存管理员配置失败:', e);
    }
  }

  return cachedConfig;
}

export async function getConfig(): Promise<AdminConfig> {
  return cloneConfig(await loadConfig());
}

export async function getConfigForRead(): Promise<Readonly<AdminConfig>> {
  return deepFreeze(await loadConfig());
}

// 让下一次读取跳过 TTL 缓存
export function invalidateConfigCache(): void {
  cachedConfigLoadedAt = 0;
  inflightConfigLoad = null;
}

// 绕过 TTL 缓存直读，供后台面板等必须看到最新写入的场景
export async function getConfigFresh(): Promise<Readonly<AdminConfig>> {
  invalidateConfigCache();
  return deepFreeze(await loadConfig());
}

function isCachedConfigFresh(): boolean {
  return Date.now() - cachedConfigLoadedAt < getConfigCacheTtlMs();
}

function getConfigCacheTtlMs(): number {
  const configured = Number.parseInt(process.env.CONFIG_CACHE_TTL_MS || '', 10);
  return Number.isFinite(configured) && configured >= 0
    ? configured
    : DEFAULT_CONFIG_CACHE_TTL_MS;
}

export function configSelfCheck(adminConfig: AdminConfig): AdminConfig {
  // 初始化必要属性
  if (!adminConfig.UserConfig) {
    adminConfig.UserConfig = {};
  }
  delete adminConfig.UserConfig.Users;
  if (Array.isArray(adminConfig.UserConfig.Tags)) {
    for (const tag of adminConfig.UserConfig.Tags) {
      if (tag && tag.allowLive !== true) delete tag.allowLive;
    }
  }
  if (typeof adminConfig.UserConfig.OpenRegister !== 'boolean') {
    adminConfig.UserConfig.OpenRegister = false;
  }
  if (typeof adminConfig.UserConfig.RequireInviteCode !== 'boolean') {
    adminConfig.UserConfig.RequireInviteCode = false;
  }
  const defaultGroup = adminConfig.UserConfig.DefaultUserGroup;
  if (
    typeof defaultGroup !== 'string' ||
    !adminConfig.UserConfig.Tags?.some((tag) => tag?.name === defaultGroup)
  ) {
    delete adminConfig.UserConfig.DefaultUserGroup;
  }
  for (const key of ['RegisterChannels', 'InviteCodeChannels'] as const) {
    const channels = adminConfig.UserConfig[key];
    adminConfig.UserConfig[key] = {
      Password:
        typeof channels?.Password === 'boolean' ? channels.Password : true,
      LinuxDo: typeof channels?.LinuxDo === 'boolean' ? channels.LinuxDo : true,
    };
  }
  const linuxDo = adminConfig.UserConfig.LinuxDo;
  adminConfig.UserConfig.LinuxDo = {
    ClientId:
      typeof linuxDo?.ClientId === 'string' ? linuxDo.ClientId.trim() : '',
    ClientSecret:
      typeof linuxDo?.ClientSecret === 'string'
        ? linuxDo.ClientSecret.trim()
        : '',
    RedirectUri:
      typeof linuxDo?.RedirectUri === 'string'
        ? linuxDo.RedirectUri.trim()
        : '',
    Enabled: linuxDo?.Enabled === true,
    MinTrustLevel:
      linuxDo &&
      Number.isInteger(linuxDo.MinTrustLevel) &&
      linuxDo.MinTrustLevel >= 0 &&
      linuxDo.MinTrustLevel <= 4
        ? linuxDo.MinTrustLevel
        : 1,
  };
  delete adminConfig.UserConfig.LinuxDoConfigured;
  delete adminConfig.UserConfig.InviteCodes;
  if (!adminConfig.SourceConfig || !Array.isArray(adminConfig.SourceConfig)) {
    adminConfig.SourceConfig = [];
  }
  if (
    !adminConfig.CustomCategories ||
    !Array.isArray(adminConfig.CustomCategories)
  ) {
    adminConfig.CustomCategories = [];
  }
  if (!adminConfig.LiveConfig || !Array.isArray(adminConfig.LiveConfig)) {
    adminConfig.LiveConfig = [];
  }
  adminConfig.TrafficConfig = normalizeTrafficSettings(
    adminConfig.TrafficConfig,
  );
  if (!adminConfig.SiteConfig) {
    adminConfig.SiteConfig = {
      SiteName: process.env.NEXT_PUBLIC_SITE_NAME || 'IceTV',
      SiteIcon: '',
      Announcement:
        process.env.ANNOUNCEMENT ||
        '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。',
      FooterText: DEFAULT_SITE_FOOTER_TEXT,
      EnableLiveEntry: false,
      LiveAccess: 'all',
      DefaultAggregateSearch: true,
      EnableOptimization: true,
      AutoSwitchSource: true,
      EnableDanmaku: false,
      EnableUserDanmaku: false,
      EnableSourceBrowse: true,
      SeasonSkinMode: DEFAULT_SEASON_SKIN_MODE,
      EnableWatchParty: false,
      EnableDownload: false,
      EnableProxyDownload: false,
      ...normalizeRuntimeParams({
        ...DEFAULT_RUNTIME_PARAMS,
        SiteInterfaceCacheTime: 7200,
      }),
      DoubanProxyType:
        process.env.NEXT_PUBLIC_DOUBAN_PROXY_TYPE || DEFAULT_DOUBAN_PROXY_TYPE,
      DoubanImageProxyType:
        process.env.NEXT_PUBLIC_DOUBAN_IMAGE_PROXY_TYPE ||
        DEFAULT_DOUBAN_IMAGE_PROXY_TYPE,
      SourceCoverProxyMode: DEFAULT_SOURCE_COVER_PROXY_MODE,
      DisableYellowFilter:
        process.env.NEXT_PUBLIC_DISABLE_YELLOW_FILTER === 'true',
      FluidSearch: process.env.NEXT_PUBLIC_FLUID_SEARCH !== 'false',
    };
  }
  // 兼容旧配置：补全 SiteIcon 字段
  if (typeof adminConfig.SiteConfig.SiteIcon !== 'string') {
    adminConfig.SiteConfig.SiteIcon = '';
  }
  if (typeof adminConfig.SiteConfig.FooterText !== 'string') {
    adminConfig.SiteConfig.FooterText = DEFAULT_SITE_FOOTER_TEXT;
  }
  if (typeof adminConfig.SiteConfig.EnableLiveEntry !== 'boolean') {
    adminConfig.SiteConfig.EnableLiveEntry = false;
  }
  if (adminConfig.SiteConfig.LiveAccess !== 'groups') {
    adminConfig.SiteConfig.LiveAccess = 'all';
  }
  if (typeof adminConfig.SiteConfig.DefaultAggregateSearch !== 'boolean') {
    adminConfig.SiteConfig.DefaultAggregateSearch = true;
  }
  if (typeof adminConfig.SiteConfig.EnableOptimization !== 'boolean') {
    adminConfig.SiteConfig.EnableOptimization = true;
  }
  if (typeof adminConfig.SiteConfig.AutoSwitchSource !== 'boolean') {
    adminConfig.SiteConfig.AutoSwitchSource = true;
  }
  if (typeof adminConfig.SiteConfig.UpstreamProxyPoolSegments !== 'boolean') {
    adminConfig.SiteConfig.UpstreamProxyPoolSegments = false;
  }
  if (typeof adminConfig.SiteConfig.EnableDanmaku !== 'boolean') {
    adminConfig.SiteConfig.EnableDanmaku = false;
  }
  if (typeof adminConfig.SiteConfig.EnableUserDanmaku !== 'boolean') {
    adminConfig.SiteConfig.EnableUserDanmaku = false;
  }
  if (typeof adminConfig.SiteConfig.FluidSearch !== 'boolean') {
    adminConfig.SiteConfig.FluidSearch =
      process.env.NEXT_PUBLIC_FLUID_SEARCH !== 'false';
  }
  const site = adminConfig.SiteConfig;
  adminConfig.SiteConfig = {
    SiteName: site.SiteName,
    ...(typeof site.TmdbApiKey === 'string'
      ? { TmdbApiKey: site.TmdbApiKey.trim() }
      : {}),
    SiteIcon: site.SiteIcon,
    Announcement: site.Announcement,
    FooterText: site.FooterText,
    EnableLiveEntry: site.EnableLiveEntry,
    LiveAccess: site.LiveAccess,
    DefaultAggregateSearch: site.DefaultAggregateSearch,
    EnableOptimization: site.EnableOptimization,
    AutoSwitchSource: site.AutoSwitchSource,
    UpstreamProxyPoolSegments: site.UpstreamProxyPoolSegments,
    EnableDanmaku: site.EnableDanmaku,
    EnableUserDanmaku: site.EnableUserDanmaku,
    SeasonSkinMode: normalizeSeasonSkinMode(site.SeasonSkinMode),
    EnableSourceBrowse: site.EnableSourceBrowse !== false,
    EnableWatchParty: site.EnableWatchParty === true,
    EnableDownload: site.EnableDownload === true,
    EnableProxyDownload: site.EnableProxyDownload === true,
    ...normalizeRuntimeParams(site),
    DoubanProxyType: normalizeSiteDoubanProxyType(site.DoubanProxyType),
    DoubanImageProxyType: normalizeSiteDoubanImageProxyType(
      site.DoubanImageProxyType,
    ),
    SourceCoverProxyMode: normalizeSourceCoverProxyMode(
      site.SourceCoverProxyMode,
    ),
    DisableYellowFilter: site.DisableYellowFilter,
    FluidSearch: site.FluidSearch,
  };

  // 视频源去重
  const seenSourceKeys = new Set<string>();
  adminConfig.SourceConfig = adminConfig.SourceConfig.filter((source) => {
    if (seenSourceKeys.has(source.key)) {
      return false;
    }
    if (typeof source.browseDisabled !== 'boolean')
      delete source.browseDisabled;
    seenSourceKeys.add(source.key);
    return true;
  });

  // 自定义分类去重
  const seenCustomCategoryKeys = new Set<string>();
  adminConfig.CustomCategories = adminConfig.CustomCategories.filter(
    (category) => {
      if (
        seenCustomCategoryKeys.has(
          JSON.stringify([category.query, category.type]),
        )
      ) {
        return false;
      }
      seenCustomCategoryKeys.add(
        JSON.stringify([category.query, category.type]),
      );
      return true;
    },
  );

  // 直播源去重
  const seenLiveKeys = new Set<string>();
  adminConfig.LiveConfig = adminConfig.LiveConfig.map((live) => ({
    ...live,
    key: trimConfigString(live.key),
    name: trimConfigString(live.name),
    url: trimConfigString(live.url),
    ua: trimOptionalConfigString(live.ua),
    epg: trimOptionalConfigString(live.epg),
  })).filter((live) => {
    if (!live.key || !live.name || !live.url) {
      return false;
    }
    if (seenLiveKeys.has(live.key)) {
      return false;
    }
    seenLiveKeys.add(live.key);
    return true;
  });

  return stripConfigState(adminConfig);
}

function trimConfigString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function trimOptionalConfigString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed || undefined;
}

export async function resetConfig() {
  const adminConfig = await getInitConfig(
    (await db.getConfigSubscription()).ConfigFile,
  );
  await db.saveAdminConfig(adminConfig);
  configCacheGeneration += 1;
  cachedConfig = cloneConfig(adminConfig);
  cachedConfigVersion = getConfigVersion(cachedConfig);
  cachedConfigLoadedAt = Date.now();
  bindConfigVersion(cachedConfig, cachedConfigVersion);

  return;
}

export async function saveConfig(
  config: AdminConfig,
  state?: ConfigStateUpdate,
): Promise<AdminConfig> {
  const expectedVersion = configVersionByObject.get(config);
  const nextConfig = configSelfCheck(cloneConfig(config));
  const current = await db.getAdminConfig();
  if (
    expectedVersion &&
    (!current ||
      getConfigVersion(configSelfCheck(cloneConfig(current))) !==
        expectedVersion)
  ) {
    throw new ConfigConflictError();
  }
  if (!(await db.compareAndSetAdminConfig(current, nextConfig, state))) {
    throw new ConfigConflictError();
  }
  configCacheGeneration += 1;
  cachedConfig = cloneConfig(nextConfig);
  cachedConfigVersion = getConfigVersion(cachedConfig);
  cachedConfigLoadedAt = Date.now();
  bindConfigVersion(cachedConfig, cachedConfigVersion);
  return cloneConfig(cachedConfig);
}

export class ConfigConflictError extends Error {
  constructor() {
    super('配置已被其他操作更新，请刷新后重试');
    this.name = 'ConfigConflictError';
  }
}

export function getCacheTime(config: Readonly<AdminConfig>): number;
export function getCacheTime(): Promise<number>;
export function getCacheTime(
  config?: Readonly<AdminConfig>,
): number | Promise<number> {
  if (config) {
    return normalizeRuntimeParams(config.SiteConfig).SiteInterfaceCacheTime;
  }

  if (cachedConfig && isCachedConfigFresh()) {
    return normalizeRuntimeParams(cachedConfig.SiteConfig)
      .SiteInterfaceCacheTime;
  }

  return getConfigForRead().then(
    (currentConfig) =>
      normalizeRuntimeParams(currentConfig.SiteConfig).SiteInterfaceCacheTime,
  );
}

export async function getAvailableApiSites(
  user?: string | null,
  config?: Readonly<AdminConfig>,
  userAccess?: Readonly<UserAccess>,
): Promise<ApiSite[]> {
  const currentConfig = config || (await getConfigForRead());
  const enabledSources = currentConfig.SourceConfig.filter(
    (s) =>
      !s.disabled &&
      !isAdultSourceBlocked(s, currentConfig.SiteConfig.DisableYellowFilter),
  );

  // undefined 保留内部任务的全部启用源语义；null 表示游客，沿用普通用户默认权限。
  if (user !== null && !user) {
    return enabledSources.map(toApiSite);
  }

  const lookupUsername = user === null ? null : normalizeUsername(user);
  const userConfig =
    lookupUsername === null
      ? null
      : userAccess && normalizeUsername(userAccess.username) === lookupUsername
        ? userAccess
        : await db.getUserAccess(lookupUsername);
  const isStaff =
    lookupUsername !== null &&
    (lookupUsername === normalizeUsername(getOwnerUsername()) ||
      userConfig?.role === 'admin' ||
      userConfig?.role === 'owner');
  const allApiSites = (
    isStaff ? enabledSources : enabledSources.filter((s) => !s.adminOnly)
  ).map(toApiSite);
  if (!userConfig) {
    return allApiSites;
  }

  const rule = resolveSourceAccessRule(
    userConfig,
    currentConfig.UserConfig.Tags,
  );
  return rule ? allApiSites.filter((s) => rule.keys.has(s.key)) : allApiSites;
}

function toApiSite(site: ApiSite): ApiSite {
  return {
    key: site.key,
    name: site.name,
    api: site.api,
    detail: site.detail,
  };
}

function cloneConfig(config: AdminConfig): AdminConfig {
  const cloned = JSON.parse(JSON.stringify(config)) as AdminConfig;
  const version = configVersionByObject.get(config);
  if (version) {
    bindConfigVersion(cloned, version);
  }
  return cloned;
}

function deepFreeze<T extends object>(value: T): Readonly<T> {
  Object.freeze(value);

  for (const item of Object.values(value)) {
    if (item && typeof item === 'object' && !Object.isFrozen(item)) {
      deepFreeze(item as object);
    }
  }

  return value;
}

function bindConfigVersion(config: AdminConfig, version: string): AdminConfig {
  configVersionByObject.set(config, version);
  return config;
}

function getConfigVersion(config: AdminConfig): string {
  return JSON.stringify(config);
}

export async function getPublicConfig(snapshot?: Readonly<AdminConfig>) {
  const config = snapshot ?? (await getConfigForRead());

  return {
    SiteName: config.SiteConfig.SiteName,
    SiteIcon: config.SiteConfig.SiteIcon || '',
    Announcement: config.SiteConfig.Announcement,
    FooterText: normalizeSiteFooterText(config.SiteConfig.FooterText),
    PasswordRegister:
      !!config.UserConfig.OpenRegister &&
      config.UserConfig.RegisterChannels?.Password !== false,
    LinuxDoLogin: isLinuxDoLoginEnabled(config),
    // 供账号注册表单使用；LinuxDo 是否需要邀请码由回调在服务端决定
    RequireInviteCode: isInviteCodeRequired(config.UserConfig, 'Password'),
    EnableLiveEntry: config.SiteConfig.EnableLiveEntry,
    DefaultAggregateSearch: config.SiteConfig.DefaultAggregateSearch,
    EnableOptimization: config.SiteConfig.EnableOptimization,
    AutoSwitchSource: config.SiteConfig.AutoSwitchSource,
    EnableDanmaku: config.SiteConfig.EnableDanmaku,
    EnableUserDanmaku: config.SiteConfig.EnableUserDanmaku,
    ...normalizeRuntimeParams(config.SiteConfig),
    DoubanProxyType: getPublicDoubanProxyType(
      config.SiteConfig.DoubanProxyType,
    ),
    DoubanImageProxyType: getPublicDoubanImageProxyType(
      config.SiteConfig.DoubanImageProxyType,
    ),
    SeasonSkin: resolveSeasonSkin(config.SiteConfig.SeasonSkinMode, Date.now()),
    SourceCoverProxyMode: normalizeSourceCoverProxyMode(
      config.SiteConfig.SourceCoverProxyMode,
    ),
    CustomCategories: config.CustomCategories.filter((category) => {
      if (category.disabled) return false;
      if (category.type !== 'source') return true;
      const binding = parseSourceCategoryQuery(category.query);
      return (
        !!binding &&
        config.SourceConfig.some(
          (source) =>
            source.key === binding.sourceKey &&
            !source.disabled &&
            !isAdultSourceBlocked(
              source,
              config.SiteConfig.DisableYellowFilter,
            ),
        )
      );
    }).map((category) => {
      const binding =
        category.type === 'source'
          ? parseSourceCategoryQuery(category.query)
          : null;
      const sourceName = binding
        ? config.SourceConfig.find(
            (source) => source.key === binding.sourceKey,
          )?.name.trim()
        : undefined;
      return {
        name: category.name || '',
        type: category.type,
        query: category.query,
        channel: category.channel ?? false,
        ...(sourceName ? { sourceName } : {}),
      };
    }),
    FluidSearch: config.SiteConfig.FluidSearch,
  };
}
