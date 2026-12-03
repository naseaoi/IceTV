'use client';

import React, { useCallback, useEffect, useRef } from 'react';

import {
  type CustomCategory,
  findSourceCategory,
  getCustomPrimaryOptions,
} from '@/features/douban/lib/custom-categories';
import {
  type SourceCategoryClass,
  getSourceSecondaryOptions,
  isSourceParentEmpty,
} from '@/features/douban/lib/source-category-feed';

import {
  CapsuleSelector,
  useCapsuleIndicator,
  useSyncIndicator,
} from './CapsuleSelector';

interface DoubanCustomSelectorProps {
  customCategories: CustomCategory[];
  // 源站分类的子分类，随列表加载得到
  sourceClasses?: SourceCategoryClass[];
  // 独立分类页；只有一个分类时不显示一级筛选
  standalone?: boolean;
  primarySelection?: string;
  secondarySelection?: string;
  onPrimaryChange: (value: string) => void;
  onSecondaryChange: (value: string) => void;
}

const NO_CLASSES: SourceCategoryClass[] = [];

const DoubanCustomSelector: React.FC<DoubanCustomSelectorProps> = ({
  customCategories,
  sourceClasses = NO_CLASSES,
  standalone = false,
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
  const hidePrimary = standalone && primaryOptions.length <= 1;

  const sourceCategory = findSourceCategory(
    customCategories,
    primarySelection ?? '',
  );
  const emptyParent = sourceCategory
    ? isSourceParentEmpty(sourceCategory.query)
    : false;

  // 子分类随列表到达，「全部」先占住这一行；空父分类改选子分类后保留行高
  const secondaryOptions = React.useMemo(() => {
    if (!primarySelection) return [];
    if (sourceCategory) {
      return getSourceSecondaryOptions(sourceClasses, emptyParent);
    }
    const group = customCategories.filter(
      (cat) => cat.type === primarySelection,
    );
    if (hidePrimary && group.length <= 1) return [];
    return group.map((cat) => ({
      label: cat.name || cat.query,
      value: cat.query,
    }));
  }, [
    customCategories,
    hidePrimary,
    primarySelection,
    sourceClasses,
    sourceCategory,
    emptyParent,
  ]);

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
          // 桌面端按固定基准宽度决定是否换行，子分类多少只影响横向滚动，不让整行在加载后折到第二行
          <div
            ref={secondaryScrollContainerRef}
            className='max-w-full overflow-x-auto md:min-w-0 md:grow md:basis-80'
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
