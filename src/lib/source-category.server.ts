import 'server-only';

import type { ActiveUserInfo } from '@/lib/api-auth';
import { getServerCacheBudget } from '@/lib/cache-budget-profile';
import {
  parseCmsSearchPayload,
  parseVodPlayUrl,
} from '@/lib/cms-search.server';
import {
  type ApiSite,
  getAvailableApiSites,
  getConfigForRead,
} from '@/lib/config';
import { getSpecialSourceAdapter } from '@/lib/downstream-sources/registry.server';
import { requestSourceJson } from '@/lib/downstream-sources/request.server';
import { createSharedServerCache } from '@/lib/shared-server-cache';
import { getSourceCacheKey } from '@/lib/source-cache-key';
import { parseSourceCategoryQuery } from '@/lib/source-category';
import { normalizeInlineText } from '@/lib/utils';

export interface SourceClass {
  id: number;
  pid: number;
  name: string;
}

interface SourceCategoryPage {
  items: {
    id: string;
    title: string;
    poster: string;
    year: string;
    episodes: number;
    remarks: string;
  }[];
  page: number;
  pageCount: number;
}

export class SourceCategoryError extends Error {
  constructor(
    readonly status: 400 | 403 | 404,
    message: string,
  ) {
    super(message);
    this.name = 'SourceCategoryError';
  }
}

const classesCache = createSharedServerCache<SourceClass[]>({
  name: 'source-classes-v1',
  ...getServerCacheBudget('search-empty-pages'),
  freshMs: 60 * 60 * 1000,
  staleMs: 0,
  shouldCache: (classes) => classes.length > 0,
});
const pagesCache = createSharedServerCache<SourceCategoryPage>({
  name: 'source-category-pages-v1',
  ...getServerCacheBudget('search-pages'),
  freshMs: 10 * 60 * 1000,
  staleMs: 0,
  // 父分类本身不挂影片的源每个新标签页都会先探测一次父分类，合法空页短暂共享以免逐个回源；
  // 失败由 loader 抛出，不进缓存
  getTtl: (page) => ({
    freshMs: page.items.length > 0 ? 10 * 60 * 1000 : 60 * 1000,
    staleMs: 0,
  }),
});

export function assertCategorySourceSupported(site: ApiSite): void {
  if (getSpecialSourceAdapter(site)) {
    throw new SourceCategoryError(400, '该源不支持按分类浏览');
  }
}

function parseInteger(value: unknown, min: number): number | null {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !/^\d+$/.test(value))
  )
    return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min ? number : null;
}

export function parseSourceClasses(value: unknown): SourceClass[] {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('无效分类表');
  const payload = value as Record<string, unknown>;
  if (
    !Array.isArray(payload.class) ||
    payload.success === false ||
    (payload.code !== undefined &&
      ![1, 200, '1', '200'].includes(payload.code as number | string))
  )
    throw new Error('无效分类表');
  return payload.class.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('无效分类条目');
    const row = entry as Record<string, unknown>;
    const id = parseInteger(row.type_id, 1);
    const pid = parseInteger(row.type_pid ?? 0, 0);
    if (id === null || pid === null || typeof row.type_name !== 'string')
      throw new Error('无效分类条目');
    return { id, pid, name: normalizeInlineText(row.type_name) };
  });
}

export function loadSourceClasses(site: ApiSite): Promise<SourceClass[]> {
  return classesCache.getOrLoad(getSourceCacheKey(site), async () => {
    const url = new URL(site.api);
    url.searchParams.set('ac', 'list');
    return parseSourceClasses(
      await requestSourceJson('源站分类', url.toString()),
    );
  });
}

export async function getAdminSourceClasses(sourceKey: string | null) {
  if (!sourceKey || sourceKey.length > 64)
    throw new SourceCategoryError(400, '缺少或无效的 source 参数');
  const config = await getConfigForRead();
  const site = config.SourceConfig.find((source) => source.key === sourceKey);
  if (!site) throw new SourceCategoryError(404, '源不存在');
  assertCategorySourceSupported(site);
  return { classes: await loadSourceClasses(site) };
}

function loadSourceCategoryPage(
  site: ApiSite,
  typeId: number,
  page: number,
): Promise<SourceCategoryPage> {
  const key = JSON.stringify([getSourceCacheKey(site), typeId, page]);
  return pagesCache.getOrLoad(key, async () => {
    const url = new URL(site.api);
    url.searchParams.set('ac', 'videolist');
    url.searchParams.set('t', String(typeId));
    if (page === 1) url.searchParams.delete('pg');
    else url.searchParams.set('pg', String(page));
    const data = parseCmsSearchPayload(
      await requestSourceJson('源站分类列表', url.toString()),
    );
    if (!data) throw new Error('无效分类列表');
    return {
      page,
      pageCount: data.pageCount,
      items: data.list.map((item) => ({
        id: String(item.vod_id),
        title: normalizeInlineText(item.vod_name),
        poster: typeof item.vod_pic === 'string' ? item.vod_pic : '',
        year:
          typeof item.vod_year === 'string'
            ? item.vod_year.match(/\d{4}/)?.[0] || ''
            : '',
        episodes:
          typeof item.vod_play_url === 'string'
            ? parseVodPlayUrl(item.vod_play_url).episodes.length
            : 0,
        remarks:
          typeof item.vod_remarks === 'string'
            ? normalizeInlineText(item.vod_remarks)
            : '',
      })),
    };
  });
}

export async function getSourceCategory(
  params: URLSearchParams,
  user: ActiveUserInfo,
) {
  const query = params.get('q') || '';
  const binding = parseSourceCategoryQuery(query);
  const config = await getConfigForRead();
  if (
    !binding ||
    !config.CustomCategories.some(
      (category) =>
        category.type === 'source' &&
        !category.disabled &&
        category.query === query,
    )
  ) {
    throw new SourceCategoryError(404, '分类不存在或已停用');
  }
  const sites = await getAvailableApiSites(
    user.username,
    config,
    user.userAccess,
  );
  const site = sites.find((entry) => entry.key === binding.sourceKey);
  if (!site) throw new SourceCategoryError(403, '无权访问该分类');
  assertCategorySourceSupported(site);
  const typeId = params.has('t')
    ? parseInteger(params.get('t'), 1)
    : binding.typeId;
  const page = params.has('page') ? parseInteger(params.get('page'), 1) : 1;
  if (typeId === null || page === null || page > 10000)
    throw new SourceCategoryError(400, '分类或页码参数格式错误');
  const allClasses = await loadSourceClasses(site);
  const children = allClasses.filter((entry) => entry.pid === binding.typeId);
  if (
    typeId !== binding.typeId &&
    !children.some((entry) => entry.id === typeId)
  )
    throw new SourceCategoryError(400, '分类不属于当前频道');
  const result = await loadSourceCategoryPage(site, typeId, page);
  return { classes: children.map(({ id, name }) => ({ id, name })), ...result };
}
