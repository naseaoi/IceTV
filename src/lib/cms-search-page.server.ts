import 'server-only';

import {
  type CmsSearchItem,
  buildCmsSearchUrl,
  mapCmsSearchItem,
  parseCmsSearchPayload,
} from '@/lib/cms-search.server';
import { type ApiSite, API_CONFIG } from '@/lib/config';
import {
  requestSourceJson,
  SourceJsonError,
  SourceStatusError,
} from '@/lib/downstream-sources/request.server';
import {
  readJsonLimited,
  UPSTREAM_METADATA_MAX_BYTES,
} from '@/lib/proxy-response-limits';
import {
  isTitleMatchedSearchQuery,
  normalizeSearchMatchText,
} from '@/lib/search-text';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import { getSourceCacheKey } from '@/lib/source-cache-key';
import type { SearchResult } from '@/lib/types';
import { fetchUpstream } from '@/lib/upstream-fetch.server';

type Failure = { failed: true; status?: number };
type Page = { results: SearchResult[]; pageCount: number; hasItems: boolean };
type Preference = { origin: string; failure: Failure };
const preferences = new Map<
  string,
  { value: Preference | null; expires: number }
>();

export function clearCmsSearchPreferencesForTests() {
  preferences.clear();
}

function remember(key: string, value: Preference | null) {
  preferences.delete(key);
  if (preferences.size >= 512)
    preferences.delete(preferences.keys().next().value!);
  preferences.set(key, {
    value,
    expires: Date.now() + (value ? 60 : 10) * 60_000,
  });
}

function playableResults(site: ApiSite, items: CmsSearchItem[]) {
  return items
    .map((item) => mapCmsSearchItem(site, item))
    .filter((item) => item.episodes.length > 0);
}

async function loadRegularPage(
  site: ApiSite,
  query: string,
  page: number,
  signal: AbortSignal,
): Promise<Page | Failure> {
  const url = buildCmsSearchUrl(site.api, query, page);
  const response = await fetchUpstream(url, {
    headers: API_CONFIG.search.headers,
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (signal.aborted) throw signal.reason;
    return { failed: true, status: response.status };
  }
  let payload: unknown;
  try {
    payload = await readJsonLimited(response, UPSTREAM_METADATA_MAX_BYTES);
  } catch (error) {
    if (!(error instanceof SyntaxError) || signal.aborted) throw error;
    return { failed: true };
  }
  if (signal.aborted) throw signal.reason;
  const data = parseCmsSearchPayload(payload);
  // 部分模糊搜索固定报 1000 条，即使首屏没有字面命中也属于正常搜索。
  if (
    !data ||
    (page === 1 &&
      data.total >= 10_000 &&
      !data.list.some((item) =>
        isTitleMatchedSearchQuery(item.vod_name, query),
      ))
  ) {
    return { failed: true };
  }
  return {
    results: playableResults(site, data.list),
    pageCount: data.pageCount,
    hasItems: data.list.length > 0,
  };
}

function parseSuggestIds(payload: unknown, query: string): string[] | null {
  if (!payload || typeof payload !== 'object') return null;
  const { code, list } = payload as Record<string, unknown>;
  if ((code !== 1 && code !== '1') || !Array.isArray(list)) return null;
  const keyword = normalizeSearchMatchText(query);
  const candidates: { id: string; rank: number }[] = [];
  for (const item of list) {
    if (
      typeof item?.name !== 'string' ||
      (typeof item.id !== 'number' && typeof item.id !== 'string')
    )
      continue;
    const id = String(item.id).trim();
    if (!/^\d+$/.test(id)) continue;
    const title = normalizeSearchMatchText(item.name);
    const rank =
      title === keyword
        ? 0
        : title.startsWith(keyword)
          ? 1
          : title.includes(keyword)
            ? 2
            : 3;
    candidates.push({ id, rank });
  }
  if (list.length && !candidates.length) return null;
  candidates.sort((a, b) => a.rank - b.rank);
  return [...new Set(candidates.map(({ id }) => id))].slice(0, 20);
}

async function loadDetails(site: ApiSite, ids: string[], signal: AbortSignal) {
  if (!ids.length) return [];
  const url = new URL(site.api);
  url.searchParams.delete('wd');
  url.searchParams.delete('pg');
  url.searchParams.set('ac', 'detail');
  url.searchParams.set('ids', ids.join(','));
  const data = parseCmsSearchPayload(
    await requestSourceJson('CMS 批量详情', url.toString(), {
      headers: API_CONFIG.detail.headers,
      signal,
    }),
  );
  if (!data) throw new Error('CMS 批量详情响应无效');
  const byId = new Map(data.list.map((item) => [String(item.vod_id), item]));
  const items = ids.flatMap((id) => byId.get(id) ?? []);
  if (!items.length) throw new Error('CMS 批量详情缺少匹配条目');
  return playableResults(site, items);
}

function suggestOrigins(site: ApiSite) {
  const origins = new Set([new URL(site.api).origin]);
  if (site.detail && URL.canParse(site.detail))
    origins.add(new URL(site.detail).origin);
  return origins;
}

export async function loadCmsSearchPage(
  site: ApiSite,
  query: string,
  page: number,
  signal: AbortSignal,
): Promise<Page | Failure> {
  if (signal.aborted) throw signal.reason;
  if (page !== 1) return loadRegularPage(site, query, page, signal);
  const key = getSourceCacheKey(site);
  const entry = preferences.get(key);
  if (entry && entry.expires <= Date.now()) preferences.delete(key);
  const cached = preferences.get(key)?.value;
  const regular =
    cached?.failure ?? (await loadRegularPage(site, query, page, signal));
  if (
    !('failed' in regular) ||
    (regular.status !== undefined && regular.status !== 403) ||
    cached === null
  )
    return regular;

  let unsupported = true;
  for (const origin of cached ? [cached.origin] : suggestOrigins(site)) {
    if (signal.aborted) throw signal.reason;
    let ids: string[] | null;
    try {
      const payload = await requestSourceJson(
        'CMS 搜索建议',
        `${origin}/index.php/ajax/suggest?mid=1&limit=100&wd=${encodeURIComponent(query)}`,
        { headers: API_CONFIG.search.headers, signal },
      );
      ids = parseSuggestIds(payload, query);
    } catch (error) {
      if (error instanceof ResourceLimitError || signal.aborted) throw error;
      if (
        !(error instanceof SourceJsonError) &&
        !(
          error instanceof SourceStatusError &&
          [403, 404, 405].includes(error.status)
        )
      )
        unsupported = false;
      continue;
    }
    if (!ids) continue;
    // 所有入口共用同一详情 API；详情失败并不能说明该站缺少 suggest。
    try {
      if (signal.aborted) throw signal.reason;
      const results = await loadDetails(site, ids, signal);
      if (signal.aborted) throw signal.reason;
      if (!cached) remember(key, { origin, failure: regular });
      return { results, pageCount: 1, hasItems: results.length > 0 };
    } catch (error) {
      if (error instanceof ResourceLimitError || signal.aborted) throw error;
      unsupported = false;
      break;
    }
  }
  if (signal.aborted) throw signal.reason;
  if (cached && preferences.get(key) === entry) preferences.delete(key);
  else if (!cached && unsupported && !preferences.has(key)) remember(key, null);
  return regular;
}
