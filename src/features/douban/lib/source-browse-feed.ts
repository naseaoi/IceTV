import type { SourceFeedItem } from '@/features/douban/lib/source-category-feed';

export interface SourceBrowseClass {
  id: number;
  pid: number;
  name: string;
}

export interface SourceBrowseOption {
  label: string;
  value: string;
}

interface SourceBrowsePageResponse {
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

type SourceBrowsePage = { items: SourceFeedItem[]; hasMore: boolean };

const NO_CLASSES: SourceBrowseClass[] = [];

// 分类表按源记在标签页内，筛选栏与列表请求共用；失败不记，重试时重新请求
const classesBySource = new Map<string, SourceBrowseClass[]>();
const pendingClasses = new Map<string, Promise<SourceBrowseClass[]>>();
const classListeners = new Set<() => void>();
// 父分类本身不挂影片时记住，之后默认选第一个子分类，二级选项省去「全部」
const emptyParents = new Set<string>();
const pendingPages = new Map<string, Promise<SourceBrowsePage>>();

export function subscribeSourceBrowseClasses(listener: () => void) {
  classListeners.add(listener);
  return () => {
    classListeners.delete(listener);
  };
}

export function isBrowseClassesKnown(source: string): boolean {
  return classesBySource.has(source);
}

export function getKnownBrowseClasses(source: string): SourceBrowseClass[] {
  return classesBySource.get(source) ?? NO_CLASSES;
}

export function loadSourceBrowseClasses(
  source: string,
): Promise<SourceBrowseClass[]> {
  const known = classesBySource.get(source);
  if (known) return Promise.resolve(known);
  const pending = pendingClasses.get(source);
  if (pending) return pending;
  const request = requestBrowseClasses(source)
    .then((classes) => {
      classesBySource.set(source, classes);
      classListeners.forEach((listener) => listener());
      return classes;
    })
    .finally(() => pendingClasses.delete(source));
  pendingClasses.set(source, request);
  return request;
}

async function requestBrowseClasses(
  source: string,
): Promise<SourceBrowseClass[]> {
  const response = await fetch(
    `/api/source-browse?${new URLSearchParams({ source })}`,
  );
  const data = (await response.json().catch(() => null)) as {
    classes?: SourceBrowseClass[];
    error?: string;
  } | null;
  if (!response.ok || !Array.isArray(data?.classes)) {
    throw new Error(data?.error || '分类加载失败');
  }
  return data.classes;
}

// 分类表里找不到父级的条目即顶级分类（部分源不带 type_pid）
export function getBrowseParents(
  classes: SourceBrowseClass[],
): SourceBrowseClass[] {
  const ids = new Set(classes.map((item) => item.id));
  return classes.filter((item) => item.pid === item.id || !ids.has(item.pid));
}

export function getBrowseChildren(
  classes: SourceBrowseClass[],
  parent: string,
): SourceBrowseClass[] {
  return classes.filter(
    (item) => String(item.pid) === parent && String(item.id) !== parent,
  );
}

export function resolveBrowsePrimary(
  classes: SourceBrowseClass[],
  primary: string,
): string {
  const parents = getBrowseParents(classes);
  return parents.some((item) => String(item.id) === primary)
    ? primary
    : String(parents[0]?.id ?? '');
}

export function getBrowsePrimaryOptions(
  classes: SourceBrowseClass[],
): SourceBrowseOption[] {
  return getBrowseParents(classes).map((item) => ({
    label: item.name,
    value: String(item.id),
  }));
}

export function getBrowseSecondaryOptions(
  source: string,
  classes: SourceBrowseClass[],
  primary: string,
): SourceBrowseOption[] {
  const children = getBrowseChildren(classes, primary).map((item) => ({
    label: item.name,
    value: String(item.id),
  }));
  if (children.length === 0) return [];
  return emptyParents.has(`${source}:${primary}`)
    ? children
    : [{ label: '全部', value: '' }, ...children];
}

// 空串表示父分类本身
export function getBrowseDefaultSecondary(
  source: string,
  classes: SourceBrowseClass[],
  primary: string,
): string {
  return getBrowseSecondaryOptions(source, classes, primary)[0]?.value ?? '';
}

export function getBrowseClassNames(
  classes: SourceBrowseClass[],
  primary: string,
  secondary: string,
): string[] {
  const names = [primary, secondary]
    .filter(Boolean)
    .map((id) => classes.find((item) => String(item.id) === id)?.name);
  return names.filter((name): name is string => Boolean(name));
}

function fetchBrowsePage(
  source: string,
  typeId: string,
  page: number,
): Promise<SourceBrowsePage> {
  const url = `/api/source-browse?${new URLSearchParams({
    source,
    t: typeId,
    page: String(page + 1),
  })}`;
  const pending = pendingPages.get(url);
  if (pending) return pending;
  const request = requestBrowsePage(source, url).finally(() =>
    pendingPages.delete(url),
  );
  pendingPages.set(url, request);
  return request;
}

async function requestBrowsePage(
  source: string,
  url: string,
): Promise<SourceBrowsePage> {
  const response = await fetch(url);
  const data = (await response
    .json()
    .catch(() => null)) as SourceBrowsePageResponse | null;
  if (!response.ok || !data || !Array.isArray(data.items)) {
    throw new Error(data?.error || '分类加载失败');
  }
  return {
    items: data.items.map((item) => ({
      id: item.id,
      title: item.title,
      poster: item.poster,
      rate: '',
      year: item.year,
      source,
      episodes: item.episodes,
    })),
    hasMore: (data.page ?? 0) < (data.pageCount ?? 0),
  };
}

// 首屏先补齐分类表与默认选项：父分类为空且有子分类时同一次加载改取第一个子分类
export async function fetchSourceBrowseFeed(
  source: string,
  primary: string,
  secondary: string,
  page: number,
): Promise<SourceBrowsePage & { primary: string; secondary: string }> {
  const classes = await loadSourceBrowseClasses(source);
  const resolvedPrimary = resolveBrowsePrimary(classes, primary);
  if (!resolvedPrimary) {
    return { items: [], hasMore: false, primary: '', secondary: '' };
  }
  const load = async (typeId: string, nextSecondary: string) => ({
    ...(await fetchBrowsePage(source, typeId, page)),
    primary: resolvedPrimary,
    secondary: nextSecondary,
  });
  if (page > 0 || secondary !== '') {
    return load(secondary || resolvedPrimary, secondary);
  }
  const fallback = getBrowseDefaultSecondary(source, classes, resolvedPrimary);
  if (fallback) return load(fallback, fallback);
  const parent = await load(resolvedPrimary, '');
  const firstChild = getBrowseChildren(classes, resolvedPrimary)[0];
  if (parent.items.length > 0 || !firstChild) return parent;
  emptyParents.add(`${source}:${resolvedPrimary}`);
  return load(String(firstChild.id), String(firstChild.id));
}
