import SkeletonText from '@/components/SkeletonText';
import {
  HEALTH_MINI_DAY_CLASS,
  HEALTH_MINI_STRIP_CLASS,
  HEALTH_SCORE_BLOCK_CLASS,
  HEALTH_SCORE_NUMBER_CLASS,
} from '@/features/admin/components/HealthScore';
import { SOURCE_USAGE_DAYS } from '@/features/admin/hooks/useSourceInsights';

export const SOURCE_ROW_CLASS = 'flex flex-wrap items-center gap-3 px-3 py-3';
export const SOURCE_ROW_TRAILING_CLASS =
  'flex w-full shrink-0 items-center justify-end gap-3 sm:w-auto';
export const SOURCE_ROW_HEADER_CLASS =
  'flex flex-wrap items-center gap-x-3 rounded-t-xl bg-gray-50 px-3 py-2 text-xs text-gray-500 dark:bg-white/[0.03] dark:text-gray-400';
export const SOURCE_ROW_COLUMNS = {
  quality: 'w-16 shrink-0 text-right md:w-36',
  usage: 'hidden w-24 shrink-0 text-right xl:block',
  routes: 'hidden shrink-0 items-center gap-2 text-right lg:flex',
  routeRate: 'w-11 shrink-0 text-right',
  mode: 'w-24 shrink-0 text-left',
  enabled: 'w-11 shrink-0',
  more: 'w-8 shrink-0',
} as const;
export const SOURCE_USAGE_VALUE_CLASS = 'text-sm tabular-nums';
export const SOURCE_USAGE_COUNT_CLASS =
  'text-xs tabular-nums text-gray-500 dark:text-gray-400';
export const SOURCE_ROUTE_LABELS = ['直连', '代理', '挽回'] as const;

export function SourceColumnHeaders() {
  return (
    <div className={SOURCE_ROW_TRAILING_CLASS}>
      <span data-source-column='quality' className={SOURCE_ROW_COLUMNS.quality}>
        <span className={HEALTH_SCORE_BLOCK_CLASS}>质量</span>
      </span>
      <span data-source-column='usage' className={SOURCE_ROW_COLUMNS.usage}>
        观看{' '}
        <span className='text-[11px] text-gray-400 dark:text-gray-500'>
          {SOURCE_USAGE_DAYS} 天
        </span>
      </span>
      <div data-source-column='routes' className={SOURCE_ROW_COLUMNS.routes}>
        {SOURCE_ROUTE_LABELS.map((label) => (
          <span key={label} className={SOURCE_ROW_COLUMNS.routeRate}>
            {label}
          </span>
        ))}
      </div>
      <span
        data-source-column='mode'
        className={`${SOURCE_ROW_COLUMNS.mode} pl-2.5`}
      >
        线路
      </span>
      <span
        data-source-column='enabled'
        className={SOURCE_ROW_COLUMNS.enabled}
        aria-hidden='true'
      />
      <span
        data-source-column='more'
        className={SOURCE_ROW_COLUMNS.more}
        aria-hidden='true'
      />
    </div>
  );
}

// 各统计列的骨架内容：整表骨架与实际行在该列数据返回前共用
export function SourceQualitySkeleton() {
  return (
    <div className={HEALTH_SCORE_BLOCK_CLASS} aria-hidden='true'>
      <SkeletonText
        className={HEALTH_SCORE_NUMBER_CLASS}
        barClassName='h-3.5 w-full rounded'
      />
      <span className={HEALTH_MINI_STRIP_CLASS}>
        {Array.from({ length: 7 }, (_, index) => (
          <span key={index} className={`skeleton ${HEALTH_MINI_DAY_CLASS}`} />
        ))}
      </span>
    </div>
  );
}

export function SourceUsageSkeleton() {
  return (
    <>
      <SkeletonText
        className={`${SOURCE_USAGE_VALUE_CLASS} justify-end`}
        barClassName='h-3.5 w-3/4 rounded'
      />
      <SkeletonText
        className={`${SOURCE_USAGE_COUNT_CLASS} justify-end`}
        barClassName='h-3 w-1/2 rounded'
      />
    </>
  );
}

export function SourceRoutesSkeleton() {
  return SOURCE_ROUTE_LABELS.map((label) => (
    <SkeletonText
      key={label}
      className={`${SOURCE_ROW_COLUMNS.routeRate} justify-end text-xs tabular-nums`}
      barClassName='h-3 w-3/4 rounded'
    />
  ));
}

export function SourceColumnSkeleton() {
  return (
    <div className={SOURCE_ROW_TRAILING_CLASS} aria-hidden='true'>
      <div data-source-column='quality' className={SOURCE_ROW_COLUMNS.quality}>
        <SourceQualitySkeleton />
      </div>
      <div data-source-column='usage' className={SOURCE_ROW_COLUMNS.usage}>
        <SourceUsageSkeleton />
      </div>
      <div data-source-column='routes' className={SOURCE_ROW_COLUMNS.routes}>
        <SourceRoutesSkeleton />
      </div>
      <div
        data-source-column='mode'
        className={`skeleton h-8 rounded-full ${SOURCE_ROW_COLUMNS.mode}`}
      />
      <div
        data-source-column='enabled'
        className={`skeleton h-6 rounded-full ${SOURCE_ROW_COLUMNS.enabled}`}
      />
      <div
        data-source-column='more'
        className={`skeleton h-8 rounded-lg ${SOURCE_ROW_COLUMNS.more}`}
      />
    </div>
  );
}
