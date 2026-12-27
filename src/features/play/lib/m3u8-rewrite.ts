import type { NextRequest } from 'next/server';

import { getServerCacheBudget } from '@/lib/cache-budget-profile';
import { appendProxySignature } from '@/lib/proxy-auth';
import { createSwrCache } from '@/lib/server-cache';
import { resolveUrl } from '@/lib/url-resolve';

export type M3U8RewriteEntry = {
  content: string;
  finalUrl: string;
  loadedAt: number;
};

const MAX_REWRITE_CACHE_CONTENT_BYTES = 2 * 1024 * 1024;
const PLAYLIST_URI_TAG_PREFIXES = [
  '#EXT-X-MEDIA:',
  '#EXT-X-I-FRAME-STREAM-INF:',
  '#EXT-X-IMAGE-STREAM-INF:',
  '#EXT-X-RENDITION-REPORT:',
] as const;
const SEGMENT_URI_TAG_PREFIXES = [
  '#EXT-X-MAP:',
  '#EXT-X-PART:',
  '#EXT-X-PRELOAD-HINT:',
] as const;
const KEY_URI_TAG_PREFIXES = ['#EXT-X-KEY:', '#EXT-X-SESSION-KEY:'] as const;

const rewriteBudget = getServerCacheBudget('proxy-m3u8-rewrite');
const rewriteInflight = new Map<string, Promise<string>>();
const m3u8RewriteCache = createSwrCache<string>({
  name: 'proxy-m3u8-rewrite',
  freshMs: 30_000,
  staleMs: 30_000,
  ...rewriteBudget,
});

export async function getRewrittenM3U8Content(
  entry: M3U8RewriteEntry,
  originalUrl: string,
  req: NextRequest,
  allowCORS: boolean,
  forceServer: boolean,
  source: string | null,
  isLive: boolean,
  cacheable: boolean,
  proxyPoolStickyKey?: string,
): Promise<string> {
  const cacheKey =
    cacheable &&
    !isLive &&
    entry.content.length <= MAX_REWRITE_CACHE_CONTENT_BYTES
      ? getM3U8RewriteCacheKey(
          entry,
          originalUrl,
          req,
          allowCORS,
          forceServer,
          source,
          isLive,
          proxyPoolStickyKey,
        )
      : null;

  if (cacheKey) {
    const cached = m3u8RewriteCache.peek(cacheKey);
    if (cached) {
      return cached.value;
    }
    const pending = rewriteInflight.get(cacheKey);
    if (pending) return pending;
  }

  const task = rewriteM3U8Content(
    entry.content,
    entry.finalUrl || originalUrl,
    req,
    allowCORS,
    forceServer,
    source,
    isLive,
    proxyPoolStickyKey,
  ).then((content) => {
    if (cacheKey) m3u8RewriteCache.set(cacheKey, content);
    return content;
  });

  // 只限制合并登记；满额的新键沿用独立改写，既有键仍共享在途任务。
  if (!cacheKey || rewriteInflight.size >= rewriteBudget.maxSize) return task;
  const pending = task.finally(() => {
    if (rewriteInflight.get(cacheKey) === pending) {
      rewriteInflight.delete(cacheKey);
    }
  });
  rewriteInflight.set(cacheKey, pending);
  return pending;
}

function getM3U8RewriteCacheKey(
  entry: M3U8RewriteEntry,
  originalUrl: string,
  req: NextRequest,
  allowCORS: boolean,
  forceServer: boolean,
  source: string | null,
  isLive: boolean,
  proxyPoolStickyKey?: string,
): string {
  const requestUrl = new URL(req.url);
  const refererProtocol = getRequestProtocol(req);
  const host = req.headers.get('host') || '';
  return [
    originalUrl,
    entry.finalUrl,
    String(entry.loadedAt),
    refererProtocol,
    host,
    allowCORS ? 'cors' : 'proxy',
    forceServer ? 'force' : 'auto',
    source || '',
    isLive ? 'live' : 'vod',
    proxyPoolStickyKey || '',
    requestUrl.searchParams.get('icetv-switch') || '',
    requestUrl.searchParams.get('icetv-user-switch') || '',
  ].join('\0');
}

function getRequestProtocol(req: NextRequest): string {
  const referer = req.headers.get('referer');
  if (!referer) return 'http';

  try {
    const refererUrl = new URL(referer);
    return refererUrl.protocol.replace(':', '');
  } catch {
    return 'http';
  }
}

