'use client';

import { createContext, useContext, useEffect, useRef, useState } from 'react';

import { createCloseOnBackWatcher } from '@/lib/close-watcher';

export const BackContainerVisible = createContext(true);

// 仅内嵌视图跟随容器；portal 浮层在原容器隐藏后仍可见。
export function useCloseSubviewOnBack(active: boolean, onClose: () => void) {
  const visible = useContext(BackContainerVisible);
  useCloseOnBack(visible && active, onClose);
}

/**
 * 安卓返回手势 / 返回键先关闭浮层，而不是回退页面。
 * 用 CloseWatcher 而不压 history：页面在浮层打开期间会 replaceState 改地址（如换源），
 * 靠 history.back() 撤销占位条目会把地址退回旧值，也会干扰 PageScrollRestorer 依赖的 popstate。
 * onClose 与该浮层的 Esc 行为保持一致；拒绝关闭（如保存中）时自动重新监听。
 * 不支持 CloseWatcher 的浏览器保持原有返回行为。
 */
export function useCloseOnBack(active: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (!active) return;
    const watcher = createCloseOnBackWatcher(() => {
      onCloseRef.current();
      // 监听器触发后即失效；浮层仍开着时下一轮 effect 重新创建
      setGeneration((value) => value + 1);
    });
    return () => watcher?.destroy();
  }, [active, generation]);
}
