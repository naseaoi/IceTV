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

// 独立页只含指定分类；合并入口只含未独立显示的分类
export function scopeCustomCategories(
  categories: CustomCategory[],
  categoryId: string | null,
): CustomCategory[] {
  if (categoryId) {
    const match = categories.find(
      (category) => getCustomCategoryId(category) === categoryId,
    );
    return match ? [match] : [];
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
      options.push({
        label: getCustomCategoryName(category),
        value: getCustomCategoryId(category),
      });
    }
  }
  return options;
}

// 豆瓣分组默认第一个标签；源站分类默认父分类（空串表示全部）
export function getCustomDefaultSecondary(
  categories: CustomCategory[],
  primary: string,
): string {
  if (findSourceCategory(categories, primary)) return '';
  return categories.find((category) => category.type === primary)?.query ?? '';
}

export function isCustomSelectionAvailable(
  categories: CustomCategory[],
  primary: string,
  secondary: string,
): boolean {
  if (findSourceCategory(categories, primary)) return true;
  return categories.some(
    (category) => category.type === primary && category.query === secondary,
  );
}
