import 'server-only';

import type { ActiveUserInfo } from '@/lib/api-auth';
import { getServerCacheBudget } from '@/lib/cache-budget-profile';
import {
  type CategoryHealthSampleContext,
  recordCategoryHealthSample,
  shouldRecordCategoryError,
} from '@/lib/category-health.server';
import { CATEGORY_HEALTH_TIMEOUT_MS } from '@/lib/category-health-policy';
import type { CategoryHealthCheckResult } from '@/lib/category-health-types';
import {
  parseCmsSearchPayload,
  parseVodPlayUrl,
} from '@/lib/cms-search.server';
import {
  type ApiSite,
  getAvailableApiSites,
  getConfigForRead,
  getConfigFresh,
} from '@/lib/config';
import { getSpecialSourceAdapter } from '@/lib/downstream-sources/registry.server';
import { requestSourceJson } from '@/lib/downstream-sources/request.server';
import { createTimedAbortController } from '@/lib/downstream-sources/shared';
import { createSharedServerCache } from '@/lib/shared-server-cache';
import { supportsSourceCategories } from '@/lib/source-browse-config.server';
import { getSourceCacheKey } from '@/lib/source-cache-key';
import {
  type SourceCategoryPage,
  type SourceClass,
  parseSourceCategoryQuery,
  SourceCategoryError,
} from '@/lib/source-category';
import { normalizeInlineText } from '@/lib/utils';
import { yellowWords } from '@/lib/yellow';

