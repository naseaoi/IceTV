import { getSignedUrlFreshMs } from '@/lib/signed-url-params';

const MAX_BYTES = 1024 * 1024;
const TTL_MS = 120_000;

type Playlist = {
  requestUrl: string;
  url: string;
  text: string;
  storedAt: number;
  bytes: number;
  ttfbMs: number;
  transferMs: number;
};

// 页面只有一个下一集预载会话，最多保留一份主清单及其选中的一档。
let pending: {
  sourceKey: string;
  manifest: Playlist;
  level?: Playlist;
  expiresAt: number;
} | null = null;

function freshMs(url: string, now: number): number {
  const { pathname, searchParams } = new URL(url);
  const upstream = pathname === '/api/proxy/m3u8' && searchParams.get('url');
  const expires = searchParams.get('icetv-expires');
  return Math.min(
    TTL_MS,
    getSignedUrlFreshMs(url, now),
    upstream ? getSignedUrlFreshMs(upstream, now) : TTL_MS,
    expires ? Number(expires) - now : TTL_MS,
  );
}

export function storePreloadedPlaylist(
  sourceKey: string,
  manifestUrl: string,
  response: Omit<Playlist, 'storedAt' | 'bytes'>,
) {
  const isManifest = response.requestUrl === manifestUrl;
  if (isManifest) pending = null;
  const storedAt = Date.now();
  const expiresAt =
    storedAt +
    Math.min(
      freshMs(response.requestUrl, storedAt),
      freshMs(response.url, storedAt),
    );
  const bytes = new Blob([response.text]).size;
  if (isManifest) {
    if (bytes <= MAX_BYTES && expiresAt > storedAt) {
      pending = {
        sourceKey,
        manifest: { ...response, storedAt, bytes },
        expiresAt,
      };
    }
  } else if (
    pending?.sourceKey === sourceKey &&
    pending.manifest.requestUrl === manifestUrl
  ) {
    pending.expiresAt = Math.min(pending.expiresAt, expiresAt);
    if (bytes + pending.manifest.bytes <= MAX_BYTES) {
      pending.level = { ...response, storedAt, bytes };
    }
  }
}

export function clearPreloadedPlaylist() {
  pending = null;
}

function matches(playlist: Playlist, url: string) {
  return (
    playlist.requestUrl ===
    (url.startsWith('/') ? new URL(url, window.location.href).href : url)
  );
}

export function hasPreloadedPlaylist(sourceKey: string, url: string) {
  return (
    pending?.sourceKey === sourceKey &&
    Date.now() < pending.expiresAt &&
    matches(pending.manifest, url)
  );
}

// 仅本次运行时的首次 manifest → 首次 level 可用。换路、重载或选到其他档时丢弃余项。
export function takePreloadedPlaylist(sourceKey: string, url: string) {
  const hit = hasPreloadedPlaylist(sourceKey, url) ? pending : null;
  pending = null;
  if (!hit) return;
  let manifest: Playlist | undefined = hit.manifest;
  let level = hit.level;
  const expiresAt = hit.expiresAt;
  return (type: string, requestUrl: string) => {
    const entry = manifest ?? level;
    const expected = manifest ? 'manifest' : 'level';
    manifest = undefined;
    if (
      !entry ||
      type !== expected ||
      Date.now() >= expiresAt ||
      !matches(entry, requestUrl)
    ) {
      level = undefined;
      return;
    }
    if (type === 'level') level = undefined;
    return entry;
  };
}
