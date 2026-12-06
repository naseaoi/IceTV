import {
  categoryHealthDailyStatus,
  scoreCategoryHealth,
} from '../category-health-policy';
import type { CategoryHealthRow } from '../types';

const now = new Date('2026-12-02T12:00:00Z');
const row = (values: Partial<CategoryHealthRow> = {}): CategoryHealthRow => ({
  query: 'cms:5',
  bucketDate: '2026-12-02',
  okCount: 0,
  emptyCount: 0,
  errorCount: 0,
  latencyMsSum: 0,
  latencySamples: 0,
  ...values,
});
const score = (rows: CategoryHealthRow[]) =>
  scoreCategoryHealth('cms:5', rows, 7, now);

it('returns complete empty UTC windows and no invented rates', () => {
  expect(score([])).toMatchObject({
    level: 'insufficient',
    score: null,
    availability: null,
    avgLatencyMs: null,
    lastContentDate: null,
  });
  expect(score([]).daily).toEqual(
    Array.from({ length: 7 }, (_, i) => ({
      date: [
        '2026-11-26',
        '2026-11-27',
        '2026-11-28',
        '2026-11-29',
        '2026-11-30',
        '2026-12-01',
        '2026-12-02',
      ][i],
      status: 'none',
    })),
  );
});
it.each([
  [{ okCount: 4 }, 'insufficient', null],
  [{ okCount: 5 }, 'good', 86],
  [{ errorCount: 5 }, 'poor', 14],
  [{ emptyCount: 5 }, 'empty', 86],
  [{ emptyCount: 1, errorCount: 5 }, 'poor', 25],
  [{ okCount: 3, errorCount: 3 }, 'normal', 50],
  [{ okCount: 5, latencySamples: 5, latencyMsSum: 15000 }, 'good', 86],
  [{ okCount: 5, latencySamples: 5, latencyMsSum: 15001 }, 'normal', 86],
] as const)('scores %j', (values, level, expectedScore) => {
  expect(score([row(values)])).toMatchObject({ level, score: expectedScore });
});
it('recomputes empty after one content sample without erasing historical empty days', () => {
  const rows = [
    row({ bucketDate: '2026-12-01', emptyCount: 5 }),
    row({ emptyCount: 1 }),
  ];
  expect(score(rows)).toMatchObject({ level: 'empty', total: 6, score: 88 });
  rows[1].okCount = 1;
  const report = score(rows);
  expect(report).toMatchObject({
    level: 'good',
    total: 7,
    emptyCount: 6,
    okCount: 1,
    score: 89,
    lastContentDate: '2026-12-02',
  });
  expect(report.daily.slice(-2)).toEqual([
    { date: '2026-12-01', status: 'empty' },
    { date: '2026-12-02', status: 'none' },
  ]);
});

it('requires five samples and two active UTC days for offline', () => {
  expect(
    score([
      row({ errorCount: 4 }),
      row({ bucketDate: '2026-12-01', errorCount: 1 }),
    ]).level,
  ).toBe('offline');
  expect(
    score([
      row({ errorCount: 3 }),
      row({ bucketDate: '2026-12-01', errorCount: 1 }),
    ]).level,
  ).toBe('insufficient');
  expect(
    score([row({ errorCount: 5 }), row({ bucketDate: '2026-12-01' })]).level,
  ).toBe('poor');
});
it.each([
  [{ okCount: 2 }, 'none'],
  [{ okCount: 17, errorCount: 3 }, 'ok'],
  [{ emptyCount: 17, errorCount: 3 }, 'empty'],
  [{ okCount: 1, errorCount: 2 }, 'down'],
  [{ emptyCount: 3, errorCount: 3 }, 'degraded'],
  [{ okCount: 16, errorCount: 4 }, 'degraded'],
] as const)('uses raw daily rates %j', (values, status) => {
  expect(categoryHealthDailyStatus(row(values))).toBe(status);
});
it('reads last content from thirty days while scoring only the selected window', () => {
  const report = score([
    row({ emptyCount: 5, latencyMsSum: 100, latencySamples: 5 }),
    row({ bucketDate: '2026-11-03', okCount: 1 }),
    row({ bucketDate: '2026-11-02', okCount: 10 }),
    row({ bucketDate: '2026-12-03', okCount: 10 }),
    row({ query: 'other:5', okCount: 10 }),
  ]);
  expect(report).toMatchObject({
    total: 5,
    availability: 1,
    avgLatencyMs: 20,
    lastContentDate: '2026-11-03',
    level: 'empty',
  });
});
