'use client';

import React, { useCallback, useEffect, useRef } from 'react';

import {
  type CustomCategory,
  findSourceCategory,
  getCustomPrimaryOptions,
} from '@/features/douban/lib/custom-categories';
import type { SourceCategoryClass } from '@/features/douban/lib/source-category-feed';

import {
  CapsuleSelector,
  useCapsuleIndicator,
  useSyncIndicator,
} from './CapsuleSelector';

interface DoubanCustomSelectorProps {
  customCategories: CustomCategory[];
  // 源站分类的子分类，随列表加载得到
  sourceClasses?: SourceCategoryClass[];
  // 独立分类页只有一个分类，不显示一级筛选
  hidePrimary?: boolean;
  primarySelection?: string;
  secondarySelection?: string;
  onPrimaryChange: (value: string) => void;
  onSecondaryChange: (value: string) => void;
}

const NO_CLASSES: SourceCategoryClass[] = [];

const DoubanCustomSelector: React.FC<DoubanCustomSelectorProps> = ({
  customCategories,
  sourceClasses = NO_CLASSES,
  hidePrimary = false,
  primarySelection,
  secondarySelection,
  onPrimaryChange,
  onSecondaryChange,
}) => {
  const primary = useCapsuleIndicator();
  const secondary = useCapsuleIndicator();

  // 二级选择器滚动容器的ref
  const secondaryScrollContainerRef = useRef<HTMLDivElement>(null);

  const primaryOptions = React.useMemo(
    () => getCustomPrimaryOptions(customCategories),
    [customCategories],
  );

  // 豆瓣分组列出该组标签；源站分类列出全部与子分类
  const secondaryOptions = React.useMemo(() => {
    if (!primarySelection) return [];
    if (findSourceCategory(customCategories, primarySelection)) {
      return sourceClasses.length > 0
        ? [
            { label: '全部', value: '' },
            ...sourceClasses.map((item) => ({
              label: item.name,
              value: String(item.id),
            })),
          ]
        : [];
    }
    const group = customCategories.filter(
      (cat) => cat.type === primarySelection,
    );
    if (hidePrimary && group.length <= 1) return [];
    return group.map((cat) => ({
      label: cat.name || cat.query,
      value: cat.query,
    }));
  }, [customCategories, hidePrimary, primarySelection, sourceClasses]);

  // 同步指示器位置
  useSyncIndicator(
    primaryOptions,
    primarySelection,
    primaryOptions[0]?.value ?? '',
    primary.updatePosition,
  );
  useSyncIndicator(
    secondaryOptions,
    secondarySelection,
    secondaryOptions[0]?.value ?? '',
    secondary.updatePosition,
  );

  // 处理二级选择器的鼠标滚轮事件（原生 DOM 事件）
  const handleSecondaryWheel = useCallback((e: WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const container = secondaryScrollContainerRef.current;
    if (container) {
      container.scrollLeft += e.deltaY * 2;
    }
  }, []);

  // 添加二级选择器的鼠标滚轮事件监听器
  useEffect(() => {
    const scrollContainer = secondaryScrollContainerRef.current;
    const capsuleContainer = secondary.containerRef.current;

    if (scrollContainer && capsuleContainer && secondaryOptions.length > 0) {
      scrollContainer.addEventListener('wheel', handleSecondaryWheel, {
        passive: false,
      });
      capsuleContainer.addEventListener('wheel', handleSecondaryWheel, {
        passive: false,
      });

      return () => {
        scrollContainer.removeEventListener('wheel', handleSecondaryWheel);
        capsuleContainer.removeEventListener('wheel', handleSecondaryWheel);
      };
    }
  }, [handleSecondaryWheel, secondaryOptions, secondary.containerRef]);

  if (!customCategories || customCategories.length === 0) {
    return null;
  }

  return (
    <div>
      <div className='flex flex-col items-start gap-3 md:flex-row md:flex-wrap md:items-center md:gap-2'>
        {/* 一级选择器 */}
        {!hidePrimary && (
          <div className='max-w-full overflow-x-auto'>
            <CapsuleSelector
              options={primaryOptions}
              activeValue={primarySelection || primaryOptions[0]?.value}
              onChange={onPrimaryChange}
              containerRef={primary.containerRef}
              buttonRefs={primary.buttonRefs}
              indicatorStyle={primary.indicatorStyle}
            />
          </div>
        )}

        {/* 二级选择器 */}
        {secondaryOptions.length > 0 && (
          <div
            ref={secondaryScrollContainerRef}
            className='max-w-full overflow-x-auto'
          >
            <CapsuleSelector
              options={secondaryOptions}
              activeValue={secondarySelection || secondaryOptions[0]?.value}
              onChange={onSecondaryChange}
              containerRef={secondary.containerRef}
              buttonRefs={secondary.buttonRefs}
              indicatorStyle={secondary.indicatorStyle}
            />
          </div>
        )}
      </div>
    </div>
  );
};

export default DoubanCustomSelector;
