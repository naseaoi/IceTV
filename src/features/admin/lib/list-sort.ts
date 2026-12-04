const nameCollator = new Intl.Collator('zh-Hans-CN', { numeric: true });

export function sortByName<T>(
  items: readonly T[],
  getName: (item: T) => string,
): T[] {
  return [...items].sort((a, b) =>
    nameCollator.compare(getName(a), getName(b)),
  );
}

// 数值大的在前，相同时保持原顺序（Array.prototype.sort 稳定）
export function sortByValueDesc<T>(
  items: readonly T[],
  getValue: (item: T) => number,
): T[] {
  return [...items].sort((a, b) => getValue(b) - getValue(a));
}
