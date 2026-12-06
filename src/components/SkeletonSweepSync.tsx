'use client';

import { useEffect } from 'react';

const SWEEP_ANIMATION_NAME = 'skeleton-sweep';

function alignSweeps(animations: Animation[]) {
  for (const animation of animations) {
    if (
      typeof CSSAnimation !== 'undefined' &&
      animation instanceof CSSAnimation &&
      animation.animationName === SWEEP_ANIMATION_NAME &&
      animation.startTime !== 0
    ) {
      animation.startTime = 0;
    }
  }
}

// 扫光统一按文档时间轴起点计相位：骨架换成卡片、封面占位接着扫光时不从头重播，整页同步呼吸
export function SkeletonSweepSync() {
  useEffect(() => {
    if (typeof document.getAnimations !== 'function') return;

    alignSweeps(document.getAnimations());

    const handleAnimationStart = (event: AnimationEvent) => {
      if (
        event.animationName !== SWEEP_ANIMATION_NAME ||
        !(event.target instanceof Element)
      ) {
        return;
      }
      // subtree 才包含 ::after 伪元素上的动画
      alignSweeps(event.target.getAnimations({ subtree: true }));
    };

    document.addEventListener('animationstart', handleAnimationStart, true);
    return () => {
      document.removeEventListener(
        'animationstart',
        handleAnimationStart,
        true,
      );
    };
  }, []);

  return null;
}
