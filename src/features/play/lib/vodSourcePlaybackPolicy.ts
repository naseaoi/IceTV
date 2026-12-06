import { resolveVodFragmentTimeoutMs } from '@/features/play/lib/vodAutoRoutePolicy';
import { normalizeRuntimeParam } from '@/lib/runtime-params';

// CDN 宽松时约 30 次/分钟、严格时约 15 次/窗口；固定配额浪费余量，只串行并遵守 429 阻断。
export const XIGUA_MEDIA_HOST = 'xgct-video.bzcdn.net';

export function resolveVodMediaRequestPolicy(
  sourceKey: string,
  rawUrl: string,
) {
  if (sourceKey !== 'xigua') return null;
  try {
    const request = new URL(
      rawUrl,
      typeof location === 'undefined' ? undefined : location.href,
    );
    const upstream = request.pathname.startsWith('/api/proxy/')
      ? request.searchParams.get('url')
      : null;
    const url = upstream ? new URL(upstream) : request;
    // 限流实验中子清单始终放行；密钥和初始化媒体同分片一起串行并遵守主机阻断。
    if (url.hostname !== XIGUA_MEDIA_HOST || /\.m3u8$/i.test(url.pathname))
      return null;
    return {
      host: url.host,
    };
  } catch {
    return null;
  }
}

export function shouldSkipVodSpeculativeMedia(sourceKey: string): boolean {
  return sourceKey === 'xigua';
}

export const VOD_STARTUP_PROGRESS_POLL_MS = 250;
const VOD_STARTUP_TOTAL_WINDOW_MULTIPLIER = 4;

export function resolveVodStartupTimeouts(
  sourceKey: string,
  configuredPageSeconds: unknown,
  configuredFragmentSeconds: unknown,
): { idleMs: number; totalMs: number } {
  const idleMs = Math.max(
    resolveVodPlayerLoadingTimeoutSeconds(
      sourceKey,
      normalizeRuntimeParam('VodPageTimeoutSeconds', configuredPageSeconds),
    ) * 1000,
    resolveVodSourceFragmentTimeoutMs(
      sourceKey,
      resolveVodFragmentTimeoutMs(configuredFragmentSeconds),
    ),
  );
  return { idleMs, totalMs: idleMs * VOD_STARTUP_TOTAL_WINDOW_MULTIPLIER };
}

export type VodHlsBufferOverrides = {
  maxBufferLength: number;
  maxMaxBufferLength: number;
  maxBufferSize: number;
};

export type VodHlsLoadingOverrides = {
  manifestLoadingTimeOut: number;
  levelLoadingTimeOut: number;
};

const XIGUA_SEGMENT_PROXY_TIMEOUT_MS = 28_000;
const XIGUA_M3U8_PROXY_TIMEOUT_MS = 28_000;
const XIGUA_HLS_LOADING_TIMEOUT_MS = 30_000;
const XIGUA_PLAYER_LOADING_TIMEOUT_SECONDS = 35;

export function getVodHlsBufferOverrides(
  sourceKey: string,
  shared?: Partial<VodHlsBufferOverrides>,
): Partial<VodHlsBufferOverrides> {
  if (
    sourceKey !== 'xigua' ||
    (shared?.maxBufferLength !== undefined && shared.maxBufferLength < 120)
  ) {
    return {};
  }

  // 720p 每 4 秒约 1.4MB，240 秒约 84MB；保留移动端限制及运行时 100MB/实际配额收缩保护。
  return {
    maxBufferLength: 240,
    maxMaxBufferLength: 600,
    maxBufferSize: 120 * 1000 * 1000,
  };
}

export function getVodHlsLoadingOverrides(
  sourceKey: string,
): Partial<VodHlsLoadingOverrides> {
  if (sourceKey !== 'xigua') {
    return {};
  }
  return {
    manifestLoadingTimeOut: XIGUA_HLS_LOADING_TIMEOUT_MS,
    levelLoadingTimeOut: XIGUA_HLS_LOADING_TIMEOUT_MS,
  };
}

export function resolveVodSegmentProxyTimeoutMs(
  sourceKey: string | null,
  configuredTimeoutMs: number,
): number {
  if (sourceKey !== 'xigua') {
    return configuredTimeoutMs;
  }
  return Math.max(configuredTimeoutMs, XIGUA_SEGMENT_PROXY_TIMEOUT_MS);
}

export function resolveVodM3U8ProxyTimeoutMs(
  sourceKey: string | null,
  configuredTimeoutMs: number,
): number {
  if (sourceKey !== 'xigua') {
    return configuredTimeoutMs;
  }
  return Math.max(configuredTimeoutMs, XIGUA_M3U8_PROXY_TIMEOUT_MS);
}

export function resolveVodSourceFragmentTimeoutMs(
  sourceKey: string | null | undefined,
  configuredTimeoutMs: number,
): number {
  if (sourceKey !== 'xigua') {
    return configuredTimeoutMs;
  }
  return Math.max(configuredTimeoutMs, XIGUA_HLS_LOADING_TIMEOUT_MS);
}

export function resolveVodPlayerLoadingTimeoutSeconds(
  sourceKey: string,
  configuredTimeoutSeconds: number,
): number {
  if (sourceKey !== 'xigua') {
    return configuredTimeoutSeconds;
  }
  return Math.max(
    configuredTimeoutSeconds,
    XIGUA_PLAYER_LOADING_TIMEOUT_SECONDS,
  );
}
