'use client';

import { useLayoutEffect, useState } from 'react';

// 浮层进出场：mounted 控制挂载，visible 驱动过渡类名；关闭时先撤 visible，过渡结束再卸载
export function usePresence(open: boolean, exitMs: number) {
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);

  useLayoutEffect(() => {
    if (open) {
      if (!mounted) {
        setMounted(true);
        return;
      }
      // 隐藏态 DOM 已提交，再经双重 rAF 触发入场过渡
      let secondFrame = 0;
      const firstFrame = requestAnimationFrame(() => {
        secondFrame = requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        cancelAnimationFrame(firstFrame);
        cancelAnimationFrame(secondFrame);
      };
    }

    if (!mounted) return;
    setVisible(false);
    const timeout = window.setTimeout(() => {
      setMounted(false);
    }, exitMs);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [open, mounted, exitMs]);

  return { mounted, visible: open && visible };
}
