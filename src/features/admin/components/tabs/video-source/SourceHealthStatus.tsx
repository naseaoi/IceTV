'use client';

import { AdminHealthStatus } from '@/features/admin/components/AdminHealthStatus';
import { HealthScore } from '@/features/admin/components/HealthScore';
import type { AdminSourceAlertDetail } from '@/features/admin/lib/admin-alerts';
import type { SourceHealthReportItem } from '@/lib/source-quality-policy';

import { SourceHealthPanel } from './SourceHealthPanel';
import {
  isSourceStuttering,
  SOURCE_DAILY_STATUS,
  SOURCE_HEALTH_CHIP_CLASS,
  SOURCE_HEALTH_SCORE_CLASS,
  SOURCE_HEALTH_TIER_LABEL,
} from './sourceHealthView';
import type { PlayFailureRow } from './sourceRouteView';

export function SourceHealthStatus({
  item,
  alert,
  days,
  name,
  playFailures,
}: {
  item: SourceHealthReportItem | null;
  alert: AdminSourceAlertDetail | null;
  days: number;
  name: string;
  playFailures?: readonly PlayFailureRow[];
}) {
  const tier = item?.tier ?? 'insufficient';
  const label = alert
    ? '持续失效'
    : item
      ? SOURCE_HEALTH_TIER_LABEL[tier]
      : '暂无质量数据';
  const badges =
    alert || tier === 'offline'
      ? [{ label, className: SOURCE_HEALTH_CHIP_CLASS.offline! }]
      : [];
  if (isSourceStuttering(item)) {
    badges.push({ label: '卡顿多', className: SOURCE_HEALTH_CHIP_CLASS.poor! });
  }
  const scoreLabel = String(item?.score ?? '—');
  return (
    <AdminHealthStatus
      label={`${name}运行状态：${label}${isSourceStuttering(item) ? ' · 卡顿多' : ''}`}
      disabled={!item && !alert}
      scoreLabel={scoreLabel}
      scoreClassName={SOURCE_HEALTH_SCORE_CLASS[tier]}
      className='w-full'
      badges={badges}
      scoreContent={
        <HealthScore
          scoreLabel={scoreLabel}
          daily={
            item?.daily ??
            Array.from({ length: 7 }, (_, index) => ({
              date: String(index),
              status: 'none' as const,
            }))
          }
          statuses={SOURCE_DAILY_STATUS}
        />
      }
    >
      <SourceHealthPanel
        item={item}
        alert={alert}
        days={days}
        playFailures={playFailures}
      />
    </AdminHealthStatus>
  );
}
