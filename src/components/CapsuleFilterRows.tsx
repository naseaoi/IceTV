'use client';

import { type ReactNode, useCallback, useEffect, useRef } from 'react';

import {
  CapsuleSelector,
  CapsuleSelectorPlaceholder,
  useCapsuleIndicator,
  useSyncIndicator,
} from './CapsuleSelector';

export interface CapsuleFilterOption {
  label: string;
  value: string;
}

interface CapsuleFilterRowsProps {
  primaryOptions: CapsuleFilterOption[];
  secondaryOptions: CapsuleFilterOption[];
  hidePrimary?: boolean;
  // 一级选项尚未取得（如源站分类表加载中），以同高占位撑住这一行
  primaryPending?: boolean;
  // 放在一级筛选左侧的控件（如分类范围下拉）
  leading?: ReactNode;
  primarySelection?: string;
  secondarySelection?: string;
  onPrimaryChange: (value: string) => void;
  onSecondaryChange: (value: string) => void;
}

const NO_OPTIONS: CapsuleFilterOption[] = [];

// 一级、二级两行胶囊；选项溢出时横向滚动，滚轮纵向滚动转为横向
export function CapsuleFilterRows({
  primaryOptions,
  secondaryOptions,
  hidePrimary = false,
  primaryPending = false,
  leading,
  primarySelection,
  secondarySelection,
  onPrimaryChange,
  onSecondaryChange,
}: CapsuleFilterRowsProps) {
  const primary = useCapsuleIndicator();
  const secondary = useCapsuleIndicator();
  const primaryScrollContainerRef = useRef<HTMLDivElement>(null);
  const secondaryScrollContainerRef = useRef<HTMLDivElement>(null);

  const effectivePrimary = primarySelection || primaryOptions[0]?.value || '';
  const effectiveSecondary =
    secondarySelection || secondaryOptions[0]?.value || '';

  useSyncIndicator(
    primaryPending || hidePrimary ? NO_OPTIONS : primaryOptions,
    effectivePrimary,
    primaryOptions[0]?.value ?? '',
    primary.updatePosition,
  );
  useSyncIndicator(
    secondaryOptions,
    effectiveSecondary,
    secondaryOptions[0]?.value ?? '',
    secondary.updatePosition,
  );

  const handleWheel = useCallback((e: WheelEvent) => {
    const container = e.currentTarget as HTMLDivElement | null;
    if (!container || container.scrollWidth <= container.clientWidth) return;
    e.preventDefault();
    e.stopPropagation();
    container.scrollLeft += e.deltaY * 2;
  }, []);

  const showPrimary = !hidePrimary || Boolean(leading);
  const hasPrimaryCapsules = showPrimary && !hidePrimary;
  const hasSecondaryCapsules = secondaryOptions.length > 0;

  useEffect(() => {
    const containers = [
      hasPrimaryCapsules ? primaryScrollContainerRef.current : null,
      hasSecondaryCapsules ? secondaryScrollContainerRef.current : null,
    ].filter((node): node is HTMLDivElement => node !== null);

    if (containers.length === 0) return;

    for (const container of containers) {
      container.addEventListener('wheel', handleWheel, { passive: false });
    }

    return () => {
      for (const container of containers) {
        container.removeEventListener('wheel', handleWheel);
      }
    };
  }, [handleWheel, hasPrimaryCapsules, hasSecondaryCapsules]);

  return (
    <div className='flex flex-col items-start gap-3 md:flex-row md:flex-wrap md:items-center md:gap-2'>
      {showPrimary && (
        <div className='flex max-w-full items-center gap-2'>
          {leading}
          {!hidePrimary && (
            // 胶囊容器须是横向滚动容器的直接子元素，选中项靠它滚入可视区
            <div
              ref={primaryScrollContainerRef}
              className='min-w-0 overflow-x-auto'
            >
              {primaryPending ? (
                <CapsuleSelectorPlaceholder />
              ) : (
                <CapsuleSelector
                  options={primaryOptions}
                  activeValue={effectivePrimary}
                  onChange={onPrimaryChange}
                  containerRef={primary.containerRef}
                  buttonRefs={primary.buttonRefs}
                  indicatorStyle={primary.indicatorStyle}
                />
              )}
            </div>
          )}
        </div>
      )}

      {hasSecondaryCapsules && (
        // 桌面端按固定基准宽度决定是否换行，子分类多少只影响横向滚动，不让整行在加载后折到第二行
        <div
          ref={secondaryScrollContainerRef}
          className='max-w-full overflow-x-auto md:min-w-0 md:grow md:basis-80'
        >
          <CapsuleSelector
            options={secondaryOptions}
            activeValue={effectiveSecondary}
            onChange={onSecondaryChange}
            containerRef={secondary.containerRef}
            buttonRefs={secondary.buttonRefs}
            indicatorStyle={secondary.indicatorStyle}
          />
        </div>
      )}
    </div>
  );
}
