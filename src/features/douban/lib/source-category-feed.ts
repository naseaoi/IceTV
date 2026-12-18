import type { DoubanItem } from '@/lib/types';

export interface SourceCategoryClass {
  id: number;
  name: string;
}

export interface SourceFeedItem extends DoubanItem {
  source: string;
  episodes: number;
}

interface SourceCategoryResponse {
  classes?: SourceCategoryClass[];
  items?: {
    id: string;
    title: string;
    poster: string;
    year: string;
    episodes: number;
  }[];
  page?: number;
  pageCount?: number;
  error?: string;
}

// 子分类随列表一起返回；按分类记住，切换子分类时筛选行不会因新列表未到而消失
const classesByQuery = new Map<string, SourceCategoryClass[]>();
const emptyParents = new Set<string>();

export function isSourceParentEmpty(query: string): boolean {
  return emptyParents.has(query);
}

export function getSourceSecondaryOptions(
  classes: SourceCategoryClass[],
  emptyParent: boolean,
): { label: string; value: string }[] {
  const children = classes.map((item) => ({
    label: item.name,
    value: String(item.id),
  }));
  return emptyParent && children.length > 0
    ? children
    : [{ label: '全部', value: '' }, ...children];
}

export function isSourceClassesKnown(query: string): boolean {
  return classesByQuery.has(query);
}

export function getKnownSourceClasses(query: string): SourceCategoryClass[] {
  return classesByQuery.get(query) ?? [];
}

export function isSourceFeedItem(item: DoubanItem): item is SourceFeedItem {
  return typeof (item as Partial<SourceFeedItem>).source === 'string';
}

type SourceCategoryPage = { items: SourceFeedItem[]; hasMore: boolean };

// 挂载与配置到达都会重置列表并重发首屏；同一地址进行中的请求合并为一次
const pendingPages = new Map<string, Promise<SourceCategoryPage>>();

export function fetchSourceCategoryPage(
  sourceKey: string,
  query: string,
  subTypeId: string,
  page: number,
): Promise<SourceCategoryPage> {
  const params = new URLSearchParams({ q: query, page: String(page + 1) });
  if (subTypeId) params.set('t', subTypeId);
  const url = `/api/source-category?${params}`;
  const pending = pendingPages.get(url);
  if (pending) return pending;
  const request = requestSourceCategoryPage(sourceKey, query, url)
    .then((result) => {
      if (
        page === 0 &&
        !subTypeId &&
        result.items.length === 0 &&
        getKnownSourceClasses(query).length > 0
      ) {
        emptyParents.add(query);
      }
      return result;
    })
    .finally(() => pendingPages.delete(url));
  pendingPages.set(url, request);
  return request;
}

async function requestSourceCategoryPage(
  sourceKey: string,
  query: string,
  url: string,
): Promise<SourceCategoryPage> {
  const response = await fetch(url);
  const data = (await response
    .json()
    .catch(() => null)) as SourceCategoryResponse | null;
  if (!response.ok || !data || !Array.isArray(data.items)) {
    throw new Error(data?.error || '分类加载失败');
  }
  if (Array.isArray(data.classes)) {
    classesByQuery.set(query, data.classes);
  }
  return {
    items: data.items.map((item) => ({
      id: item.id,
      title: item.title,
      poster: item.poster,
      rate: '',
      year: item.year,
      source: sourceKey,
      episodes: item.episodes,
    })),
    hasMore: (data.page ?? 0) < (data.pageCount ?? 0),
  };
}
