import type { ApiSite } from '@/lib/config';
import { buildLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { isTitleMatchedSearchQuery } from '@/lib/search-text';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import type { SearchResult } from '@/lib/types';
import { cleanHtmlTags } from '@/lib/utils';
import {
  buildXgcartoonPlaylistUrl,
  buildXgcartoonVideoPath,
  extractXgcartoonEpisodeVariants,
  extractXgcartoonPlayerVid,
  extractXgcartoonSearchResults,
  parseXgcartoonVariantId,
} from '@/lib/xgcartoon';

import { requestSourceJson, requestSourceText } from './request.server';
import {
  BROWSER_HTML_HEADERS,
  createTimedAbortController,
  getSiteOrigin,
  matchesSiteHost,
  toAbsoluteUrl,
  uniqueOrigins,
} from './shared';

// 两步各保留 10 秒单次超时，域名回退共用 20 秒预算，限制限流无响应时的累计等待。
const XGCARTOON_EPISODE_TIMEOUT_MS = 20_000;

const XGCARTOON_FALLBACK_ORIGINS = [
  'https://cn1.xgcartoon.com',
  'https://cn.xgcartoon.com',
  'https://www.xgcartoon.com',
];

export function isXgcartoonSource(apiSite: ApiSite): boolean {
  return matchesSiteHost(apiSite, 'xgcartoon.com');
}

function getXgcartoonOrigins(apiSite: ApiSite): string[] {
  return uniqueOrigins([getSiteOrigin(apiSite), ...XGCARTOON_FALLBACK_ORIGINS]);
}

async function fetchXgcartoonHtml(
  url: string,
  signal?: AbortSignal,
  referer?: string,
  timeoutMs = 10_000,
  onFailure?: (reason: string) => void,
): Promise<{ html: string; finalUrl: string } | null> {
  try {
    const headers = referer
      ? { ...BROWSER_HTML_HEADERS, Referer: referer }
      : BROWSER_HTML_HEADERS;
    const { text: html, finalUrl } = await requestSourceText(
      '西瓜卡通搜索',
      url,
      {
        headers,
        timeoutMs,
        redirect: 'follow',
        signal,
      },
    );
    return { html, finalUrl };
  } catch (error) {
    if (error instanceof ResourceLimitError) throw error;
    onFailure?.(
      error instanceof Error ? error.message : '西瓜卡通搜索请求失败',
    );
    return null;
  }
}

async function fetchXgcartoonHtmlFromOrigins(
  origins: string[],
  path: string,
  signal?: AbortSignal,
  referer?: string,
  failures?: string[],
): Promise<{ origin: string; html: string; finalUrl: string } | null> {
  const deadline = Date.now() + 15_000;
  for (const [index, origin] of origins.entries()) {
    const remaining = deadline - Date.now();
    if (signal?.aborted || remaining <= 0) {
      return null;
    }

    const url = toAbsoluteUrl(path, origin);
    const result = await fetchXgcartoonHtml(
      url,
      signal,
      referer,
      Math.min(10_000, remaining),
      (reason) => {
        failures?.push(`入口${index + 1}: ${reason}`);
      },
    );
    if (!result) {
      continue;
    }

    let finalOrigin = origin;
    try {
      finalOrigin = new URL(result.finalUrl).origin;
    } catch {}

    return {
      origin: finalOrigin,
      html: result.html,
      finalUrl: result.finalUrl,
    };
  }

  return null;
}

export async function searchFromXgcartoon(
  apiSite: ApiSite,
  query: string,
  signal?: AbortSignal,
): Promise<SearchResult[]> {
  if (!query.trim()) {
    return [];
  }

  const origins = getXgcartoonOrigins(apiSite);
  const searchPath = `/search?q=${encodeURIComponent(query)}`;
  const failures: string[] = [];

  try {
    const result = await fetchXgcartoonHtmlFromOrigins(
      origins,
      searchPath,
      signal,
      undefined,
      failures,
    );
    if (signal?.aborted) return [];
    if (!result) {
      throw new Error(failures.join('; '));
    }

    const parsedResults = extractXgcartoonSearchResults(result.html);
    if (
      !parsedResults.length &&
      !/共\s*0\s*[条條]\s*搜索[结結]果/.test(result.html)
    ) {
      throw new Error(
        [
          ...failures,
          `入口${failures.length + 1}: 西瓜卡通搜索页无法解析`,
        ].join('; '),
      );
    }
    const results = parsedResults.filter((item) =>
      isTitleMatchedSearchQuery(item.title, query),
    );

    return results.map((item) => ({
      id: item.cartoonId,
      title: item.title,
      poster: toAbsoluteUrl(item.poster, result.origin),
      episodes: [],
      episodes_titles: [],
      source: apiSite.key,
      source_name: apiSite.name,
      class: item.tags.join(','),
      year: 'unknown',
      desc: item.author,
      type_name: '动漫',
      douban_id: 0,
    }));
  } catch (error) {
    if (error instanceof ResourceLimitError) throw error;
    if (signal?.aborted) return [];
    throw error;
  }
}

function extractXgcartoonTitle(html: string): string {
  const rawTitle =
    html.match(
      /<div class="detail-right__title"[\s\S]*?<h1[^>]*>([\s\S]*?)<\/h1>/,
    )?.[1] ||
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ||
    html.match(/<title>([^<]+)/)?.[1] ||
    '';

  return cleanHtmlTags(rawTitle)
    .replace(/^🍴/, '')
    .replace(/\s*免费高清卡通动漫在线看\s*-\s*西瓜卡通\s*$/i, '')
    .trim();
}

function extractXgcartoonPoster(html: string, origin: string): string {
  const rawPoster =
    html.match(
      /<div class="detail-sider"[\s\S]*?<amp-img[^>]+src="([^"]+)"/i,
    )?.[1] ||
    html.match(/<amp-img[^>]+src="([^"]*\/cover\/[^"]+)"/i)?.[1] ||
    '';

  return toAbsoluteUrl(rawPoster.replace(/&amp;/g, '&'), origin);
}

