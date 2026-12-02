import type {
  CategoryHealthDailyStatus,
  CategoryHealthReportItem,
} from '@/lib/category-health-types';
import type { CategoryHealthRow } from '@/lib/types';

export const CATEGORY_HEALTH_MIN_SAMPLES = 5;
export const CATEGORY_HEALTH_RETENTION_DAYS = 30;
export const CATEGORY_HEALTH_PROBE_CONCURRENCY = 2;
export const CATEGORY_HEALTH_TIMEOUT_MS = 10_000;

export function categoryHealthSinceDate(
  days: number,
  now = new Date(),
): string {
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() - days + 1);
  return date.toISOString().slice(0, 10);
}

export function categoryHealthDailyStatus(
  row: CategoryHealthRow | undefined,
): CategoryHealthDailyStatus {
  if (!row) return 'none';
  const total = row.okCount + row.emptyCount + row.errorCount;
  if (total < 3) return 'none';
  const rate = (row.okCount + row.emptyCount) / total;
  if (rate >= 0.85) return row.okCount > 0 ? 'ok' : 'empty';
  return rate >= 0.5 ? 'degraded' : 'down';
}

export function scoreCategoryHealth(
  query: string,
  rows: CategoryHealthRow[],
  days: number,
  now = new Date(),
): CategoryHealthReportItem {
  const today = now.toISOString().slice(0, 10);
  const since = categoryHealthSinceDate(days, now);
  const retained = rows.filter(
    (row) =>
      row.query === query &&
      row.bucketDate >=
        categoryHealthSinceDate(CATEGORY_HEALTH_RETENTION_DAYS, now) &&
      row.bucketDate <= today,
  );
  const window = retained.filter((row) => row.bucketDate >= since);
  let okCount = 0;
  let emptyCount = 0;
  let errorCount = 0;
  let latencyMsSum = 0;
  let latencySamples = 0;
  const activeDays = new Set<string>();
  for (const row of window) {
    okCount += row.okCount;
    emptyCount += row.emptyCount;
    errorCount += row.errorCount;
    latencyMsSum += row.latencyMsSum;
    latencySamples += row.latencySamples;
    if (row.okCount + row.emptyCount + row.errorCount > 0)
      activeDays.add(row.bucketDate);
  }
  const total = okCount + emptyCount + errorCount;
  const success = okCount + emptyCount;
  const score =
    total < CATEGORY_HEALTH_MIN_SAMPLES
      ? null
      : Math.round(((success + 1) / (total + 2)) * 100);
  const avgLatencyMs =
    latencySamples > 0 ? latencyMsSum / latencySamples : null;
  let level: CategoryHealthReportItem['level'];
  if (score === null) level = 'insufficient';
  else if (activeDays.size >= 2 && success === 0) level = 'offline';
  else if (score < 50) level = 'poor';
  else if (okCount === 0 && emptyCount > 0) level = 'empty';
  else if (score >= 85 && (avgLatencyMs === null || avgLatencyMs <= 3000))
    level = 'good';
  else level = 'normal';
  const byDate = new Map(window.map((row) => [row.bucketDate, row]));
  return {
    query,
    level,
    score,
    total,
    okCount,
    emptyCount,
    errorCount,
    availability: total > 0 ? success / total : null,
    avgLatencyMs,
    lastContentDate:
      retained
        .filter((row) => row.okCount > 0)
        .map((row) => row.bucketDate)
        .sort()
        .at(-1) ?? null,
    daily: Array.from({ length: days }, (_, index) => {
      const date = categoryHealthSinceDate(days - index, now);
      return { date, status: categoryHealthDailyStatus(byDate.get(date)) };
    }),
  };
}
