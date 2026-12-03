'use client';

import { AdminHealthStatus } from '@/features/admin/components/AdminHealthStatus';
import { HealthScore } from '@/features/admin/components/HealthScore';
import type { CategoryHealthReportItem } from '@/lib/category-health-types';

import { CategoryHealthPanel } from './CategoryHealthPanel';
import {
  CATEGORY_DAILY_STATUS,
  CATEGORY_HEALTH_CHIP_CLASS,
  CATEGORY_HEALTH_LABEL,
  CATEGORY_HEALTH_SCORE_CLASS,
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
  const current = error ? undefined : item;
  const level = current?.level ?? 'insufficient';
  const label = error
    ? '读取失败'
    : current
      ? CATEGORY_HEALTH_LABEL[level]
      : '暂无数据';
  const chipClass = current ? CATEGORY_HEALTH_CHIP_CLASS[level] : undefined;
  const scoreLabel = String(current?.score ?? '—');
  return (
    <AdminHealthStatus
      label={`${name}运行状态：${loading ? '加载中' : label}`}
      loading={loading}
      disabled={error || !item}
      scoreLabel={scoreLabel}
      scoreClassName={CATEGORY_HEALTH_SCORE_CLASS[level]}
      className='w-full'
      badges={chipClass ? [{ label, className: chipClass }] : []}
      scoreContent={
        <HealthScore
          scoreLabel={scoreLabel}
          daily={
            current?.daily ??
            Array.from({ length: days }, (_, index) => ({
              date: String(index),
              status: 'none' as const,
            }))
          }
          statuses={CATEGORY_DAILY_STATUS}
        />
      }
    >
      {current && <CategoryHealthPanel item={current} days={days} />}
    </AdminHealthStatus>
  );
}
