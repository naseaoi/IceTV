import { arrayMove } from '@dnd-kit/sortable';

// 拖动已勾选的行时，其余勾选行按原相对顺序聚拢到被拖行的落点
export function moveSelectedKeys(
  keys: string[],
  activeKey: string,
  overKey: string,
  selected: ReadonlySet<string>,
): string[] {
  const from = keys.indexOf(activeKey);
  const to = keys.indexOf(overKey);
  // 拖动途中该行被删除等情况下 key 已不在列表里，保持原顺序
  if (from < 0 || to < 0) return keys;
  const moved = arrayMove(keys, from, to);
  if (!selected.has(activeKey) || selected.size < 2) return moved;
  const group = keys.filter((key) => selected.has(key));
  return moved
    .filter((key) => key === activeKey || !selected.has(key))
    .flatMap((key) => (key === activeKey ? group : [key]));
}
