import type { DoubanItem } from '@/lib/types';

export interface DoubanCategoryApiResponse {
  total: number;
  items: Array<{
    id: string;
    title: string;
    card_subtitle?: string;
    pic?: {
      large?: string;
      normal?: string;
    };
    rating?: {
      value?: number;
    };
  }>;
}

export interface DoubanListApiResponse {
  total?: number;
  subjects: Array<{
    id: string;
    title: string;
    card_subtitle?: string;
    cover: string;
    rate: string;
  }>;
}

export interface DoubanRecommendApiResponse {
  total: number;
  items: Array<{
    id: string;
    title: string;
    year: string;
    type: string;
    pic?: {
      large?: string;
      normal?: string;
    };
    rating?: {
      value?: number;
    };
  }>;
}

// 热门分类响应可能混入没有作品身份的条目；服务端首页与客户端补载共用此边界。
export function filterDoubanCategoryItems<
  T extends DoubanCategoryApiResponse['items'][number],
>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (
      !item ||
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      typeof item.title !== 'string' ||
      !item.title.trim() ||
      seen.has(item.id)
    ) {
      return false;
    }
    seen.add(item.id);
    return true;
  });
}

export function normalizeDoubanCategoryItems(
  items: DoubanCategoryApiResponse['items'],
): DoubanItem[] {
  return filterDoubanCategoryItems(items).map((item) => ({
    id: item.id,
    title: item.title,
    poster: item.pic?.normal || item.pic?.large || '',
    rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
    year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
  }));
}

export function normalizeDoubanListSubjects(
  subjects: DoubanListApiResponse['subjects'],
): DoubanItem[] {
  return subjects.map((item) => ({
    id: item.id,
    title: item.title,
    poster: item.cover,
    rate: item.rate,
    year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
  }));
}

export function normalizeDoubanRecommendItems(
  items: DoubanRecommendApiResponse['items'],
): DoubanItem[] {
  return items
    .filter((item) => item.type === 'movie' || item.type === 'tv')
    .map((item) => ({
      id: item.id,
      title: item.title,
      poster: item.pic?.normal || item.pic?.large || '',
      rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
      year: item.year,
    }));
}
