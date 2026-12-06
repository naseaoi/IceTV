import type { PlaybackRequestMode } from '@/features/play/hooks/usePlayPageState';

function pathMatchesExtension(rawUrl: string, extension: string): boolean {
  try {
    const url = new URL(rawUrl);
    const search = url.search.toLowerCase();
    // 部分源以末尾独立查询参数标注格式，如 `/m3u8/1?auth_key=…&.m3u8`。
    return (
      url.pathname.toLowerCase().endsWith(extension) ||
      search === `?${extension}` ||
      search.endsWith(`&${extension}`)
    );
  } catch {
    return new RegExp(`\\${extension}(?:$|[?#])`, 'i').test(rawUrl);
  }
}

export function isVodM3u8Url(rawUrl: string): boolean {
  return pathMatchesExtension(rawUrl, '.m3u8');
}

export function isVodMp4Url(rawUrl: string): boolean {
  return pathMatchesExtension(rawUrl, '.mp4');
}

export function appendVodPlaybackRequestContext(
  params: URLSearchParams,
  mode: PlaybackRequestMode,
): void {
  params.set('icetv-switch', mode);
  params.set('icetv-user-switch', mode === 'manual-source' ? '1' : '0');
}

export function buildVodProxyUrl({
  rawUrl,
  useServerProxy,
  directManifest = false,
  sourceKey,
  playbackRequestMode,
}: {
  rawUrl: string;
  useServerProxy: boolean;
  directManifest?: boolean;
  sourceKey: string;
  playbackRequestMode: PlaybackRequestMode;
}): string {
  if (directManifest) return rawUrl;
  const params = new URLSearchParams({ url: rawUrl });
  if (useServerProxy) {
    params.set('forceServer', 'true');
  } else {
    params.set('allowCORS', 'true');
  }
  if (sourceKey) {
    params.set('icetv-source', sourceKey);
  }
  appendVodPlaybackRequestContext(params, playbackRequestMode);
  return `/api/proxy/m3u8?${params.toString()}`;
}

export function buildVodSegmentProxyUrl({
  rawUrl,
  sourceKey,
  playbackRequestMode,
}: {
  rawUrl: string;
  sourceKey: string;
  playbackRequestMode: PlaybackRequestMode;
}): string {
  const params = new URLSearchParams({ url: rawUrl });
  if (sourceKey) {
    params.set('icetv-source', sourceKey);
  }
  appendVodPlaybackRequestContext(params, playbackRequestMode);
  return `/api/proxy/segment?${params.toString()}`;
}