async function rewriteM3U8Content(
  content: string,
  baseUrl: string,
  req: NextRequest,
  allowCORS: boolean,
  forceServer: boolean,
  source: string | null,
  isLive: boolean,
  proxyPoolStickyKey?: string,
): Promise<string> {
  const protocol = getRequestProtocol(req);
  const host = req.headers.get('host');
  const proxyBase = `${protocol}://${host}/api/proxy`;
  const requestSearchParams = new URL(req.url).searchParams;
  const switchAction = requestSearchParams.get('icetv-switch');
  const userSwitch = requestSearchParams.get('icetv-user-switch');
  const effectiveAllowCors = !forceServer && allowCORS;
  const nestedPlaylistRoute: Record<string, string> = forceServer
    ? { forceServer: 'true' }
    : allowCORS
      ? { allowCORS: 'true' }
      : {};

  let base: URL | undefined;
  try {
    base = new URL(baseUrl);
  } catch {
    // 无效的基地址沿用通用解析器回退。
  }
  const resolveTarget = (path: string) => {
    if (path.startsWith('http://') || path.startsWith('https://')) return path;
    if (base) {
      if (path.startsWith('//')) return base.protocol + path;
      try {
        return new URL(path, base).href;
      } catch {
        // 异常地址沿用通用解析器的回退规则。
      }
    }
    return resolveUrl(baseUrl, path);
  };
  const lines = content.split('\n');
  const rewrittenLines: Array<string | Promise<string>> = [];
  const proxyUrlCache = new Map<string, Promise<string>>();

  const buildProxyPath = async (
    path: 'segment' | 'm3u8' | 'key',
    targetUrl: string,
  ) => {
    const extra = path === 'm3u8' ? nestedPlaylistRoute : undefined;
    const cacheKey = `${path}\0${targetUrl}`;
    const cached = proxyUrlCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const task = (async () => {
      const params = new URLSearchParams({
        url: targetUrl,
        ...extra,
      });
      if (source) {
        params.set('icetv-source', source);
      }
      if (isLive) {
        params.set('icetv-live', '1');
      }
      if (switchAction) {
        params.set('icetv-switch', switchAction);
      }
      if (userSwitch) {
        params.set('icetv-user-switch', userSwitch);
      }
      await appendProxySignature(params, path, targetUrl, proxyPoolStickyKey);
      return `${proxyBase}/${path}?${params.toString()}`;
    })();

    proxyUrlCache.set(cacheKey, task);
    return task;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    if (line && !line.startsWith('#')) {
      const resolvedUrl = resolveTarget(line);
      rewrittenLines.push(
        effectiveAllowCors
          ? resolvedUrl
          : buildProxyPath('segment', resolvedUrl),
      );
      continue;
    }

    if (line.startsWith('#EXT-X-CONTENT-STEERING:')) {
      if (!effectiveAllowCors) {
        continue;
      }
      rewrittenLines.push(
        rewriteUriAttribute(
          line,
          'SERVER-URI',
          resolveTarget,
          true,
          async (targetUrl) => targetUrl,
        ),
      );
      continue;
    }

    if (line.startsWith('#EXT-X-SESSION-DATA:')) {
      if (!effectiveAllowCors && hasUriAttribute(line, 'URI')) {
        continue;
      }
      rewrittenLines.push(
        rewriteUriAttribute(
          line,
          'URI',
          resolveTarget,
          effectiveAllowCors,
          async (targetUrl) => targetUrl,
        ),
      );
      continue;
    }

    if (startsWithTag(line, SEGMENT_URI_TAG_PREFIXES)) {
      rewrittenLines.push(
        rewriteUriAttribute(
          line,
          'URI',
          resolveTarget,
          effectiveAllowCors,
          (targetUrl) => buildProxyPath('segment', targetUrl),
        ),
      );
      continue;
    }

    if (startsWithTag(line, KEY_URI_TAG_PREFIXES)) {
      rewrittenLines.push(
        rewriteUriAttribute(
          line,
          'URI',
          resolveTarget,
          isLive && effectiveAllowCors,
          (targetUrl) => buildProxyPath('key', targetUrl),
        ),
      );
      continue;
    }

    if (startsWithTag(line, PLAYLIST_URI_TAG_PREFIXES)) {
      rewrittenLines.push(
        rewriteUriAttribute(
          line,
          'URI',
          resolveTarget,
          isLive && effectiveAllowCors,
          (targetUrl) => buildProxyPath('m3u8', targetUrl),
        ),
      );
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      rewrittenLines.push(line);
      if (i + 1 < lines.length) {
        i++;
        const nextLine = lines[i].trim();
        if (nextLine && !nextLine.startsWith('#')) {
          const resolvedUrl = resolveTarget(nextLine);
          rewrittenLines.push(buildProxyPath('m3u8', resolvedUrl));
        } else {
          rewrittenLines.push(nextLine);
        }
      }
      continue;
    }

    rewrittenLines.push(line);
  }

  const resolvedLines = await Promise.all(rewrittenLines);
  return resolvedLines.join('\n');
}

function startsWithTag(line: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => line.startsWith(prefix));
}

function hasUriAttribute(line: string, attributeName: string): boolean {
  return createUriAttributePattern(attributeName).test(line);
}

function rewriteUriAttribute(
  line: string,
  attributeName: string,
  resolveTarget: (path: string) => string,
  allowDirect: boolean,
  buildProxyUrl: (targetUrl: string) => Promise<string>,
): string | Promise<string> {
  const uriMatch = line.match(createUriAttributePattern(attributeName));
  if (!uriMatch) return line;

  const resolvedUrl = resolveTarget(uriMatch[2]);
  const replaceUri = (url: string) =>
    line.replace(uriMatch[0], () => `${uriMatch[1]}${url}${uriMatch[3]}`);
  return allowDirect
    ? replaceUri(resolvedUrl)
    : buildProxyUrl(resolvedUrl).then(replaceUri);
}

function createUriAttributePattern(attributeName: string): RegExp {
  const escapedName = attributeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`([:,]\\s*${escapedName}=")([^"]+)(")`);
}

export function getM3U8RewriteCacheStats() {
  return m3u8RewriteCache.stats();
}
