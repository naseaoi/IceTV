export type KnownDoubanType = 'movie' | 'tv' | 'show' | 'anime' | 'custom';
export type DoubanType = KnownDoubanType | string;

const DOUBAN_TYPES = new Set<KnownDoubanType>([
  'movie',
  'tv',
  'show',
  'anime',
  'custom',
]);

export function normalizeDoubanType(
  value: string | string[] | null | undefined,
): KnownDoubanType {
  return typeof value === 'string' && DOUBAN_TYPES.has(value as KnownDoubanType)
    ? (value as KnownDoubanType)
    : 'movie';
}

export function getDoubanPageTitle(type: DoubanType): string {
  return type === 'movie'
    ? '电影'
    : type === 'tv'
      ? '剧集'
      : type === 'anime'
        ? '动漫'
        : type === 'show'
          ? '综艺'
          : '自定义';
}

export function getDoubanActivePath(
  type: DoubanType,
  categoryId?: string | null,
): string {
  const params = new URLSearchParams();
  if (type) params.set('type', type);
  if (categoryId) params.set('c', categoryId);
  const queryString = params.toString();
  return `/douban${queryString ? `?${queryString}` : ''}`;
}