export { type SourceClass, SourceCategoryError } from '@/lib/source-category';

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
  if (!supportsSourceCategories(site)) {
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

async function fetchSourceClasses(
  site: ApiSite,
  signal?: AbortSignal,
): Promise<SourceClass[]> {
  const categories = getSpecialSourceAdapter(site)?.categories;
  if (categories) return categories.listClasses(site, signal);
  const url = new URL(site.api);
  url.searchParams.set('ac', 'list');
  return parseSourceClasses(
    await requestSourceJson('源站分类', url.toString(), { signal }),
  );
}

export function loadSourceClasses(
  site: ApiSite,
  sample?: CategoryHealthSampleContext,
): Promise<SourceClass[]> {
  return classesCache.getOrLoad(getSourceCacheKey(site), async () => {
    try {
      return await fetchSourceClasses(site);
    } catch (error) {
      // 分类表失败会阻断第一页；只在真实 loader 内记录一次，不按等待者重复计数。
      if (sample && shouldRecordCategoryError(error, sample.signal)) {
        await recordCategoryHealthSample(sample, 'error', 0);
      }
      throw error;
    }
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

async function fetchSourceCategoryPage(
  site: ApiSite,
  typeId: number,
  page: number,
  signal?: AbortSignal,
): Promise<SourceCategoryPage> {
  const categories = getSpecialSourceAdapter(site)?.categories;
  if (categories) return categories.listPage(site, typeId, page, signal);
  const url = new URL(site.api);
  url.searchParams.set('ac', 'videolist');
  url.searchParams.set('t', String(typeId));
  if (page === 1) url.searchParams.delete('pg');
  else url.searchParams.set('pg', String(page));
  const data = parseCmsSearchPayload(
    await requestSourceJson('源站分类列表', url.toString(), { signal }),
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
}

function loadSourceCategoryPage(
  site: ApiSite,
  typeId: number,
  page: number,
  sample?: CategoryHealthSampleContext,
  skipEmptySample = false,
): Promise<SourceCategoryPage> {
  const key = JSON.stringify([getSourceCacheKey(site), typeId, page]);
  return pagesCache.getOrLoad(key, async () => {
    const start = Date.now();
    // 缓存键可被多个绑定分类共享，样本归触发真实 loader 的请求，缓存命中与等待者不重复计数。
    try {
      const result = await fetchSourceCategoryPage(site, typeId, page);
      // 有子分类的空父页只是前台回退的中间结果，由实际子分类请求采样。
      if (sample && (result.items.length > 0 || !skipEmptySample))
        await recordCategoryHealthSample(
          sample,
          result.items.length ? 'ok' : 'empty',
          Date.now() - start,
        );
      return result;
    } catch (error) {
      if (sample && shouldRecordCategoryError(error, sample.signal)) {
        await recordCategoryHealthSample(sample, 'error', 0);
      }
      throw error;
    }
  });
}

export async function checkSourceCategory(
  query: string,
  signal?: AbortSignal,
  config?: Awaited<ReturnType<typeof getConfigForRead>>,
): Promise<CategoryHealthCheckResult> {
  const binding = parseSourceCategoryQuery(query);
  if (!binding) throw new SourceCategoryError(400, '源站分类参数格式错误');
  config ??= await getConfigFresh();
  if (
    !config.CustomCategories.some(
      (category) => category.type === 'source' && category.query === query,
    )
  ) {
    throw new SourceCategoryError(404, '分类不存在');
  }
  const site = config.SourceConfig.find(
    (source) => source.key === binding.sourceKey,
  );
  if (!site) throw new SourceCategoryError(404, '源不存在');
  assertCategorySourceSupported(site);
  signal?.throwIfAborted();
  const start = Date.now();
  const deadline = start + CATEGORY_HEALTH_TIMEOUT_MS;
  const deadlineError = new Error('Category check deadline exceeded');
  const budget = createTimedAbortController(signal, CATEGORY_HEALTH_TIMEOUT_MS);
  const assertWithinBudget = () => {
    budget.signal.throwIfAborted();
    if (Date.now() >= deadline) throw deadlineError;
  };
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(budget.signal.reason);
    budget.signal.addEventListener('abort', onAbort, { once: true });
  });
  const sample = { query, signal };
  try {
    // DNS 前置校验不消费 AbortSignal，竞速保证检测槽按时释放；迟到流程不接触采样。
    const load = async () => {
      const classes = await fetchSourceClasses(site, budget.signal);
      assertWithinBudget();
      let page = await fetchSourceCategoryPage(
        site,
        binding.typeId,
        1,
        budget.signal,
      );
      assertWithinBudget();
      const firstChild = classes.find((entry) => entry.pid === binding.typeId);
      // 与前台默认入口一致：父页为空时只回退首个直属子分类，不遍历片库。
      if (page.items.length === 0 && firstChild) {
        page = await fetchSourceCategoryPage(
          site,
          firstChild.id,
          1,
          budget.signal,
        );
        assertWithinBudget();
      }
      return page;
    };
    const page = await Promise.race([load(), aborted]);
    assertWithinBudget();
    const latencyMs = Date.now() - start;
    const outcome = page.items.length ? 'ok' : 'empty';
    await recordCategoryHealthSample(sample, outcome, latencyMs);
    return { query, outcome, latencyMs, itemCount: page.items.length };
  } catch (error) {
    if (signal?.aborted) throw error;
    const timedOut = budget.isTimeout() || error === deadlineError;
    if (!timedOut) {
      if (!shouldRecordCategoryError(error, signal)) throw error;
      await recordCategoryHealthSample(sample, 'error', 0);
    }
    return {
      query,
      outcome: 'error',
      latencyMs: Date.now() - start,
      itemCount: 0,
      error: timedOut ? '分类检测超时' : '源站分类暂时不可用',
    };
  } finally {
    budget.signal.removeEventListener('abort', onAbort);
    budget.cleanup();
  }
}

export async function getSourceCategory(
  params: URLSearchParams,
  user: ActiveUserInfo,
  signal?: AbortSignal,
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
  signal?.throwIfAborted();
  const sample = page === 1 ? { query, signal } : undefined;
  const allClasses = await loadSourceClasses(site, sample);
  const children = allClasses.filter((entry) => entry.pid === binding.typeId);
  if (
    typeId !== binding.typeId &&
    !children.some((entry) => entry.id === typeId)
  )
    throw new SourceCategoryError(400, '分类不属于当前频道');
  const result = await loadSourceCategoryPage(
    site,
    typeId,
    page,
    sample,
    typeId === binding.typeId && children.length > 0,
  );
  return { classes: children.map(({ id, name }) => ({ id, name })), ...result };
}

function filterBrowseClasses(classes: SourceClass[]) {
  const blocked = new Set<number>();
  const children = new Map<number, number[]>();
  for (const { id, pid, name } of classes) {
    if (yellowWords.some((word) => name.includes(word))) blocked.add(id);
    const siblings = children.get(pid);
    if (siblings) siblings.push(id);
    else children.set(pid, [id]);
  }
  // Set 遍历也覆盖新加入的后代，异常循环引用不会重复入队。
  for (const id of blocked) {
    for (const child of children.get(id) ?? []) blocked.add(child);
  }
  return classes.filter((entry) => !blocked.has(entry.id));
}

export async function getSourceBrowse(
  params: URLSearchParams,
  user: ActiveUserInfo,
) {
  const key = params.get('source')?.trim();
  if (!key) throw new SourceCategoryError(400, '缺少源站参数');
  const typeId = params.has('t') ? parseInteger(params.get('t'), 1) : undefined;
  const page = params.has('page') ? parseInteger(params.get('page'), 1) : 1;
  if (
    typeId === null ||
    page === null ||
    page > 10000 ||
    (typeId === undefined && params.has('page'))
  )
    throw new SourceCategoryError(400, '分类或页码参数格式错误');
  const config = await getConfigForRead();
  const sites = await getAvailableApiSites(
    user.username,
    config,
    user.userAccess,
  );
  const site = sites.find((entry) => entry.key === key);
  if (config.SiteConfig.EnableSourceBrowse === false)
    throw new SourceCategoryError(403, '站点未开放源站浏览');
  if (
    !site ||
    config.SourceConfig.find((entry) => entry.key === key)?.browseDisabled
  )
    throw new SourceCategoryError(403, '无权浏览该源站');
  assertCategorySourceSupported(site);
  const allClasses = await loadSourceClasses(site);
  const classes = config.SiteConfig.DisableYellowFilter
    ? allClasses
    : filterBrowseClasses(allClasses);
  if (typeId === undefined) return { classes };
  if (!classes.some((entry) => entry.id === typeId))
    throw new SourceCategoryError(400, '分类不存在');
  const children = classes.filter((entry) => entry.pid === typeId);
  const result = await loadSourceCategoryPage(
    site,
    typeId,
    page,
    undefined,
    children.length > 0,
  );
  return { classes: children.map(({ id, name }) => ({ id, name })), ...result };
}
