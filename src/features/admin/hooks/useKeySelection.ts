'use client';

import {
  type ChangeEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

// 复选框的 onChange 由点击触发，按住 Shift 点击时连选到上一次点击的行
export function isRangeSelectEvent(event: ChangeEvent<HTMLInputElement>) {
  const native = event.nativeEvent;
  return 'shiftKey' in native && native.shiftKey === true;
}

// 按住 Shift 时返回上次点击行到本行之间（按当前可见顺序）的所有 key，否则只返回本行
export function useRangeKeys(orderedKeys: readonly string[]) {
  const anchorRef = useRef<string | null>(null);
  return useCallback(
    (key: string, range: boolean): string[] => {
      const anchor = anchorRef.current;
      anchorRef.current = key;
      const from = range && anchor !== null ? orderedKeys.indexOf(anchor) : -1;
      const to = orderedKeys.indexOf(key);
      if (from < 0 || to < 0) return [key];
      return orderedKeys.slice(Math.min(from, to), Math.max(from, to) + 1);
    },
    [orderedKeys],
  );
}

// 列表勾选状态：单选、Shift 连选、全选当前可见项；resetKey 变化（如配置重新加载）时清空
export function useKeySelection(
  visibleKeys: readonly string[],
  resetKey: unknown,
) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const rangeKeys = useRangeKeys(visibleKeys);

  useEffect(() => {
    setSelected(new Set());
  }, [resetKey]);

  const setChecked = useCallback(
    (keys: readonly string[], checked: boolean) => {
      setSelected((previous) => {
        const next = new Set(previous);
        keys.forEach((key) => {
          if (checked) next.add(key);
          else next.delete(key);
        });
        return next;
      });
    },
    [],
  );

  const toggle = useCallback(
    (key: string, checked: boolean, range = false) =>
      setChecked(rangeKeys(key, range), checked),
    [rangeKeys, setChecked],
  );

  const toggleAll = useCallback(
    (checked: boolean) => setChecked(visibleKeys, checked),
    [setChecked, visibleKeys],
  );

  const clear = useCallback(() => setSelected(new Set()), []);

  const allVisibleSelected =
    visibleKeys.length > 0 && visibleKeys.every((key) => selected.has(key));

  return { selected, toggle, toggleAll, clear, allVisibleSelected };
}
