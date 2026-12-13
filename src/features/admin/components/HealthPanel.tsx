import type { ReactNode } from 'react';

import { AdminHealthDailyStrip } from '@/features/admin/components/AdminHealthStatus';
import {
  HEALTH_DAILY_CLASS,
  HEALTH_SCORE_CLASS,
  HEALTH_UNSCORED_FILL_CLASS,
} from '@/features/admin/lib/health-styles';

export const HEALTH_PANEL_STACK_CLASS = 'space-y-3';
export const HEALTH_PANEL_MUTED_CLASS = 'text-gray-500 dark:text-gray-400';
export const HEALTH_PANEL_DIVIDER_CLASS =
  'border-t border-gray-100 pt-3 dark:border-white/10';

export function HealthPanelHeader({
  score,
  label,
  scoreClassName,
  chipClassName,
  days,
  children,
}: {
  score: number | null;
  label: string;
  scoreClassName: string;
  chipClassName?: string;
  days: number;
  children?: ReactNode;
}) {
  return (
    <div className='space-y-1.5'>
      <div className='flex items-center justify-between gap-3'>
        {score === null ? (
          <h3 className={`text-sm font-medium ${scoreClassName}`}>{label}</h3>
        ) : (
          <div className='flex items-center gap-2'>
            <span
              className={`text-3xl font-semibold tabular-nums ${scoreClassName}`}
            >
              {score}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs ${chipClassName ?? `bg-gray-100 dark:bg-white/[0.06] ${scoreClassName}`}`}
            >
              {label}
            </span>
          </div>
        )}
        <span className={`text-xs ${HEALTH_PANEL_MUTED_CLASS}`}>
          近 {days} 天
        </span>
      </div>
      {children}
    </div>
  );
}

export function HealthPanelSection({
  label,
  children,
}: {
  label?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className={`space-y-1.5 ${HEALTH_PANEL_DIVIDER_CLASS}`}
    >
      {children}
    </section>
  );
}

export function HealthPanelMetric({
  label,
  rate,
  scored,
  sample,
  emptySample = '无样本',
}: {
  label: string;
  rate: number | null;
  scored: boolean;
  sample: string;
  emptySample?: string;
}) {
  const color =
    rate === null || !scored
      ? HEALTH_UNSCORED_FILL_CLASS
      : rate >= 0.85
        ? HEALTH_DAILY_CLASS.ok
        : rate >= 0.5
          ? HEALTH_DAILY_CLASS.degraded
          : HEALTH_DAILY_CLASS.down;
  return (
    <section aria-label={label} className='space-y-1.5'>
      <div className='flex items-center justify-between'>
        <span className={`text-xs ${HEALTH_PANEL_MUTED_CLASS}`}>{label}</span>
        <span
          className={`text-sm font-semibold tabular-nums ${rate === null || !scored ? HEALTH_SCORE_CLASS.insufficient : 'text-gray-900 dark:text-gray-100'}`}
        >
          {rate === null ? '—' : `${Math.round(rate * 100)}%`}
        </span>
      </div>
      <div
        className={`h-1 overflow-hidden rounded-full ${HEALTH_DAILY_CLASS.none}`}
        aria-hidden='true'
      >
        <div
          className={`h-full rounded-full ${color}`}
          style={{ width: `${(rate ?? 0) * 100}%` }}
        />
      </div>
      <p className={`text-xs ${HEALTH_PANEL_MUTED_CLASS}`}>
        {rate === null
          ? emptySample
          : `${sample}${scored ? '' : ' · 样本不足，未计分'}`}
      </p>
    </section>
  );
}

export function HealthPanelStats({
  items,
}: {
  items: readonly (readonly [label: string, value: ReactNode])[];
}) {
  return (
    <dl className='grid grid-cols-3 gap-2'>
      {items.map(([label, value]) => (
        <div key={label} className='flex flex-col'>
          <dt className={`order-2 text-xs ${HEALTH_PANEL_MUTED_CLASS}`}>
            {label}
          </dt>
          <dd className='text-sm font-semibold tabular-nums'>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function HealthPanelFooter<Status extends string>({
  daily,
  statuses,
  label,
  value,
}: {
  daily: readonly { date: string; status: Status }[];
  statuses: Record<Status, { label: string; className: string }>;
  label: string;
  value: string;
}) {
  return (
    <HealthPanelSection>
      <AdminHealthDailyStrip
        daily={daily}
        statuses={statuses}
        aside={
          <p className='text-xs'>
            <span className={HEALTH_PANEL_MUTED_CLASS}>{label} </span>
            <span>{value}</span>
          </p>
        }
      />
    </HealthPanelSection>
  );
}
