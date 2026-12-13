import { createHash } from 'node:crypto';

import { waitForSharedLoad } from '@/lib/concurrency';
import type { ApiSite } from '@/lib/config';
import { buildLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { parseSeriesStatus } from '@/lib/series-status';
import type { SearchResult } from '@/lib/types';
import { validateProxyUrlForRequest } from '@/lib/url-guard';
import { cleanHtmlTags, normalizeInlineText } from '@/lib/utils';

import { requestSourceJson } from './request.server';
import {
  createTimedAbortController,
  matchesSiteHost,
  NoPlayableEpisodesError,
} from './shared';

const KNOWN_HOSTS = ['y2s52n7.com', 'hkybqufgh.com'];
// 公开 App 协议常量，与用户凭据无关。
const SIGNING_KEY = 'cb808529bae6b6be45ecfab29a4889bc';
const episodeInflight = new Map<string, Promise<string | null>>();
type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? normalizeInlineText(value) : '';
}

function positiveId(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const id = String(value);
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? id : null;
}

export function isJinpaiSource(site: ApiSite): boolean {
  return KNOWN_HOSTS.some((host) => matchesSiteHost(site, host));
}

async function requestJinpai(
  site: ApiSite,
  path: string,
  params: Record<string, string>,
  signal?: AbortSignal,
): Promise<JsonObject> {
  const timestamp = String(Date.now());
  // 参数按调用方的协议顺序签名，keyword 保持原文；仅请求 URL 编码参数。
  const raw = Object.entries(params)
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const md5 = createHash('md5')
    .update(`${raw}&key=${SIGNING_KEY}&t=${timestamp}`)
    .digest('hex');
  const sign = createHash('sha1').update(md5).digest('hex');
  const response = object(
    await requestSourceJson(
      '金牌',
      `${new URL(site.api).origin}/api/mw-movie/anonymous/${path}?${new URLSearchParams(params)}`,
      {
        headers: {
          sign,
          T: timestamp,
          Deviceid: 'Deviceid',
          'User-Agent': 'okhttp/3.12.1',
        },
        signal,
      },
    ),
  );
  if (response?.code !== 200) throw new Error('金牌接口响应失败');
  const data = object(response.data);
  if (!data) throw new Error('金牌接口数据无效');
  return data;
}

function isAdult(item: JsonObject | null): boolean {
  return text(item?.vodClass).includes('伦理');
}

function toSearchResult(site: ApiSite, value: unknown): SearchResult | null {
  const item = object(value);
  if (!item) return null;
  const id = positiveId(item.vodId);
  const title = text(item.vodName);
  if (!id || !title) return null;
  const year = text(item.vodYear);
  const typeName = text(item.vodClass);
  return {
    id,
    title,
    poster: text(item.vodPic),
    episodes: [],
    episodes_titles: [],
    source: site.key,
    source_name: site.name,
    year: /^\d{4}$/.test(year) ? year : 'unknown',
    desc: cleanHtmlTags(text(item.vodBlurb) || text(item.vodContent)),
    type_name: typeName,
    class: typeName,
    // 金牌的 vodIsend 可靠：连载中为 0（如 `(3/8)`、`(1180集)`），完结与电影为 1。
    series_status:
      parseSeriesStatus({
        vod_remarks: item.vodRemarks,
        vod_isend: item.vodIsend,
        vod_total: item.vodTotal,
        vod_serial: item.vodSerial,
        type_name: typeName,
      }) ?? (item.vodIsend === 0 ? 'ongoing' : undefined),
    douban_id: 0,
  };
}

