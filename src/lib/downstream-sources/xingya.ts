import { waitForSharedLoad } from '@/lib/concurrency';
import type { ApiSite } from '@/lib/config';
import { buildLazyEpisodeUrl } from '@/lib/lazy-episodes';
import {
  type SourceCategoryPage,
  type SourceClass,
  SourceCategoryError,
} from '@/lib/source-category';
import type { SearchResult } from '@/lib/types';
import { validateProxyUrlForRequest } from '@/lib/url-guard';
import { cleanHtmlTags, normalizeInlineText } from '@/lib/utils';

import { requestSourceJson } from './request.server';
import {
  createTimedAbortController,
  matchesSiteHost,
  NoPlayableEpisodesError,
} from './shared';

const API_ORIGIN = 'https://app.whjzjx.cn';
const LOGIN_URL = 'https://u.shytkjgs.com/user/v1/account/login';
const TIMEOUT_MS = 10_000;
const TOKEN_MARGIN_MS = 5 * 60 * 1000;
const TOKEN_FALLBACK_MS = 24 * 60 * 60 * 1000;
const VIDEO_EXPIRY_MARGIN_MS = 10 * 60 * 1000;
type JsonObject = Record<string, unknown>;
type Session = { token: string; expiresAt: number };
let deviceId: string | undefined;
let session: Session | undefined;
let loginInflight: Promise<Session> | undefined;
const detailInflight = new Map<string, Promise<JsonObject>>();

function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('星芽返回的数据格式无效');
  }
  return value as JsonObject;
}

function text(value: unknown): string {
  return typeof value === 'string' ? normalizeInlineText(value) : '';
}

function parseId(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const id = String(value);
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? id : null;
}

function positiveId(value: unknown): string {
  const id = parseId(value);
  if (!id) throw new Error('星芽返回的编号无效');
  return id;
}

export function isXingyaSource(site: ApiSite): boolean {
  return matchesSiteHost(site, 'app.whjzjx.cn');
}

function headers(): Record<string, string> {
  deviceId ??= crypto.randomUUID().replace(/-/g, '');
  return {
    'x-app-id': '7',
    platform: '1',
    device_id: deviceId,
    uuid: `randomUUID_${crypto.randomUUID()}`,
    'User-Agent': 'okhttp/4.10.0',
  };
}

function tokenExpiresAt(token: string): number {
  try {
    const payload = object(
      JSON.parse(
        Buffer.from(token.split('.')[1], 'base64url').toString('utf8'),
      ),
    );
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {
    // exp 仅用于提前刷新；无法解码时按保守期限复用，由业务码兜底失效。
  }
  return Date.now() + TOKEN_FALLBACK_MS;
}

async function login(): Promise<Session> {
  const requestHeaders = headers();
  const now = String(Date.now());
  const response = object(
    await requestSourceJson('星芽登录', LOGIN_URL, {
      method: 'POST',
      headers: {
        ...requestHeaders,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        device: requestHeaders.device_id,
        install_first_open: 'false',
        first_install_time: now,
        last_update_time: now,
        report_link_url: '',
      }).toString(),
    }),
  );
  const data = response.data;
  const token =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as JsonObject).token
      : undefined;
  if (response.code !== 'ok' || typeof token !== 'string' || !token.trim()) {
    throw new Error('星芽匿名登录失败');
  }
  session = { token, expiresAt: tokenExpiresAt(token) };
  return session;
}

function getSession(signal: AbortSignal): Promise<Session> {
  return waitForSharedLoad(() => {
    if (session && session.expiresAt > Date.now() + TOKEN_MARGIN_MS) {
      return Promise.resolve(session);
    }
    // 登录由全部消费者共享，并保留自身的 10 秒回源上限；单个消费者取消只退出等待。
    loginInflight ??= login().finally(() => {
      loginInflight = undefined;
    });
    return loginInflight;
  }, signal);
}

async function withBudget<T>(
  task: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
): Promise<T> {
  const budget = createTimedAbortController(parentSignal, TIMEOUT_MS);
  try {
    return await waitForSharedLoad(() => task(budget.signal), budget.signal);
  } catch (error) {
    if (budget.isTimeout()) throw new Error('星芽请求超时');
    throw error;
  } finally {
    budget.cleanup();
  }
}

