'use client';

import {
  AdminHealthDailyStrip,
  AdminHealthMetrics,
  AdminHealthStatus,
} from '@/features/admin/components/AdminHealthStatus';
import type { CategoryHealthReportItem } from '@/lib/category-health-types';

import {
  CATEGORY_DAILY_STATUS,
  CATEGORY_HEALTH_CHIP_CLASS,
  CATEGORY_HEALTH_LABEL,
  CATEGORY_HEALTH_SCORE_CLASS,
  describeCategoryHealth,
} from './categoryHealthView';

export function CategoryHealthStatus({
  item,
  loading,
  error,
  days,
  name,
}: {
  item?: CategoryHealthReportItem;
  loading: boolean;
  error: boolean;
  days: number;
  name: string;
}) {
  const level = item?.level ?? 'insufficient';
  const label = error
    ? '读取失败'
    : item
      ? CATEGORY_HEALTH_LABEL[level]
      : '暂无数据';
  const chipClass =
    !error && item ? CATEGORY_HEALTH_CHIP_CLASS[level] : undefined;
  const scoreLabel =
    error || !item
      ? label
      : item.score === null
        ? '样本不足'
        : `质量 ${item.score}`;
  return (
    <AdminHealthStatus
      label={`${name}运行状态：${loading ? '加载中' : label}`}
      loading={loading}
      disabled={error || !item}
      scoreLabel={scoreLabel}
      scoreClassName={CATEGORY_HEALTH_SCORE_CLASS[level]}
      badges={chipClass ? [{ label, className: chipClass }] : []}
    >
      {item && (
        <>
          <AdminHealthMetrics lines={describeCategoryHealth(item, days)} />
          <AdminHealthDailyStrip
            daily={item.daily}
            statuses={CATEGORY_DAILY_STATUS}
          />
        </>
      )}
    </AdminHealthStatus>
  );
}
