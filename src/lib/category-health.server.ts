import 'server-only';

import {
  CATEGORY_HEALTH_RETENTION_DAYS,
  categoryHealthSinceDate,
  scoreCategoryHealth,
} from '@/lib/category-health-policy';
import type {
  CategoryHealthCheckResult,
  CategoryHealthReport,
} from '@/lib/category-health-types';
import { getConfigFresh } from '@/lib/config';
import { db } from '@/lib/db';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import { SourceCategoryError } from '@/lib/source-category';
import { UrlValidationError } from '@/lib/url-guard';

export interface CategoryHealthSampleContext {
  query: string;
  signal?: AbortSignal;
}

export function shouldRecordCategoryError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  if (
    signal?.aborted ||
    error instanceof ResourceLimitError ||
    (error instanceof SourceCategoryError && error.status < 500)
  )
    return false;
  const seen = new Set<Error>();
  // requestSourceJson 保留非解析异常的 cause；只排除确定的本地安全拒绝，DNS 失败仍是网络样本。
  while (error instanceof Error && !seen.has(error)) {
    seen.add(error);
    if (
      error instanceof UrlValidationError &&
      [
        'Invalid URL',
        'Only http/https allowed',
        'Blocked destination',
        'Redirect not allowed',
      ].includes(error.reason)
    )
      return false;
    error = error.cause;
  }
  return true;
}

export async function recordCategoryHealthSample(
  context: CategoryHealthSampleContext,
  outcome: CategoryHealthCheckResult['outcome'],
  latencyMs: number,
): Promise<void> {
  if (context.signal?.aborted) return;
  try {
    await db.recordCategoryHealth({
      query: context.query,
      bucketDate: new Date().toISOString().slice(0, 10),
      okCount: outcome === 'ok' ? 1 : 0,
      emptyCount: outcome === 'empty' ? 1 : 0,
      errorCount: outcome === 'error' ? 1 : 0,
      latencyMsSum: outcome === 'error' ? 0 : latencyMs,
      latencySamples: outcome === 'error' ? 0 : 1,
    });
  } catch (error) {
    console.warn('Category health sample write failed', error);
  }
}

export async function getCategoryHealthReport(
  days: number,
  now = new Date(),
): Promise<CategoryHealthReport> {
  const [config, rows] = await Promise.all([
    getConfigFresh(),
    db.getCategoryHealthDaily(
      categoryHealthSinceDate(CATEGORY_HEALTH_RETENTION_DAYS, now),
    ),
  ]);
  return {
    days,
    items: config.CustomCategories.filter(
      (category) => category.type === 'source',
    ).map((category) => scoreCategoryHealth(category.query, rows, days, now)),
  };
}

export async function cleanupCategoryHealth(now = new Date()): Promise<void> {
  await db.purgeCategoryHealthBefore(
    categoryHealthSinceDate(CATEGORY_HEALTH_RETENTION_DAYS, now),
  );
}
