import { loadCmsSearchPage } from '@/lib/cms-search-page.server';
import type { ApiSite } from '@/lib/config';
import { getSpecialSourceAdapter } from '@/lib/downstream-sources/registry.server';
import { searchWithScriptFallback } from '@/lib/search-script-fallback';
import { isTitleMatchedSearchQuery } from '@/lib/search-text';

async function validateSourceSearchQuery(
  site: ApiSite,
  query: string,
  signal: AbortSignal,
): Promise<'valid' | 'no_results'> {
  const search = getSpecialSourceAdapter(site)?.search;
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
  return results.some((item) => isTitleMatchedSearchQuery(item.title, query))
    ? 'valid'
    : 'no_results';
}

export async function validateSourceSearch(
  site: ApiSite,
  query: string,
  signal: AbortSignal,
): Promise<'valid' | 'no_results'> {
  return searchWithScriptFallback(
    query,
    (keyword) => validateSourceSearchQuery(site, keyword, signal),
    (status) => status === 'valid',
    signal,
  );
}
