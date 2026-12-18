import {
  type SourceCategoryClass,
  getKnownSourceClasses,
  getSourceSecondaryOptions,
  isSourceParentEmpty,
} from '@/features/douban/lib/source-category-feed';
import type { RuntimeConfig } from '@/lib/runtime-config';

export type CustomCategory = RuntimeConfig['CUSTOM_CATEGORIES'][number];

export interface CustomSelectorOption {
  label: string;
  value: string;
}

export interface ResolvedCustomSelector {
  primaryOptions: CustomSelectorOption[];
  secondaryOptions: CustomSelectorOption[];
  hidePrimary: boolean;
  // 独立源站多源频道：一级源站列表改用左侧下拉，子分类提升为右侧第一行胶囊
  primaryAsSelect: boolean;
}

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
    // 游客净化后同名 channel:false 与 channel:true 源站分类共享 source:<name>，优先匹配独立频道
    const match =
      categories.find(
        (category) =>
          category.channel && getCustomCategoryId(category) === categoryId,
      ) ??
      categories.find(
        (category) => getCustomCategoryId(category) === categoryId,
      );
    if (match) {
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
    // 游客源站频道链接为 source:<频道名>，登录后按频道名解析到该组源站分类
    if (categoryId.startsWith('source:')) {
      const name = categoryId.slice('source:'.length).trim();
      if (name) {
        return categories.filter(
          (category) =>
            category.type === 'source' &&
            category.channel &&
            getCustomCategoryName(category) === name,
        );
      }
    }
    return [];
  }
  return categories.filter((category) => !category.channel);
}

export function isSourceCategoryLocked(
  type: string,
  categories: CustomCategory[],
  primarySelection: string,
  categoryId: string | null,
  isAuthenticated: boolean,
  // 合并入口没有精选分类、只剩源站浏览时，游客同样先登录
  browseAvailable = false,
): boolean {
  return (
    !isAuthenticated &&
    type === 'custom' &&
    (Boolean(findSourceCategory(categories, primarySelection)) ||
      Boolean(categoryId?.startsWith('source:')) ||
      (!categoryId && categories.length === 0 && browseAvailable))
  );
}

export function resolveCustomSelectorOptions({
  categories,
  primarySelection = '',
  standalone = false,
  canAccessSources = true,
  sourceClasses = [],
}: {
  categories: CustomCategory[];
  primarySelection?: string;
  standalone?: boolean;
  canAccessSources?: boolean;
  sourceClasses?: SourceCategoryClass[];
}): ResolvedCustomSelector | null {
  if (categories.length === 0) return null;
  const primaryOptions = getCustomPrimaryOptions(categories);
  const allSources = categories.every((cat) => cat.type === 'source');
  if (standalone && allSources && !canAccessSources) {
    return null;
  }
  const hidePrimary = standalone && primaryOptions.length <= 1;
  const primaryAsSelect = standalone && allSources && primaryOptions.length > 1;
  const activePrimary =
    primarySelection ||
    (primaryAsSelect ? (primaryOptions[0]?.value ?? '') : '');

  let secondaryOptions: CustomSelectorOption[] = [];
  if (activePrimary) {
    const sourceCategory = findSourceCategory(categories, activePrimary);
    if (sourceCategory) {
      secondaryOptions = canAccessSources
        ? getSourceSecondaryOptions(
            sourceClasses,
            isSourceParentEmpty(sourceCategory.query),
          )
        : [];
    } else {
      const group = categories.filter((cat) => cat.type === activePrimary);
      if (!hidePrimary || group.length > 1) {
        secondaryOptions = group.map((cat) => ({
          label: cat.name || cat.query,
          value: cat.query,
        }));
      }
    }
  }

  if (hidePrimary && secondaryOptions.length === 0) {
    return null;
  }

  return { primaryOptions, secondaryOptions, hidePrimary, primaryAsSelect };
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
