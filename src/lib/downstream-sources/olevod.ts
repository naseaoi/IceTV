import { createHash } from 'node:crypto';
import { URL } from 'node:url';

import type { ApiSite } from '@/lib/config';
import { parseSeriesStatus } from '@/lib/series-status';
import type { SearchResult } from '@/lib/types';
import { cleanHtmlTags, normalizeInlineText } from '@/lib/utils';

import { requestSourceJson } from './request.server';
import {
  matchesSiteHost,
  NoPlayableEpisodesError,
  toAbsoluteUrl,
} from './shared';

const API_ORIGIN = 'https://api.olelive.com';
// 实测搜索返回的 upload/vod/... 相对路径在该静态域返回 200 image/jpeg。
const IMAGE_ORIGIN = 'https://static.olelive.com/';
const SEARCH_PAGE_SIZE = 12;
// 搜索条目只有分类编号，详情才带分类名；按 /v1/pub/vod/list/type 的一级分类映射，
// 两者共用同一结果。「VIP蓝光影院」是电影分区，按电影处理。
const TYPE_NAMES: Partial<Record<number, string>> = {
  1: '电影',
  2: '连续剧',
  3: '综艺',
  4: '动漫',
  6: '电影',
  14: '短剧',
};
const MOVIE_TYPE_IDS = new Set([1, 6]);
// 连续剧下的「短剧」子类，需标为短剧才能被内容类型识别。
const SHORT_DRAMA_SUBTYPE_ID = 1207;
// 「午夜影院」是成人分区，而该源按普通源配置，不进入搜索与详情。
const ADULT_TYPE_ID = 5;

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

function timestampSignature(): string {
  // 源站公开前端的秒级时间签名，每次回源重新计算，不是密钥。
  const timestamp = String(Math.floor(Date.now() / 1000));
  const bits = ['', '', '', ''];
  for (const char of timestamp) {
    const binary = char.charCodeAt(0).toString(2);
    bits[0] += binary.slice(2, 3);
    bits[1] += binary.slice(3, 4);
    bits[2] += binary.slice(4, 5);
    bits[3] += binary.slice(5);
  }
  const parts = bits.map((part) =>
    parseInt(part, 2).toString(16).padStart(3, '0'),
  );
  const hash = createHash('md5').update(timestamp).digest('hex');
  return (
    hash.slice(0, 3) +
    parts[0] +
    hash.slice(6, 11) +
    parts[1] +
    hash.slice(14, 19) +
    parts[2] +
    hash.slice(22, 27) +
    parts[3] +
    hash.slice(30)
  );
}

async function requestOlevod(path: string, signal?: AbortSignal) {
  return object(
    await requestSourceJson(
      '欧乐',
      `${API_ORIGIN}${path}?_vv=${timestampSignature()}`,
      { headers: { Accept: 'application/json' }, signal },
    ),
  );
}

export function isOlevodSource(site: ApiSite): boolean {
  return matchesSiteHost(site, 'olevod.com');
}

function typeName(item: JsonObject): string {
  if (item.typeId === SHORT_DRAMA_SUBTYPE_ID) return '短剧';
  return (
    (typeof item.typeId1 === 'number' ? TYPE_NAMES[item.typeId1] : '') ||
    text(item.typeId1Name)
  );
}

function toSearchResult(
  site: ApiSite,
  value: unknown,
  episodeCount?: number,
): SearchResult | null {
  const item = object(value);
  if (!item) return null;
  const id = positiveId(item.id);
  const title = text(item.name);
  if (!id || !title) return null;
  const year = String(item.year ?? '');
  const type_name = typeName(item);
  return {
    id,
    title,
    poster: toAbsoluteUrl(text(item.picThumb) || text(item.pic), IMAGE_ORIGIN),
    episodes: [],
    episodes_titles: [],
    source: site.key,
    source_name: site.name,
    year: /^\d{4}$/.test(year) ? year : 'unknown',
    desc: cleanHtmlTags(text(item.content) || text(item.blurb)),
    type_name,
    class: text(item.class),
    series_status: parseSeriesStatus({
      vod_remarks: text(item.remarks),
      type_name,
      episodeCount,
    }),
    douban_id: 0,
  };
}

export async function searchFromOlevod(
  site: ApiSite,
  query: string,
  signal?: AbortSignal,
): Promise<SearchResult[]> {
  const payload = await requestOlevod(
    // 上游每页最多返回 12 条，请求更大的值也按 12 截断。
    `/v1/pub/index/search/${encodeURIComponent(query)}/vod/0/1/${SEARCH_PAGE_SIZE}`,
    signal,
  );
  const data = object(payload?.data);
  const group = Array.isArray(data?.data)
    ? data.data.map(object).find((item) => item?.type === 'vod')
    : null;
  if (payload?.code === 0 && group?.list === null && group.total === 0) {
    return [];
  }
  if (payload?.code !== 0 || !Array.isArray(group?.list)) {
    throw new Error('欧乐搜索响应无效');
  }
  // 实测 46008、45746、6795 的搜索 vip=true，游客 /true 详情地址全空；
  // 普通电影与剧集 vip=false 有明文地址，画质“超清”本身不代表 VIP。
  const publicItems = group.list.filter((value) => {
    const item = object(value);
    return item?.vip !== true && item?.typeId1 !== ADULT_TYPE_ID;
  });
  const results = publicItems
    .map((item) => toSearchResult(site, item))
    .filter((item): item is SearchResult => item !== null);
  if (publicItems.length > 0 && results.length === 0) {
    throw new Error('欧乐搜索响应无效');
  }
  return results;
}

export async function getDetailFromOlevod(
  site: ApiSite,
  id: string,
): Promise<SearchResult> {
  if (!positiveId(id)) throw new Error('无效的欧乐编号');
  const payload = await requestOlevod(`/v1/pub/vod/detail/${id}/true`);
  const data = object(payload?.data);
  if (payload?.code !== 0 || !data || !Array.isArray(data.urls)) {
    throw new Error('欧乐详情响应无效');
  }
  if (data.typeId1 === ADULT_TYPE_ID) throw new Error('欧乐作品不可用');
  const episodes: string[] = [];
  const titles: string[] = [];
  const isMovie =
    typeof data.typeId1 === 'number' && MOVIE_TYPE_IDS.has(data.typeId1);
  for (const value of data.urls) {
    const episode = object(value);
    const url = text(episode?.url);
    if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) continue;
    // index 是列表序号而非集号：长篇动漫从「第904集」起列，综艺用日期或特辑名。
    const number = positiveId(episode?.index);
    episodes.push(url);
    titles.push(
      text(episode?.title) ||
        (isMovie ? '正片' : `第${number ?? episodes.length}集`),
    );
  }
  const result = toSearchResult(site, data, episodes.length);
  if (!result || result.id !== id) throw new Error('欧乐详情响应无效');
  if (!episodes.length) {
    const allEmpty = data.urls.every((value) => {
      const url = object(value)?.url;
      return typeof url === 'string' && !url.trim();
    });
    if (!allEmpty) throw new Error('欧乐剧集响应无效');
    throw new NoPlayableEpisodesError('欧乐暂无可播放剧集');
  }
  return { ...result, episodes, episodes_titles: titles };
}
