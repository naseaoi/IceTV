import {
  getKnownSourceClasses,
  getSourceSecondaryOptions,
  isSourceParentEmpty,
} from '@/features/douban/lib/source-category-feed';
import type { RuntimeConfig } from '@/lib/runtime-config';

export type CustomCategory = RuntimeConfig['CUSTOM_CATEGORIES'][number];

// 分类页 URL 的 c 参数与源站分类的一级筛选值共用这一身份
export function getCustomCategoryId(category: CustomCategory): string {
  return `${category.type}:${category.query}`;
}

export function getCustomCategoryHref(category: CustomCategory): string {
  return `/douban?type=custom&c=${encodeURIComponent(getCustomCategoryId(category))}`;
}

export function getCustomCategoryName(category: CustomCategory): string {
  return category.name.trim() || category.query;
}

// 同名源站频道共用独立页；合并入口只含未独立显示的分类
export function scopeCustomCategories(
  categories: CustomCategory[],
  categoryId: string | null,
): CustomCategory[] {
  if (categoryId) {
    const match = categories.find(
      (category) => getCustomCategoryId(category) === categoryId,
    );
    if (!match) return [];
    if (match.type === 'source' && match.channel) {
      const name = getCustomCategoryName(match);
      return categories.filter(
        (category) =>
          category.type === 'source' &&
          category.channel &&
          getCustomCategoryName(category) === name,
      );
    }
    return [match];
  }
  return categories.filter((category) => !category.channel);
}

export function findSourceCategory(
  categories: CustomCategory[],
  primary: string,
): CustomCategory | undefined {
  return categories.find(
    (category) =>
      category.type === 'source' && getCustomCategoryId(category) === primary,
  );
}

// 豆瓣分类按电影、剧集分组，源站分类各自成组，顺序与后台一致
export function getCustomPrimaryOptions(
  categories: CustomCategory[],
): { label: string; value: string }[] {
  const options: { label: string; value: string }[] = [];
  if (categories.some((category) => category.type === 'movie')) {
    options.push({ label: '电影', value: 'movie' });
  }
  if (categories.some((category) => category.type === 'tv')) {
    options.push({ label: '剧集', value: 'tv' });
  }
  for (const category of categories) {
    if (category.type === 'source') {
      const name = getCustomCategoryName(category);
      const hasSameName = categories.some(
        (other) =>
          other !== category &&
          other.type === 'source' &&
          getCustomCategoryName(other) === name,
      );
      options.push({
        label: hasSameName ? category.sourceName || name : name,
        value: getCustomCategoryId(category),
      });
    }
  }
  return options;
}

// 空串表示父分类；已知父分类为空时与筛选选项共用第一个子分类
export function getCustomDefaultSecondary(
  categories: CustomCategory[],
  primary: string,
): string {
  const sourceCategory = findSourceCategory(categories, primary);
  if (sourceCategory) {
    return getSourceSecondaryOptions(
      getKnownSourceClasses(sourceCategory.query),
      isSourceParentEmpty(sourceCategory.query),
    )[0].value;
  }
  return categories.find((category) => category.type === primary)?.query ?? '';
}

export function isCustomSelectionAvailable(
  categories: CustomCategory[],
  primary: string,
  secondary: string,
): boolean {
  if (findSourceCategory(categories, primary)) {
    return (
      secondary !== '' || getCustomDefaultSecondary(categories, primary) === ''
    );
  }
  return categories.some(
    (category) => category.type === primary && category.query === secondary,
  );
}
