'use client';

import React, { type ReactNode } from 'react';

import {
  type CustomCategory,
  type CustomSelectorOption,
  resolveCustomSelectorOptions,
} from '@/features/douban/lib/custom-categories';
import type { SourceCategoryClass } from '@/features/douban/lib/source-category-feed';

import { CapsuleFilterRows } from './CapsuleFilterRows';
import Select from './Select';

interface DoubanCustomSelectorProps {
  customCategories: CustomCategory[];
  // 源站分类的子分类，随列表加载得到
  sourceClasses?: SourceCategoryClass[];
  // 独立多源频道的子分类尚未取得时，下拉右侧以同高占位撑住胶囊行
  secondaryPending?: boolean;
  // 独立分类页；只有一个分类时不显示一级筛选
  standalone?: boolean;
  // 游客不展示源站二级筛选
  canAccessSources?: boolean;
  primarySelection?: string;
  secondarySelection?: string;
  leading?: ReactNode;
  onPrimaryChange: (value: string) => void;
  onSecondaryChange: (value: string) => void;
}

const NO_CLASSES: SourceCategoryClass[] = [];
const NO_OPTIONS: CustomSelectorOption[] = [];
const ignoreSelection = () => undefined;

const DoubanCustomSelector: React.FC<DoubanCustomSelectorProps> = ({
  customCategories,
  sourceClasses = NO_CLASSES,
  secondaryPending = false,
  standalone = false,
  canAccessSources = true,
  primarySelection,
  secondarySelection,
  leading,
  onPrimaryChange,
  onSecondaryChange,
}) => {
  const resolved = React.useMemo(
    () =>
      resolveCustomSelectorOptions({
        categories: customCategories,
        primarySelection,
        standalone,
        canAccessSources,
        sourceClasses,
      }),
    [
      canAccessSources,
      customCategories,
      primarySelection,
      sourceClasses,
      standalone,
    ],
  );

  if (!resolved) {
    return null;
  }

  if (resolved.primaryAsSelect) {
    const activePrimary =
      primarySelection || resolved.primaryOptions[0]?.value || '';
    return (
      <CapsuleFilterRows
        primaryOptions={resolved.secondaryOptions}
        secondaryOptions={NO_OPTIONS}
        primaryPending={secondaryPending}
        leading={
          <Select
            variant='pill'
            ariaLabel='源站'
            value={activePrimary}
            onChange={onPrimaryChange}
            options={resolved.primaryOptions}
            className='shrink-0'
          />
        }
        primarySelection={secondarySelection}
        onPrimaryChange={onSecondaryChange}
        onSecondaryChange={ignoreSelection}
      />
    );
  }

  return (
    <CapsuleFilterRows
      primaryOptions={resolved.primaryOptions}
      secondaryOptions={resolved.secondaryOptions}
      hidePrimary={resolved.hidePrimary}
      leading={leading}
      primarySelection={primarySelection}
      secondarySelection={secondarySelection}
      onPrimaryChange={onPrimaryChange}
      onSecondaryChange={onSecondaryChange}
    />
  );
};

export default DoubanCustomSelector;
