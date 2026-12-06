'use client';

import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  type VirtualizedGridLayoutConfig,
  getGridLayout,
} from '@/components/virtualized-grid/layout';

export type { VirtualizedGridLayoutConfig } from '@/components/virtualized-grid/layout';

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

interface VirtualizedGridProps<T> {
  items: T[];
  getKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
  layout?: VirtualizedGridLayoutConfig;
  overscanRows?: number;
  fallbackCount?: number;
  fallbackClassName: string;
  fallbackItemClassName?: string;
  // 还有后续页时传入：按实际列数补齐最后一行的空位，续页到达后原位换成卡片
  lastRowPlaceholder?: ReactNode;
}

interface GridMetrics {
  containerWidth: number;
  viewportWidth: number;
  viewportHeight: number;
  scrollY: number;
  containerTop: number;
}

const INITIAL_METRICS: GridMetrics = {
  containerWidth: 0,
  viewportWidth: 0,
  viewportHeight: 0,
  scrollY: 0,
  containerTop: 0,
};

function getScrollTop() {
  return (
    window.scrollY ||
    document.scrollingElement?.scrollTop ||
    document.documentElement.scrollTop ||
    document.body.scrollTop ||
    0
  );
}

export function VirtualizedGrid<T>({
  items,
  getKey,
  renderItem,
  layout,
  overscanRows = 2,
  fallbackCount = 30,
  fallbackClassName,
  fallbackItemClassName = 'w-full',
  lastRowPlaceholder,
}: VirtualizedGridProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [metrics, setMetrics] = useState<GridMetrics>(INITIAL_METRICS);

  // 挂载后在首帧绘制前同步测量尺寸与视口，避免先渲染 CSS 网格回退再切到绝对定位导致整组卡片重挂载闪烁
  useIsomorphicLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    let frameId: number | null = null;

    const readMetrics = () => {
      const scrollY = getScrollTop();
      const containerRect = container.getBoundingClientRect();
      const nextMetrics: GridMetrics = {
        containerWidth: containerRect.width,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        scrollY,
        containerTop: containerRect.top + scrollY,
      };

      setMetrics((current) => {
        if (
          current.containerWidth === nextMetrics.containerWidth &&
          current.viewportWidth === nextMetrics.viewportWidth &&
          current.viewportHeight === nextMetrics.viewportHeight &&
          current.scrollY === nextMetrics.scrollY &&
          current.containerTop === nextMetrics.containerTop
        ) {
          return current;
        }

        return nextMetrics;
      });
    };

    const scheduleUpdate = () => {
      if (frameId !== null) {
        return;
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        readMetrics();
      });
    };

    readMetrics();

    const resizeObserver =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(scheduleUpdate);

    resizeObserver?.observe(container);
    resizeObserver?.observe(document.documentElement);
    resizeObserver?.observe(document.body);

    document.addEventListener('scroll', scheduleUpdate, {
      capture: true,
      passive: true,
    });
    window.addEventListener('scroll', scheduleUpdate, {
      passive: true,
    });
    window.addEventListener('resize', scheduleUpdate);

    return () => {
      resizeObserver?.disconnect();
      document.removeEventListener('scroll', scheduleUpdate, true);
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
    };
  }, []);

  const computedLayout =
    metrics.containerWidth > 0
      ? getGridLayout(
          metrics.containerWidth,
          metrics.viewportWidth || window.innerWidth,
          layout,
        )
      : null;

  let totalHeight = 0;
  let startIndex = 0;
  let endIndex = Math.min(items.length, fallbackCount);
  let slotCount = items.length;

  if (computedLayout) {
    if (lastRowPlaceholder !== undefined) {
      const remainder = items.length % computedLayout.columnCount;
      if (remainder > 0) {
        slotCount += computedLayout.columnCount - remainder;
      }
    }
    const totalRows = Math.ceil(slotCount / computedLayout.columnCount);
    totalHeight = Math.max(
      0,
      totalRows * computedLayout.rowHeight - computedLayout.rowGap,
    );
    const viewportStart = Math.max(0, metrics.scrollY - metrics.containerTop);
    const viewportEnd = viewportStart + metrics.viewportHeight;
    const startRow = Math.max(
      0,
      Math.floor(viewportStart / computedLayout.rowHeight) - overscanRows,
    );
    const endRow = Math.min(
      totalRows,
      Math.ceil(viewportEnd / computedLayout.rowHeight) + overscanRows,
    );
    startIndex = startRow * computedLayout.columnCount;
    endIndex = Math.min(slotCount, endRow * computedLayout.columnCount);
  }

  // 回退网格与虚拟化网格共用同一层 DOM 结构，尺寸就绪切换时原地复用已挂载卡片与图片节点
  return (
    <div ref={containerRef} className='relative w-full'>
      <div
        className={computedLayout ? 'relative' : fallbackClassName}
        style={computedLayout ? { height: totalHeight } : undefined}
      >
        {Array.from({ length: endIndex - startIndex }, (_, offset) => {
          const itemIndex = startIndex + offset;
          const item = itemIndex < items.length ? items[itemIndex] : null;
          const key = item === null ? `placeholder:${itemIndex}` : getKey(item);
          const content = item === null ? lastRowPlaceholder : renderItem(item);

          if (!computedLayout) {
            return (
              <div key={key} className={fallbackItemClassName}>
                {content}
              </div>
            );
          }

          const row = Math.floor(itemIndex / computedLayout.columnCount);
          const column = itemIndex % computedLayout.columnCount;
          const left =
            column * (computedLayout.trackWidth + computedLayout.columnGap);
          const top = row * computedLayout.rowHeight;

          return (
            <div
              key={key}
              className='absolute'
              style={{
                left,
                top,
                width: computedLayout.itemWidth,
              }}
            >
              {content}
            </div>
          );
        })}
      </div>
    </div>
  );
}