export async function searchFromJinpai(
  site: ApiSite,
  query: string,
  signal?: AbortSignal,
): Promise<SearchResult[]> {
  const data = await requestJinpai(
    site,
    'video/searchByWord',
    { keyword: query, pageNum: '1', pageSize: '8' },
    signal,
  );
  const list = object(data.result)?.list;
  if (!Array.isArray(list)) throw new Error('金牌搜索响应无效');
  const publicItems = list.filter((item) => !isAdult(object(item)));
  const results = publicItems
    .map((item) => toSearchResult(site, item))
    .filter((item): item is SearchResult => item !== null);
  if (publicItems.length > 0 && results.length === 0) {
    throw new Error('金牌搜索响应无效');
  }
  return results;
}

export async function getDetailFromJinpai(
  site: ApiSite,
  id: string,
): Promise<SearchResult> {
  if (!positiveId(id)) throw new Error('无效的金牌编号');
  const data = await requestJinpai(site, 'video/detail', { id });
  if (isAdult(data)) throw new Error('金牌作品不可用');
  const result = toSearchResult(site, data);
  if (!result || result.id !== id || !Array.isArray(data.episodeList)) {
    throw new Error('金牌详情响应无效');
  }
  if (!data.episodeList.length)
    throw new NoPlayableEpisodesError('金牌暂无可用剧集');
  const entries: Array<{ id: string; title: string; sort: number }> = [];
  const seen = new Set<string>();
  for (const value of data.episodeList) {
    const item = object(value);
    const nid = positiveId(item?.nid);
    const name = text(item?.name);
    const sort = item?.sort;
    if (
      !nid ||
      !name ||
      typeof sort !== 'number' ||
      !Number.isSafeInteger(sort) ||
      sort < 0 ||
      seen.has(nid)
    ) {
      continue;
    }
    seen.add(nid);
    entries.push({
      id: nid,
      title: /^\d+$/.test(name) ? `第${name}集` : name,
      sort,
    });
  }
  if (!entries.length) throw new Error('金牌剧集响应无效');
  entries.sort((a, b) => a.sort - b.sort);
  result.episodes = entries.map((item) =>
    buildLazyEpisodeUrl('jinpai', `/vod/${id}/episode/${item.id}`),
  );
  result.episodes_titles = entries.map((item) => item.title);
  result.episode_groups = [{ label: '在线播放', count: entries.length }];
  return result;
}

async function loadEpisodeUrl(
  site: ApiSite,
  id: string,
  nid: string,
): Promise<string | null> {
  // 共享 loader 自带预算；消费者取消只结束自己的等待。
  const budget = createTimedAbortController(undefined, 10_000);
  try {
    const data = await requestJinpai(
      site,
      'v2/video/episode/url',
      { id, nid },
      budget.signal,
    );
    if (!Array.isArray(data.list)) throw new Error('金牌取址响应无效');
    const rawUrl = object(data.list[0])?.url;
    if (rawUrl === undefined || rawUrl === null || rawUrl === '') return null;
    if (typeof rawUrl !== 'string') throw new Error('金牌播放地址无效');
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new Error('金牌播放地址无效');
    }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) {
      throw new Error('金牌播放地址无效');
    }
    const validation = await validateProxyUrlForRequest(url.href, {
      signal: budget.signal,
    });
    if (!validation.ok) throw new Error('金牌播放地址不可用');
    return validation.url;
  } catch (error) {
    if (budget.isTimeout()) throw new Error('金牌取址请求超时');
    throw error;
  } finally {
    budget.cleanup();
  }
}

export async function resolveJinpaiEpisodeUrlByPath(
  site: ApiSite,
  path: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const match = /^\/vod\/([1-9]\d*)\/episode\/([1-9]\d*)$/.exec(path);
  if (!match || !match.slice(1).every(positiveId)) {
    throw new Error('无效的金牌集数地址');
  }
  const [, id, nid] = match;
  const key = `${new URL(site.api).origin}${path}`;
  return waitForSharedLoad(() => {
    let pending = episodeInflight.get(key);
    if (!pending) {
      pending = loadEpisodeUrl(site, id, nid).finally(() => {
        episodeInflight.delete(key);
      });
      episodeInflight.set(key, pending);
    }
    return pending;
  }, signal);
}
