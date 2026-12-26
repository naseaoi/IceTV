'use client';

import { useMemo, useSyncExternalStore } from 'react';

import { CapsuleFilterRows } from '@/components/CapsuleFilterRows';
import DoubanCustomSelector from '@/components/DoubanCustomSelector';
import Select from '@/components/Select';
import {
  type CustomCategory,
  findSourceCategory,
  getCustomPrimaryOptions,
} from '@/features/douban/lib/custom-categories';
import {
  getBrowsePrimaryOptions,
  getBrowseSecondaryOptions,
  getKnownBrowseClasses,
  isBrowseClassesKnown,
  resolveBrowsePrimary,
  subscribeSourceBrowseClasses,
} from '@/features/douban/lib/source-browse-feed';
import {
  type SourceCategoryClass,
  isSourceClassesKnown,
} from '@/features/douban/lib/source-category-feed';

export interface BrowseSourceOption {
  key: string;
  name: string;
}

const FEATURED_VALUE = '';
const NO_BROWSE_CLASSES: never[] = [];

export function useBrowseClasses(source: string) {
  return useSyncExternalStore(
    subscribeSourceBrowseClasses,
    () => (source ? getKnownBrowseClasses(source) : NO_BROWSE_CLASSES),
    () => NO_BROWSE_CLASSES,
  );
}

interface CustomCategoryFilterProps {
  categories: CustomCategory[];
  standalone: boolean;
  canAccessSources: boolean;
  // 当前浏览的源站，空串为精选
  source: string;
  browseSources: BrowseSourceOption[];
  primarySelection: string;
  secondarySelection: string;
  // 精选里源站分类的子分类
  sourceClasses?: SourceCategoryClass[];
  // 列表加载失败时分类表也没取到，不再显示占位
  loadFailed?: boolean;
  onSourceChange: (source: string) => void;
  onPrimaryChange: (value: string) => void;
  onSecondaryChange: (value: string) => void;
}

// 合并入口的筛选：左侧下拉在精选与各源站间切换，右侧为对应的分类胶囊
export function CustomCategoryFilter({
  categories,
  standalone,
  canAccessSources,
  source,
  browseSources,
  primarySelection,
  secondarySelection,
  sourceClasses,
  loadFailed = false,
  onSourceChange,
  onPrimaryChange,
  onSecondaryChange,
}: CustomCategoryFilterProps) {
  const browseClasses = useBrowseClasses(source);
  const scopeOptions = useMemo(
    () => [
      ...(categories.length > 0
        ? [{ label: '精选', value: FEATURED_VALUE }]
        : []),
      ...browseSources.map((item) => ({ label: item.name, value: item.key })),
    ],
    [browseSources, categories.length],
  );
  const leading = browseSources.length > 0 && (
    <Select
      variant='pill'
      ariaLabel='分类范围'
      value={source || FEATURED_VALUE}
      onChange={onSourceChange}
      options={scopeOptions}
      className='shrink-0'
    />
  );

  if (!source) {
    const activePrimary =
      primarySelection || getCustomPrimaryOptions(categories)[0]?.value || '';
    const sourceCategory = findSourceCategory(categories, activePrimary);
    const secondaryPending = Boolean(
      sourceCategory &&
      !loadFailed &&
      !isSourceClassesKnown(sourceCategory.query),
    );
    return (
      <DoubanCustomSelector
        customCategories={categories}
        sourceClasses={sourceClasses}
        secondaryPending={secondaryPending}
        standalone={standalone}
        canAccessSources={canAccessSources}
        primarySelection={primarySelection}
        secondarySelection={secondarySelection}
        leading={leading}
        onPrimaryChange={onPrimaryChange}
        onSecondaryChange={onSecondaryChange}
      />
    );
  }

  const primary = resolveBrowsePrimary(browseClasses, primarySelection);
  return (
    <CapsuleFilterRows
      primaryOptions={getBrowsePrimaryOptions(browseClasses)}
      secondaryOptions={getBrowseSecondaryOptions(
        source,
        browseClasses,
        primary,
      )}
      primaryPending={!loadFailed && !isBrowseClassesKnown(source)}
      leading={leading}
      primarySelection={primary}
      secondarySelection={secondarySelection}
      onPrimaryChange={onPrimaryChange}
      onSecondaryChange={onSecondaryChange}
    />
  );
}
