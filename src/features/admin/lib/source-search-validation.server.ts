import { loadCmsSearchPage } from '@/lib/cms-search-page.server';
import type { ApiSite } from '@/lib/config';
import {
  type SpecialSourceAdapter,
  getSourceSearchKeyword,
  getSpecialSourceAdapter,
} from '@/lib/downstream-sources/registry.server';
import { searchWithScriptFallback } from '@/lib/search-script-fallback';
import { isTitleMatchedSearchQuery } from '@/lib/search-text';

async function validateSourceSearchQuery(
  site: ApiSite,
  query: string,
  signal: AbortSignal,
  matchQuery: string,
  search?: SpecialSourceAdapter['search'],
): Promise<'valid' | 'no_results'> {
  const result = search
    ? await search(site, query, signal)
    : await loadCmsSearchPage(site, query, 1, signal);
  if (signal.aborted) throw signal.reason;
  if ('failed' in result) {
    throw new Error(
      result.status
        ? `源搜索请求失败 (${result.status})`
        : '源搜索响应无效或未开放搜索',
    );
  }
  const results = Array.isArray(result) ? result : result.results;
  return results.some((item) =>
    isTitleMatchedSearchQuery(item.title, matchQuery),
  )
    ? 'valid'
    : 'no_results';
}

export async function validateSourceSearch(
  site: ApiSite,
  query: string,
  signal: AbortSignal,
): Promise<'valid' | 'no_results'> {
  const adapter = getSpecialSourceAdapter(site);
  return searchWithScriptFallback(
    getSourceSearchKeyword(adapter, query),
    (keyword) =>
      validateSourceSearchQuery(site, keyword, signal, query, adapter?.search),
    (status) => status === 'valid',
    signal,
  );
}