async function requestXingya(
  path: string,
  signal: AbortSignal,
  body?: JsonObject,
): Promise<JsonObject> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await getSession(signal);
    if (signal.aborted) throw signal.reason;
    const response = object(
      await requestSourceJson('星芽', `${API_ORIGIN}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          ...headers(),
          authorization: current.token,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal,
      }),
    );
    if (response.code === 'Unauthorized') {
      // 迟到的旧请求只能使自己的 token 失效，不能清除并发请求刚刷新的会话。
      if (session?.token === current.token) session = undefined;
      if (attempt === 0) continue;
      throw new Error('星芽登录状态失效');
    }
    if (response.code !== 'ok') throw new Error('星芽接口响应失败');
    return object(response.data);
  }
  throw new Error('星芽登录状态失效');
}

function toSearchResult(site: ApiSite, value: unknown): SearchResult | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as JsonObject;
  const id = parseId(item.id);
  const title = text(item.title);
  if (!id || !title) return null;
  return {
    id,
    title,
    poster: text(item.cover_url),
    desc: cleanHtmlTags(text(item.introduction)),
    class: Array.isArray(item.classes)
      ? item.classes.map(text).filter(Boolean).join(',')
      : '',
    type_name: '短剧',
    year: 'unknown',
    source: site.key,
    source_name: site.name,
    episodes: [],
    episodes_titles: [],
    douban_id: 0,
  };
}

// 虚拟目录身份保持稳定；上游剧场及题材筛选参数当前不生效。
export const XINGYA_DIRECTORY_CLASS_ID = 1;
const DIRECTORY_PAGE_SIZE = 24;

export async function listXingyaClasses(): Promise<SourceClass[]> {
  return [{ id: XINGYA_DIRECTORY_CLASS_ID, pid: 0, name: '星芽目录' }];
}

export async function listXingyaCategoryPage(
  site: ApiSite,
  typeId: number,
  page: number,
  signal?: AbortSignal,
): Promise<SourceCategoryPage> {
  if (typeId !== XINGYA_DIRECTORY_CLASS_ID) {
    throw new SourceCategoryError(400, '星芽目录分类不存在');
  }
  return withBudget(async (signal) => {
    const data = await requestXingya(
      `/cloud/v2/theater/home_page?theater_class_id=1&type=1&class2_ids=0&page_num=${page}&page_size=${DIRECTORY_PAGE_SIZE}`,
      signal,
    );
    if (!Array.isArray(data.list) || typeof data.is_end !== 'boolean') {
      throw new SourceCategoryError(502, '星芽目录响应无效');
    }
    const items: SourceCategoryPage['items'] = [];
    const seen = new Set<string>();
    for (const entry of data.list) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      // 与搜索、详情共用身份与文本解析，分类入口不另造作品 ID。
      const result = toSearchResult(site, entry.theater);
      if (!result || seen.has(result.id)) continue;
      seen.add(result.id);
      let poster = '';
      try {
        const url = new URL(result.poster);
        if (/^https?:$/.test(url.protocol) && !url.username && !url.password) {
          poster = url.href;
        }
      } catch {
        // 缺失或无效的封面沿用卡片占位，不影响作品进入目录。
      }
      items.push({
        id: result.id,
        title: result.title,
        poster,
        year: '',
        episodes: Number(parseId(entry.theater.total) ?? 0),
        remarks: '',
      });
    }
    if (data.list.length > 0 && items.length === 0) {
      throw new SourceCategoryError(502, '星芽目录响应无有效作品');
    }
    return {
      items,
      page,
      // total 与实际末页条数不一致；只向无限滚动承诺是否还有下一页。
      pageCount: data.is_end || data.list.length === 0 ? page : page + 1,
    };
  }, signal);
}

export async function searchFromXingya(
  site: ApiSite,
  query: string,
  signal?: AbortSignal,
): Promise<SearchResult[]> {
  return withBudget(async (signal) => {
    const data = await requestXingya('/v3/search', signal, { text: query });
    const entries = object(data.theater).search_data;
    if (!Array.isArray(entries)) throw new Error('星芽搜索响应无效');
    const results = entries
      .map((item) => toSearchResult(site, item))
      .filter((item): item is SearchResult => item !== null);
    if (entries.length > 0 && results.length === 0)
      throw new Error('星芽搜索响应无效');
    return results;
  }, signal);
}

async function loadDetail(
  id: string,
  signal: AbortSignal,
): Promise<JsonObject> {
  const data = await requestXingya(
    `/v2/theater_parent/detail?theater_parent_id=${id}`,
    signal,
  );
  if (
    parseId(data.id) !== id ||
    !text(data.title) ||
    !Array.isArray(data.theaters)
  ) {
    throw new Error('星芽详情响应无效');
  }
  if (!data.theaters.length)
    throw new NoPlayableEpisodesError('星芽暂无可用剧集');
  return data;
}

function episodes(data: JsonObject): JsonObject[] {
  const entries = (data.theaters as unknown[]).map(object);
  const ids = new Set<string>();
  const numbers = new Set<number>();
  for (const item of entries) {
    const id = positiveId(item.id);
    if (
      parseId(item.parent_id) !== String(data.id) ||
      typeof item.num !== 'number' ||
      !Number.isSafeInteger(item.num) ||
      item.num <= 0 ||
      ids.has(id) ||
      numbers.has(item.num)
    ) {
      throw new Error('星芽剧集结构无效');
    }
    ids.add(id);
    numbers.add(item.num);
  }
  return entries.sort((a, b) => Number(a.num) - Number(b.num));
}

export async function getDetailFromXingya(
  site: ApiSite,
  id: string,
): Promise<SearchResult> {
  const dramaId = positiveId(id);
  return withBudget(async (signal) => {
    const data = await loadDetail(dramaId, signal);
    const result = toSearchResult(site, data)!;
    const entries = episodes(data);
    result.class = Array.isArray(data.class_two)
      ? data.class_two
          .map((item) => text(object(item).class_name))
          .filter(Boolean)
          .join(',')
      : '';
    for (const item of entries) {
      result.episodes.push(
        buildLazyEpisodeUrl('xingya', `/drama/${dramaId}/episode/${item.id}`),
      );
      result.episodes_titles.push(`第${item.num}集`);
    }
    return result;
  });
}

export async function resolveXingyaEpisodeUrlByPath(
  _site: ApiSite,
  path: string,
): Promise<string | null> {
  const match = /^\/drama\/([1-9]\d*)\/episode\/([1-9]\d*)$/.exec(path);
  if (!match || !match.slice(1).every((id) => parseId(id))) {
    throw new Error('无效的星芽集数地址');
  }
  const [, dramaId, episodeId] = match;
  return withBudget(async (signal) => {
    let pending = detailInflight.get(dramaId);
    if (!pending) {
      pending = withBudget((signal) => loadDetail(dramaId, signal)).finally(
        () => {
          detailInflight.delete(dramaId);
        },
      );
      detailInflight.set(dramaId, pending);
    }
    const data = await waitForSharedLoad(() => pending!, signal);
    const episode = episodes(data).find(
      (item) => String(item.id) === episodeId,
    );
    if (!episode || typeof episode.son_video_url !== 'string') return null;
    if (!episode.son_video_url.trim())
      throw new NoPlayableEpisodesError('星芽暂无可用播放地址');
    // 详情只合并在途回源；到期以本次响应的明确字段为准，不猜测 CDN 签名参数。
    const rawExpiry = episode.video_expiry_time;
    const expiresAt =
      typeof rawExpiry === 'number'
        ? rawExpiry
        : typeof rawExpiry === 'string' && /^\d+$/.test(rawExpiry)
          ? Number(rawExpiry)
          : NaN;
    if (
      Number.isSafeInteger(expiresAt) &&
      expiresAt >= 0 &&
      expiresAt - Date.now() < VIDEO_EXPIRY_MARGIN_MS
    ) {
      throw new Error('星芽播放地址即将过期，请重试');
    }
    let url: URL;
    try {
      url = new URL(text(episode.son_video_url));
    } catch {
      throw new Error('星芽返回的播放地址无效');
    }
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      !/\.mp4$/i.test(url.pathname)
    ) {
      throw new Error('星芽返回的播放地址无效');
    }
    url.protocol = 'https:';
    const validation = await validateProxyUrlForRequest(url.href, { signal });
    if (!validation.ok) throw new Error('星芽播放地址不可用');
    return validation.url;
  });
}
