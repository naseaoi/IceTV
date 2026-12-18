import {
  type SourceProxyMode,
  DEFAULT_SOURCE_PROXY_MODE,
} from '@/lib/source-proxy-mode';
import type { AdminConfig } from '@/types/admin';

type ConfigFileData = {
  api_site?: Record<string, unknown>;
  lives?: Record<string, unknown>;
  custom_category?: unknown[];
  [key: string]: unknown;
};

function parseConfigFile(configFile: string): ConfigFileData | null {
  if (!configFile.trim()) {
    return null;
  }

  try {
    const parsed = JSON.parse(configFile) as unknown;
    return parsed && typeof parsed === 'object'
      ? (parsed as ConfigFileData)
      : null;
  } catch {
    return null;
  }
}

export function removeConfigFileEntries(
  configFile: string,
  section: 'api_site' | 'lives',
  keys: string[],
): string {
  const cleanKeys = Array.from(
    new Set(keys.map((key) => key.trim()).filter(Boolean)),
  );
  if (cleanKeys.length === 0) {
    return configFile;
  }

  const parsed = parseConfigFile(configFile);
  const entries = parsed?.[section];
  if (!parsed || !entries || typeof entries !== 'object') {
    return configFile;
  }

  cleanKeys.forEach((key) => {
    delete entries[key];
  });

  return JSON.stringify(parsed, null, 2);
}

export function buildConfigFileFromAdminConfig(
  config: AdminConfig,
  configFile: string,
): string {
  const parsed = parseConfigFile(configFile) || {};
  const apiSiteEntries = config.SourceConfig.filter(
    (source) => source.key.trim() && source.name.trim() && source.api.trim(),
  ).map((source) => {
    const site: {
      name: string;
      api: string;
      detail?: string;
      nsfw?: boolean;
      disabled: boolean;
      proxy_mode: SourceProxyMode;
      admin_only: boolean;
      browse_disabled: boolean;
    } = {
      name: source.name,
      api: source.api,
      disabled: source.disabled ?? false,
      proxy_mode: source.proxyMode ?? DEFAULT_SOURCE_PROXY_MODE,
      admin_only: source.adminOnly ?? false,
      browse_disabled: source.browseDisabled ?? false,
    };
    if (source.detail?.trim()) {
      site.detail = source.detail;
    }
    if (source.nsfw !== undefined) site.nsfw = source.nsfw;
    return [source.key, site] as const;
  });
  const liveEntries = (config.LiveConfig || [])
    .filter((live) => live.key.trim() && live.name.trim() && live.url.trim())
    .map((live) => {
      const liveConfig: {
        name: string;
        url: string;
        ua?: string;
        epg?: string;
        disabled: boolean;
      } = {
        name: live.name,
        url: live.url,
        disabled: live.disabled ?? false,
      };
      if (live.ua?.trim()) {
        liveConfig.ua = live.ua;
      }
      if (live.epg?.trim()) {
        liveConfig.epg = live.epg;
      }
      return [live.key, liveConfig] as const;
    });
  const categoryEntries = (config.CustomCategories || [])
    .filter(
      (category) =>
        category.name?.trim() &&
        category.query.trim() &&
        (category.type === 'movie' ||
          category.type === 'tv' ||
          category.type === 'source'),
    )
    .map((category) => ({
      name: category.name?.trim() || '',
      type: category.type,
      query: category.query.trim(),
      disabled: category.disabled ?? false,
      channel: category.channel ?? false,
    }));

  parsed.api_site = Object.fromEntries(apiSiteEntries);
  parsed.lives = Object.fromEntries(liveEntries);
  parsed.custom_category = categoryEntries;

  return JSON.stringify(parsed, null, 2);
}
