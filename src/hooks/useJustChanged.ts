'use client';

import { useEffect, useState } from 'react';

// key 变化后的两帧内返回 true，供常驻组件在换页时跳过 CSS 过渡：
// 同一份样式变化在换页时应直接切换，只有页面内操作（如滚动）才过渡
export function useJustChanged(key: string): boolean {
  const [settledKey, setSettledKey] = useState(key);

  useEffect(() => {
    if (settledKey === key) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setSettledKey(key));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [key, settledKey]);

  return settledKey !== key;
}
