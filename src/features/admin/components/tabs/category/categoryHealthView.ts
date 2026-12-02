import {
  HEALTH_CHIP_CLASS,
  HEALTH_DAILY_CLASS,
  HEALTH_SCORE_CLASS,
} from '@/features/admin/lib/health-styles';
import type { CustomCategory } from '@/features/admin/types/internal';
import type {
  CategoryHealthCheckResult,
  CategoryHealthDailyStatus,
  CategoryHealthLevel,
  CategoryHealthReportItem,
} from '@/lib/category-health-types';

export type CategoryStatusFilter = 'all' | 'enabled' | 'disabled' | 'attention';

export const CATEGORY_HEALTH_LABEL: Record<CategoryHealthLevel, string> = {
  good: '优质',
  normal: '正常',
  poor: '低质',
  offline: '失联',
  empty: '无内容',
  insufficient: '样本不足',
};
export const CATEGORY_HEALTH_SCORE_CLASS = {
  ...HEALTH_SCORE_CLASS,
  empty: 'text-amber-600 dark:text-amber-400',
};
export const CATEGORY_HEALTH_CHIP_CLASS: Partial<
  Record<CategoryHealthLevel, string>
> = {
  ...HEALTH_CHIP_CLASS,
  empty: 'bg-amber-100 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300',
};
export const CATEGORY_DAILY_STATUS: Record<
  CategoryHealthDailyStatus,
  { label: string; className: string }
> = {
  ok: { label: '有内容', className: HEALTH_DAILY_CLASS.ok },
  degraded: { label: '部分失败', className: HEALTH_DAILY_CLASS.degraded },
  down: { label: '失败', className: HEALTH_DAILY_CLASS.down },
  empty: { label: '无内容', className: HEALTH_DAILY_CLASS.empty },
  none: { label: '无样本', className: HEALTH_DAILY_CLASS.none },
};

export function matchesCategoryStatus(
  category: Pick<CustomCategory, 'type' | 'disabled'>,
  filter: CategoryStatusFilter,
  health?: CategoryHealthReportItem,
): boolean {
  switch (filter) {
    case 'enabled':
      return !category.disabled;
    case 'disabled':
      return !!category.disabled;
    case 'attention':
      return (
        category.type === 'source' &&
        (health?.level === 'poor' ||
          health?.level === 'offline' ||
          health?.level === 'empty')
      );
    default:
      return true;
  }
}

export function formatCategoryLatency(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`;
}

export function describeCategoryHealth(
  item: CategoryHealthReportItem,
  days: number,
): string[] {
  return [
    `近 ${days} 天 · ${CATEGORY_HEALTH_LABEL[item.level]}`,
    ...(item.score === null ? [] : [`质量 ${item.score}`]),
    `可用率 ${item.availability === null ? '无样本' : `${Math.round(item.availability * 100)}%`} · ${item.total} 次请求`,
    `有内容 ${item.okCount} · 空 ${item.emptyCount} · 失败 ${item.errorCount}`,
    `平均耗时 ${item.avgLatencyMs === null ? '无样本' : formatCategoryLatency(item.avgLatencyMs)}`,
    `最近有内容 ${item.lastContentDate ? `${item.lastContentDate}（UTC）` : '暂无记录'}`,
  ];
}

export function describeCategoryCheck(
  result: CategoryHealthCheckResult,
): string {
  const duration = formatCategoryLatency(result.latencyMs);
  switch (result.outcome) {
    case 'ok':
      return `有内容 ${result.itemCount} 条 · ${duration}`;
    case 'empty':
      return `无内容 · ${duration}`;
    case 'error':
      return `检测失败：${result.error || '源站暂时不可用'} · ${duration}`;
  }
}