function extractXgcartoonDesc(html: string): string {
  const rawDesc =
    html.match(
      /<div class="detail-right__desc[^"]*"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/,
    )?.[1] || '';

  return cleanHtmlTags(rawDesc).trim();
}

function extractXgcartoonClass(html: string): string {
  return Array.from(
    html.matchAll(/<div class="tag tag-secondary"[^>]*>([\s\S]*?)<\/div>/g),
  )
    .map((match) => cleanHtmlTags(match[1]).trim())
    .filter(Boolean)
    .join(',');
}

export async function resolveXgcartoonEpisodeUrlByPath(
  apiSite: ApiSite,
  playPath: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const budget = createTimedAbortController(
    undefined,
    XGCARTOON_EPISODE_TIMEOUT_MS,
  );
  const requestSignal = AbortSignal.any([
    budget.signal,
    ...(signal ? [signal] : []),
  ]);
  let stage = '西瓜播放页';

  try {
    requestSignal.throwIfAborted();
    const origins = getXgcartoonOrigins(apiSite);
    const cartoonId = playPath.match(/^\/video\/([\w-]+)\//)?.[1] || '';
    const referer = toAbsoluteUrl(
      `/detail/${encodeURIComponent(cartoonId)}`,
      origins[0],
    );
    const failures: string[] = [];
    let result: { text: string; finalUrl: string } | undefined;
    for (const [index, origin] of origins.entries()) {
      requestSignal.throwIfAborted();
      try {
        result = await requestSourceText(
          stage,
          toAbsoluteUrl(playPath, origin),
          {
            headers: { ...BROWSER_HTML_HEADERS, Referer: referer },
            redirect: 'follow',
            signal: requestSignal,
            timeoutMs: 10_000,
          },
        );
        break;
      } catch (error) {
        if (requestSignal.aborted || error instanceof ResourceLimitError)
          throw error;
        failures.push(
          `入口${index + 1}: ${error instanceof Error ? error.message : `${stage}请求失败 (unknown)`}`,
        );
      }
    }
    requestSignal.throwIfAborted();
    if (!result) throw new Error(failures.join('; '));

    const videoId = extractXgcartoonPlayerVid(result.text);
    if (videoId) return buildXgcartoonPlaylistUrl(videoId);

    const chapterId = playPath.match(/^\/video\/[\w-]+\/([\w-]+)\.html$/)?.[1];
    if (!chapterId) throw new Error('西瓜播放页解析失败：缺少 chapter_id');
    if (!/<iframe\b[^>]*\bid=["']xgct_player_iframe["']/i.test(result.text)) {
      throw new Error('西瓜播放页解析失败：缺少视频 ID 或 xgct_player_iframe');
    }

    // 新版页面由脚本为无 src 的 iframe 请求访客播放地址。
    stage = '西瓜取址';
    const playerApiUrl = new URL(
      '/user/amp/content_pframe_url',
      result.finalUrl,
    );
    playerApiUrl.searchParams.set('chapter_id', chapterId);
    playerApiUrl.searchParams.set('level', 'low');
    playerApiUrl.searchParams.set('expires', '3600');
    requestSignal.throwIfAborted();
    const payload = await requestSourceJson(stage, playerApiUrl.toString(), {
      headers: { ...BROWSER_HTML_HEADERS, Referer: result.finalUrl },
      redirect: 'follow',
      signal: requestSignal,
      timeoutMs: 10_000,
    });
    requestSignal.throwIfAborted();
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('result' in payload) ||
      payload.result !== true ||
      !('data' in payload) ||
      typeof payload.data !== 'string'
    ) {
      throw new Error('西瓜取址解析失败：result 或 data 无效');
    }

    const resolvedVideoId = extractXgcartoonPlayerVid(payload.data);
    if (!resolvedVideoId) throw new Error('西瓜取址解析失败：缺少有效视频 ID');
    return buildXgcartoonPlaylistUrl(resolvedVideoId);
  } catch (error) {
    if (
      requestSignal.aborted &&
      requestSignal.reason === budget.signal.reason
    ) {
      throw new Error(`${stage}请求失败 (总预算超时，20 秒)`);
    }
    throw error;
  } finally {
    budget.cleanup();
  }
}

export async function getDetailFromXgcartoon(
  apiSite: ApiSite,
  id: string,
): Promise<SearchResult> {
  const { cartoonId } = parseXgcartoonVariantId(id);
  const origins = getXgcartoonOrigins(apiSite);
  const detailResult = await fetchXgcartoonHtmlFromOrigins(
    origins,
    `/detail/${encodeURIComponent(cartoonId)}`,
  );

  if (!detailResult) {
    throw new Error('详情页请求失败');
  }

  const { origin, html } = detailResult;
  const title = extractXgcartoonTitle(html) || cartoonId;
  const poster = extractXgcartoonPoster(html, origin);
  const desc = extractXgcartoonDesc(html);
  const className = extractXgcartoonClass(html);
  const variants = extractXgcartoonEpisodeVariants(html);

  if (variants.length === 0) {
    throw new Error('未提取到剧集');
  }

  const episodes: string[] = [];
  const episodesTitles: string[] = [];
  for (const variant of variants) {
    variant.episodes.forEach((entry, index) => {
      episodes.push(
        buildLazyEpisodeUrl(
          'xgcartoon',
          buildXgcartoonVideoPath(cartoonId, entry.chapterId),
        ),
      );
      episodesTitles.push(entry.title || `${index + 1}`);
    });
  }

  const episodeGroups = variants.map((variant) => ({
    label: variant.label,
    count: variant.episodes.length,
  }));

  return {
    id: cartoonId,
    title,
    poster,
    episodes,
    episodes_titles: episodesTitles,
    source: apiSite.key,
    source_name: apiSite.name,
    ...(episodeGroups.length > 1 && {
      episode_groups: episodeGroups,
      episode_group_kind: 'seasons',
    }),
    class: className,
    year: 'unknown',
    desc,
    type_name: '动漫',
    douban_id: 0,
  };
}
