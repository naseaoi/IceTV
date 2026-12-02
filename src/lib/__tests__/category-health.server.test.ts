/** @jest-environment node */

import { getConfigFresh } from '@/lib/config';
import { db } from '@/lib/db';

import {
  cleanupCategoryHealth,
  getCategoryHealthReport,
} from '../category-health.server';

jest.mock('@/lib/config', () => ({ getConfigFresh: jest.fn() }));
jest.mock('@/lib/db', () => ({
  db: {
    getCategoryHealthDaily: jest.fn(),
    purgeCategoryHealthBefore: jest.fn(),
    recordCategoryHealth: jest.fn(),
  },
}));

beforeEach(() => jest.resetAllMocks());
it('reports all source bindings including disabled and absent sources, excluding Douban tags', async () => {
  jest.mocked(getConfigFresh).mockResolvedValue({
    CustomCategories: [
      { type: 'source', query: 'cms:5' },
      { type: 'source', query: 'missing:8', disabled: true },
      { type: 'movie', query: '热门' },
    ],
  } as never);
  jest.mocked(db.getCategoryHealthDaily).mockResolvedValue([]);
  const report = await getCategoryHealthReport(
    7,
    new Date('2026-12-02T00:00:00Z'),
  );
  expect(report.days).toBe(7);
  expect(report.items.map((item) => item.query)).toEqual([
    'cms:5',
    'missing:8',
  ]);
  expect(
    report.items.every(
      (item) => item.level === 'insufficient' && item.daily.length === 7,
    ),
  ).toBe(true);
  expect(db.getCategoryHealthDaily).toHaveBeenCalledWith('2026-11-03');
});
it('cleans only buckets older than the thirty-day inclusive window', async () => {
  await cleanupCategoryHealth(new Date('2026-12-02T23:59:59Z'));
  expect(db.purgeCategoryHealthBefore).toHaveBeenCalledWith('2026-11-03');
});
