'use client';

import { useEffect } from 'react';

// 只锁 html：它的 overflow 会传给视口。body 一旦也设成 hidden 就成了滚动容器，
// 页面里的 sticky 元素（顶栏、子栏）改为相对 body 吸附，页面已滚动时被移出视口。
// 多个浮层或沉浸层叠加时按计数管理，直到最后一个锁释放才恢复原值。
let activeLockCount = 0;
let savedHtmlOverflow = '';

export function useBodyScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) {
      return;
    }

    const html = document.documentElement;
    if (activeLockCount === 0) {
      savedHtmlOverflow = html.style.overflow;
      html.style.overflow = 'hidden';
    }
    activeLockCount += 1;

    return () => {
      activeLockCount = Math.max(0, activeLockCount - 1);
      if (activeLockCount === 0) {
        html.style.overflow = savedHtmlOverflow;
      }
    };
  }, [active]);
}
