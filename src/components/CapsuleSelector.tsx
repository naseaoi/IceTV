'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

interface IndicatorStyle {
  left: number;
  width: number;
}

interface SelectorOption {
  label: string;
  value: string;
}

/**
 * 胶囊选择器的滑动指示器逻辑
 * 管理 refs、indicator 位置计算和渲染
 */
export function useCapsuleIndicator() {
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [indicatorStyle, setIndicatorStyle] = useState<IndicatorStyle>({
    left: 0,
    width: 0,
  });

  /** 根据激活项索引更新指示器位置，返回清理函数 */
  const updatePosition = useCallback((activeIndex: number) => {
    if (
      activeIndex >= 0 &&
      buttonRefs.current[activeIndex] &&
      containerRef.current
    ) {
      const timeoutId = setTimeout(() => {
        const button = buttonRefs.current[activeIndex];
        const container = containerRef.current;
        if (button && container) {
          const buttonRect = button.getBoundingClientRect();
          const containerRect = container.getBoundingClientRect();
          if (buttonRect.width > 0) {
            setIndicatorStyle({
              left: buttonRect.left - containerRect.left,
              width: buttonRect.width,
            });
            // 选项多到横向滚动时，选中项（含恢复的上次选择）可能在可视区外；
            // 只调外层横向滚动容器，scrollIntoView 会连带滚动页面
            const scroller = container.parentElement;
            if (scroller && scroller.scrollWidth > scroller.clientWidth) {
              const scrollerRect = scroller.getBoundingClientRect();
              if (buttonRect.left < scrollerRect.left) {
                scroller.scrollLeft -= scrollerRect.left - buttonRect.left;
              } else if (buttonRect.right > scrollerRect.right) {
                scroller.scrollLeft += buttonRect.right - scrollerRect.right;
              }
            }
          }
        }
      }, 0);
      return () => clearTimeout(timeoutId);
    }
  }, []);

  return { containerRef, buttonRefs, indicatorStyle, updatePosition };
}

const CAPSULE_CONTAINER_CLASS =
  'relative inline-flex rounded-full bg-gray-900/[0.05] p-1 dark:bg-white/[0.06]';
const CAPSULE_BUTTON_CLASS =
  'relative z-10 whitespace-nowrap rounded-full px-3 py-1 text-[13px] sm:px-3.5 sm:py-1.5 sm:text-sm';
const PLACEHOLDER_LABELS = ['电影片', '连续剧', '综艺片', '动漫片'];

// 选项尚未取得时占住胶囊行，与真实胶囊共用容器与按钮尺寸
export function CapsuleSelectorPlaceholder() {
  return (
    <div className={CAPSULE_CONTAINER_CLASS} aria-hidden='true'>
      {PLACEHOLDER_LABELS.map((label) => (
        <span key={label} className={CAPSULE_BUTTON_CLASS}>
          <span className='skeleton block rounded text-transparent'>
            {label}
          </span>
        </span>
      ))}
    </div>
  );
}

/**
 * 渲染胶囊式选择器 UI
 */
export function CapsuleSelector({
  options,
  activeValue,
  onChange,
  containerRef,
  buttonRefs,
  indicatorStyle,
}: {
  options: SelectorOption[];
  activeValue: string | undefined;
  onChange: (value: string) => void;
  containerRef: React.RefObject<HTMLDivElement | null>;
  buttonRefs: React.MutableRefObject<(HTMLButtonElement | null)[]>;
  indicatorStyle: IndicatorStyle;
}) {
  return (
    <div ref={containerRef} className={CAPSULE_CONTAINER_CLASS}>
      {indicatorStyle.width > 0 && (
        <div
          className='absolute bottom-1 top-1 rounded-full bg-white shadow-sm transition-all duration-300 ease-out dark:bg-white/[0.14]'
          style={{
            left: `${indicatorStyle.left}px`,
            width: `${indicatorStyle.width}px`,
          }}
        />
      )}

      {options.map((option, index) => {
        const isActive = activeValue === option.value;
        return (
          <button
            key={option.value}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            onClick={() => onChange(option.value)}
            aria-pressed={isActive}
            className={`${CAPSULE_BUTTON_CLASS} transition-colors duration-200 ${
              isActive
                ? 'cursor-default text-gray-900 dark:text-gray-100'
                : 'cursor-pointer text-gray-700 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 自动同步指示器位置的 effect hook
 * @param options 选项列表
 * @param activeValue 当前选中值
 * @param defaultValue 默认值（首次渲染时用）
 * @param updatePosition 来自 useCapsuleIndicator 的位置更新函数
 */
export function useSyncIndicator(
  options: SelectorOption[],
  activeValue: string | undefined,
  defaultValue: string,
  updatePosition: (activeIndex: number) => (() => void) | undefined,
) {
  // 选中值变化或选项列表变化时更新位置
  useEffect(() => {
    if (options.length === 0) return;
    const effectiveValue = activeValue ?? defaultValue;
    const idx = options.findIndex((opt) => opt.value === effectiveValue);
    return updatePosition(idx);
  }, [activeValue, options, defaultValue, updatePosition]);
}
