import type { CategoryHealthRow, IStorage } from '@/lib/types';

export async function assertCategoryHealthStorage(
  storage: IStorage,
): Promise<void> {
  const row: CategoryHealthRow = {
    query: 'CMS:key:5',
    bucketDate: '2026-12-01',
    okCount: 1,
    emptyCount: 2,
    errorCount: 3,
    latencyMsSum: 450.5,
    latencySamples: 3,
  };
  await Promise.all(
    Array.from({ length: 5 }, () => storage.recordCategoryHealth(row)),
  );
  await storage.recordCategoryHealth({ ...row, query: 'cms:key:5' });
  await storage.recordCategoryHealth({ ...row, bucketDate: '2026-12-02' });
  await storage.recordCategoryHealth({ ...row, bucketDate: '2026-11-30' });
  const rows = await storage.getCategoryHealthDaily('2026-12-01');
  expect(rows).toHaveLength(3);
  expect(
    rows.find(
      (item) => item.query === row.query && item.bucketDate === row.bucketDate,
    ),
  ).toEqual({
    ...row,
    okCount: 5,
    emptyCount: 10,
    errorCount: 15,
    latencyMsSum: 2252.5,
    latencySamples: 15,
  });
  expect(rows.find((item) => item.query === 'cms:key:5')).toEqual({
    ...row,
    query: 'cms:key:5',
  });
  await storage.purgeCategoryHealthBefore('2026-12-01');
  expect(await storage.getCategoryHealthDaily('2026-01-01')).toHaveLength(3);
  await storage.purgeCategoryHealthBefore('2026-12-02');
  expect(await storage.getCategoryHealthDaily('2026-01-01')).toEqual([
    { ...row, bucketDate: '2026-12-02' },
  ]);
}
