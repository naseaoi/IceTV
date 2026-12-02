'use client';

import {
  AdminHealthDailyStrip,
  AdminHealthMetrics,
  AdminHealthStatus,
} from '@/features/admin/components/AdminHealthStatus';
import type { AdminSourceAlertDetail } from '@/features/admin/lib/admin-alerts';
import { HEALTH_DAILY_CLASS } from '@/features/admin/lib/health-styles';
import type { SourceHealthReportItem } from '@/lib/source-quality-policy';

import {
  describeSourceHealth,
  formatLastOkDate,
  isSourceStuttering,
  SOURCE_HEALTH_CHIP_CLASS,
  SOURCE_HEALTH_SCORE_CLASS,
  SOURCE_HEALTH_TIER_LABEL,
} from './sourceHealthView';

const SOURCE_DAILY_STATUS = {
  ok: { label: '正常', className: HEALTH_DAILY_CLASS.ok },
  degraded: { label: '不稳', className: HEALTH_DAILY_CLASS.degraded },
  down: { label: '异常', className: HEALTH_DAILY_CLASS.down },
  none: { label: '无样本', className: HEALTH_DAILY_CLASS.none },
};

export function SourceHealthStatus({
  item,
  alert,
  days,
  name,
}: {
  item: SourceHealthReportItem | null;
  alert: AdminSourceAlertDetail | null;
  days: number;
  name: string;
}) {
  const tier = item?.tier ?? 'insufficient';
  const label = alert
    ? '持续失效'
    : item
      ? SOURCE_HEALTH_TIER_LABEL[tier]
      : '暂无质量数据';
  const chipClass = alert
    ? SOURCE_HEALTH_CHIP_CLASS.offline
    : SOURCE_HEALTH_CHIP_CLASS[tier];
  const badges = chipClass ? [{ label, className: chipClass }] : [];
  if (isSourceStuttering(item)) {
    badges.push({ label: '卡顿多', className: SOURCE_HEALTH_CHIP_CLASS.poor! });
  }
  const scoreLabel = item
    ? item.score === null
      ? '样本不足'
      : `质量 ${item.score}`
    : '暂无质量数据';
  const lines = item ? describeSourceHealth(item, days).split('\n') : [];
  if (item?.score !== null && item?.score !== undefined) {
    lines.splice(1, 0, scoreLabel);
  }
  if (alert) {
    lines.push(
      `持续失效 · ${formatLastOkDate(alert.lastSuccessDate)}成功`,
      `最后成功后有 ${alert.failureDays} 天搜索失败，共 ${alert.failureCount} 次`,
    );
  }
  return (
    <AdminHealthStatus
      label={`${name}运行状态：${label}${isSourceStuttering(item) ? ' · 卡顿多' : ''}`}
      disabled={!item && !alert}
      scoreLabel={scoreLabel}
      scoreClassName={SOURCE_HEALTH_SCORE_CLASS[tier]}
      badges={badges}
    >
      <AdminHealthMetrics lines={lines} />
      {item && (
        <AdminHealthDailyStrip
          daily={item.daily}
          statuses={SOURCE_DAILY_STATUS}
        />
      )}
    </AdminHealthStatus>
  );
}
