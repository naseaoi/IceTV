import { isSourceServerUnavailable } from '@/features/play/lib/relayFailureMemory';
import { getAuthInfoFromBrowserCookie } from '@/lib/auth.client';
import { withAbortableTimeout } from '@/lib/concurrency';
import {
  type SourceProxyMode,
  DEFAULT_SOURCE_PROXY_MODE,
} from '@/lib/source-proxy-mode';

export {
  type SourceProxyMode,
  DEFAULT_SOURCE_PROXY_MODE,
} from '@/lib/source-proxy-mode';

let cachedModes: Record<string, string> | null = null;
let relayPaused = false;

export function isServerRelayPaused(): boolean {
  return relayPaused;
}

let cacheExpiry = 0;
let inflightPromise: Promise<Record<string, string>> | null = null;

const CACHE_TTL_MS = 30_000;
const OVERRIDE_STORAGE_KEY = 'icetv_proxy_mode_overrides';
const OVERRIDE_TTL_MS = 30 * 60 * 1000;

type ProxyOverrideMap = Record<string, { mode: 'server'; at: number }>;

function isStorageAvailable(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.sessionStorage;
  } catch {
    return false;
  }
}

function readOverrides(): ProxyOverrideMap {
  if (!isStorageAvailable()) return {};
  try {
    const raw = window.sessionStorage.getItem(OVERRIDE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeOverrides(data: ProxyOverrideMap): void {
  if (!isStorageAvailable()) return;
  try {
    const now = Date.now();
    for (const key of Object.keys(data)) {
      const entry = data[key];
      if (!entry || now - entry.at > OVERRIDE_TTL_MS) {
        delete data[key];
      }
    }
    window.sessionStorage.setItem(OVERRIDE_STORAGE_KEY, JSON.stringify(data));
  } catch {}
}

function getRouteOverrideKey(sourceKey: string, rawUrl?: string): string {
  if (!rawUrl) return sourceKey;
  try {
    const url = new URL(rawUrl);
    return `${sourceKey}::${url.host}`;
  } catch {
    return `${sourceKey}::${rawUrl}`;
  }
}

function getConfiguredProxyMode(
  sourceKey: string,
  modes?: Record<string, string> | null,
): SourceProxyMode {
  const resolvedModes = modes || cachedModes || {};
  const mode = resolvedModes[sourceKey];
  if (
    mode === 'server' ||
    mode === 'auto' ||
    mode === 'browser' ||
    mode === 'relay'
  ) {
    return mode;
  }
  return DEFAULT_SOURCE_PROXY_MODE;
}

function getRuntimeProxyOverride(
  sourceKey: string,
  rawUrl?: string,
): 'server' | undefined {
  if (!sourceKey) return undefined;
  const data = readOverrides();
  const overrideKey = getRouteOverrideKey(sourceKey, rawUrl);
  if (rawUrl && data[sourceKey]) {
    delete data[sourceKey];
    writeOverrides(data);
  }
  const entry = data[overrideKey];
  if (!entry) return undefined;
  if (Date.now() - entry.at > OVERRIDE_TTL_MS) {
    delete data[overrideKey];
    delete data[sourceKey];
    writeOverrides(data);
    return undefined;
  }
  return entry.mode;
}

function dropLegacySourceOverride(sourceKey: string, rawUrl?: string): void {
  if (!sourceKey || !rawUrl) return;
  const data = readOverrides();
  if (!data[sourceKey]) return;
  delete data[sourceKey];
  writeOverrides(data);
}

async function fetchProxyModes(): Promise<Record<string, string>> {
  if (!getAuthInfoFromBrowserCookie()?.username) {
    return {};
  }

  try {
    const data = await withAbortableTimeout(
      async (signal) => {
        const res = await fetch('/api/proxy-modes', { signal });
        if (!res.ok) return null;
        return {
          modes: (await res.json()) as Record<string, string>,
          paused: res.headers?.get('X-Relay-Paused') === 'true',
        };
      },
      2_000,
      'Proxy modes request timed out',
    );
    if (data) {
      cachedModes = data.modes;
      relayPaused = data.paused;
      cacheExpiry = Date.now() + CACHE_TTL_MS;
      return data.modes;
    }
  } catch {}
  return cachedModes || {};
}

export async function getProxyModes(): Promise<Record<string, string>> {
  if (cachedModes && Date.now() < cacheExpiry) {
    return cachedModes;
  }
  if (!inflightPromise) {
    inflightPromise = fetchProxyModes().finally(() => {
      inflightPromise = null;
    });
  }
  return inflightPromise;
}

export function shouldUseServerProxy(
  sourceKey: string,
  rawUrl?: string,
  modes?: Record<string, string>,
): boolean {
  return getSourcePlaybackRoute(sourceKey, rawUrl, modes).useServerProxy;
}

export function isServerProxy(sourceKey: string, rawUrl?: string): boolean {
  return shouldUseServerProxy(sourceKey, rawUrl);
}

export function shouldAutoFallbackToServer(
  sourceKey: string,
  modes?: Record<string, string>,
): boolean {
  return getConfiguredProxyMode(sourceKey, modes) === 'auto';
}

export interface SourcePlaybackRoute {
  useServerProxy: boolean;
  directManifest: boolean;
  allowAutoFallback: boolean;
}

// 同步入口使用已取得的模式快照；异步入口先等待配置，再复用同一解析规则。
export function getSourcePlaybackRoute(
  sourceKey: string,
  rawUrl?: string,
  modes?: Record<string, string>,
): SourcePlaybackRoute {
  const mode = getConfiguredProxyMode(sourceKey, modes);
  if (mode === 'relay') {
    return {
      useServerProxy: false,
      directManifest: false,
      allowAutoFallback: false,
    };
  }
  dropLegacySourceOverride(sourceKey, rawUrl);
  const useServerProxy =
    mode === 'server' ||
    (mode === 'auto' &&
      !isSourceServerUnavailable(sourceKey, rawUrl) &&
      getRuntimeProxyOverride(sourceKey, rawUrl) === 'server');
  return {
    useServerProxy,
    directManifest: !useServerProxy,
    allowAutoFallback: mode === 'auto',
  };
}

export async function resolveSourcePlaybackRoute(
  sourceKey: string,
  rawUrl: string,
): Promise<SourcePlaybackRoute> {
  const modes = await getProxyModes();
  return getSourcePlaybackRoute(sourceKey, rawUrl, modes);
}

export function rememberSourceServerProxy(
  sourceKey: string,
  rawUrl?: string,
): void {
  if (!sourceKey) return;
  if (getConfiguredProxyMode(sourceKey) !== 'auto') return;
  const data = readOverrides();
  data[getRouteOverrideKey(sourceKey, rawUrl)] = {
    mode: 'server',
    at: Date.now(),
  };
  writeOverrides(data);
}

export function clearSourceProxyOverride(
  sourceKey: string,
  rawUrl?: string,
): void {
  if (!sourceKey || getConfiguredProxyMode(sourceKey) === 'relay') return;
  const data = readOverrides();
  if (rawUrl) {
    const overrideKey = getRouteOverrideKey(sourceKey, rawUrl);
    if (data[overrideKey]) {
      delete data[overrideKey];
      writeOverrides(data);
    }
    return;
  }

  let changed = false;
  Object.keys(data).forEach((key) => {
    if (key === sourceKey || key.startsWith(`${sourceKey}::`)) {
      delete data[key];
      changed = true;
    }
  });
  if (changed) {
    writeOverrides(data);
  }
}

export function preloadProxyModes(): void {
  getProxyModes().catch(() => {});
}
