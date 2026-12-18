'use client';

import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import type { CSSProperties } from 'react';

import MoreMenu from '@/components/MoreMenu';
import Select from '@/components/Select';
import { AdminStatusSwitch } from '@/features/admin/components/AdminStatusSwitch';
import { SourceHealthStatus } from '@/features/admin/components/tabs/video-source/SourceHealthStatus';
import { SOURCE_HEALTH_CHIP_CLASS } from '@/features/admin/components/tabs/video-source/sourceHealthView';
import {
  type SourceRouteStatsView,
  formatRouteDetails,
  getSourceRouteAdvice,
} from '@/features/admin/components/tabs/video-source/sourceRouteView';
import { isRangeSelectEvent } from '@/features/admin/hooks/useKeySelection';
import {
  type SourceUsageItem,
  SOURCE_USAGE_DAYS,
} from '@/features/admin/hooks/useSourceInsights';
import type { AdminSourceAlertDetail } from '@/features/admin/lib/admin-alerts';
import { checkboxStyles } from '@/features/admin/lib/buttonStyles';
import { HEALTH_SCORE_CLASS } from '@/features/admin/lib/health-styles';
import { DataSource } from '@/features/admin/types/internal';
import {
  type SourceProxyMode,
  DEFAULT_SOURCE_PROXY_MODE,
} from '@/lib/proxy-modes';
import type { SourceHealthReportItem } from '@/lib/source-quality-policy';

import {
  SOURCE_ROUTE_LABELS,
  SOURCE_ROW_CLASS,
  SOURCE_ROW_COLUMNS,
  SOURCE_ROW_TRAILING_CLASS,
  SOURCE_USAGE_COUNT_CLASS,
  SOURCE_USAGE_VALUE_CLASS,
  SourceQualitySkeleton,
  SourceRoutesSkeleton,
  SourceUsageSkeleton,
} from './sourceRowColumns';

export type SourceValidationStatus = {
  text: string;
  className: string;
  icon: string;
  message: string;
};

const PROXY_MODE_OPTIONS = [
  { value: 'auto', label: '自动' },
  { value: 'browser', label: '直连' },
  { value: 'server', label: '代理' },
  { value: 'relay', label: '清单中转' },
];

const PROXY_MODE_LABEL = Object.fromEntries(
  PROXY_MODE_OPTIONS.map((option) => [option.value, option.label]),
) as Record<SourceProxyMode, string>;

function isSourceProxyMode(value: string): value is SourceProxyMode {
  return (
    value === 'auto' ||
    value === 'browser' ||
    value === 'server' ||
    value === 'relay'
  );
}

interface SortableSourceRowProps {
  source: DataSource;
  isSelected: boolean;
  // 拖动另一勾选行时，本行将随之移动
  isFollowingGroupDrag?: boolean;
  validationStatus: SourceValidationStatus | null;
  sourceRouteStats: SourceRouteStatsView | null;
  sourceHealth: SourceHealthReportItem | null;
  sourceAlert?: AdminSourceAlertDetail | null;
  isHighlighted?: boolean;
  healthDays: number;
  sourceUsage?: SourceUsageItem | null;
  // 对应统计尚未返回：显示该列骨架，不把「—」当成无数据
  isHealthLoading?: boolean;
  isRouteStatsLoading?: boolean;
  isUsageLoading?: boolean;
  isProxyModeLoading: boolean;
  isSortingDisabled?: boolean;
  isToggleLoading: boolean;
  isAdminOnlyLoading: boolean;
  isBrowseLoading: boolean;
  isNsfwLoading: boolean;
  onToggleNsfw: (key: string) => void;
  isDeleteLoading: boolean;
  isValidationLoading: boolean;
  onSelectSource: (key: string, checked: boolean, range: boolean) => void;
  onChangeProxyMode: (key: string, proxyMode: SourceProxyMode) => void;
  onToggleEnable: (key: string) => void;
  onToggleAdminOnly: (key: string) => void;
  onToggleBrowse: (key: string) => void;
  onValidate: (key: string) => void;
  onEdit: (source: DataSource) => void;
  onDelete: (key: string) => void;
}

export function SortableSourceRow({
  source,
  isSelected,
  isFollowingGroupDrag = false,
  validationStatus,
  sourceRouteStats,
  sourceHealth,
  sourceAlert = null,
  isHighlighted = false,
  healthDays,
  sourceUsage = null,
  isHealthLoading = false,
  isRouteStatsLoading = false,
  isUsageLoading = false,
  isProxyModeLoading,
  isSortingDisabled = false,
  isToggleLoading,
  isAdminOnlyLoading,
  isBrowseLoading,
  isNsfwLoading,
  onToggleNsfw,
  isDeleteLoading,
  isValidationLoading,
  onSelectSource,
  onChangeProxyMode,
  onToggleEnable,
  onToggleAdminOnly,
  onToggleBrowse,
  onValidate,
  onEdit,
  onDelete,
}: SortableSourceRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({ id: source.key, disabled: isSortingDisabled });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  } as CSSProperties;
  const proxyMode = source.proxyMode || DEFAULT_SOURCE_PROXY_MODE;

  const routeDetails = formatRouteDetails(sourceRouteStats, healthDays);
  const routeAdvice = getSourceRouteAdvice(proxyMode, sourceRouteStats);
  const usageHours = sourceUsage ? sourceUsage.watchSeconds / 3600 : 0;
  const usageSummary = sourceUsage
    ? `${usageHours >= 10 ? Math.round(usageHours) : usageHours.toFixed(1)}h`
    : '—';
  const usageTitle = sourceUsage
    ? `${SOURCE_USAGE_DAYS}天观看 ${usageHours.toFixed(1)} 小时 · ${sourceUsage.userCount} 位用户 · ${sourceUsage.workCount} 部作品`
    : `${SOURCE_USAGE_DAYS}天内无人观看`;
  const description = [source.api, source.detail].filter(Boolean).join(' · ');
  return (
    <li
      ref={setNodeRef}
      style={style}
      data-source-key={source.key}
      className={`${SOURCE_ROW_CLASS} transition-colors duration-500 last:rounded-b-xl ${
        isFollowingGroupDrag ? 'opacity-40' : ''
      } ${
        isHighlighted
          ? 'bg-red-50 dark:bg-red-950/30'
          : 'bg-white hover:bg-gray-50 dark:bg-gray-900 dark:hover:bg-white/[0.02]'
      }`}
    >
      <button
        type='button'
        className={`shrink-0 text-gray-400 ${isSortingDisabled ? 'cursor-not-allowed opacity-40' : 'cursor-grab'}`}
        style={{ touchAction: isSortingDisabled ? 'auto' : 'none' }}
        {...attributes}
        {...(isSortingDisabled ? {} : listeners)}
        aria-label={`拖动排序 ${source.name}`}
        aria-disabled={isSortingDisabled}
        disabled={isSortingDisabled}
        aria-describedby={undefined}
        aria-roledescription={undefined}
        tabIndex={-1}
      >
        <GripVertical size={16} />
      </button>
      <input
        type='checkbox'
        aria-label={`选择 ${source.name}`}
        checked={isSelected}
        onChange={(event) =>
          onSelectSource(
            source.key,
            event.target.checked,
            isRangeSelectEvent(event),
          )
        }
        className={`shrink-0 ${checkboxStyles}`}
      />
      <div className={`min-w-0 flex-1 ${source.disabled ? 'opacity-50' : ''}`}>
        <div className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1'>
          <span
            className='truncate text-sm font-medium text-gray-900 dark:text-gray-100'
            title={source.name}
          >
            {source.name}
          </span>
          <span
            className='max-w-full truncate rounded bg-gray-100 px-1.5 font-mono text-xs text-gray-500 dark:bg-white/[0.06] dark:text-gray-400'
            title={source.key}
          >
            {source.key}
          </span>
          {source.disabled && (
            <span className='text-xs text-gray-500 dark:text-gray-400'>
              已停用
            </span>
          )}
          {routeAdvice?.kind === 'mode' && (
            <button
              type='button'
              className='rounded bg-yellow-100 px-1.5 text-xs text-yellow-800 transition-colors hover:bg-yellow-200 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-yellow-900/20 dark:text-yellow-300 dark:hover:bg-yellow-900/40'
              title={`${routeAdvice.detail}
点击改为${PROXY_MODE_LABEL[routeAdvice.target]}`}
              disabled={isProxyModeLoading}
              onClick={() => onChangeProxyMode(source.key, routeAdvice.target)}
            >
              {routeAdvice.label}
            </button>
          )}
          {routeAdvice?.kind === 'dead' && (
            <span
              className={`rounded px-1.5 text-xs ${SOURCE_HEALTH_CHIP_CLASS.poor}`}
              title={routeAdvice.detail}
            >
              {routeAdvice.label}
            </span>
          )}
          {source.nsfw && (
            <span className='rounded bg-gray-100 px-1.5 text-xs text-gray-600 dark:bg-white/[0.06] dark:text-gray-300'>
              成人内容
            </span>
          )}
          {source.adminOnly && (
            <span className='rounded bg-gray-100 px-1.5 text-xs text-gray-600 dark:bg-white/[0.06] dark:text-gray-300'>
              仅管理员
            </span>
          )}
          {validationStatus && (
            <span
              className={`rounded px-1.5 text-xs ${validationStatus.className}`}
              title={validationStatus.message}
            >
              {validationStatus.text}
            </span>
          )}
        </div>
        <p
          className='mt-1 truncate text-xs text-gray-500 dark:text-gray-400'
          title={description}
        >
          {description}
        </p>
      </div>
      <div className={SOURCE_ROW_TRAILING_CLASS}>
        <div
          data-source-column='quality'
          className={SOURCE_ROW_COLUMNS.quality}
        >
          {isHealthLoading ? (
            <SourceQualitySkeleton />
          ) : (
            <SourceHealthStatus
              item={sourceHealth}
              alert={sourceAlert}
              days={healthDays}
              name={source.name}
              playFailures={sourceRouteStats?.playFailures}
            />
          )}
        </div>
        <div
          data-source-column='usage'
          className={SOURCE_ROW_COLUMNS.usage}
          title={isUsageLoading ? undefined : usageTitle}
        >
          {isUsageLoading ? (
            <SourceUsageSkeleton />
          ) : (
            <>
              <div
                className={`${SOURCE_USAGE_VALUE_CLASS} ${sourceUsage ? 'text-gray-900 dark:text-gray-100' : HEALTH_SCORE_CLASS.insufficient}`}
              >
                {usageSummary}
              </div>
              {sourceUsage && (
                <div className={SOURCE_USAGE_COUNT_CLASS}>
                  {sourceUsage.userCount} 人
                </div>
              )}
            </>
          )}
        </div>
        <div
          data-source-column='routes'
          className={SOURCE_ROW_COLUMNS.routes}
          title={isRouteStatsLoading ? undefined : routeDetails}
          aria-label='线路成功率'
          aria-busy={isRouteStatsLoading || undefined}
        >
          {isRouteStatsLoading ? (
            <SourceRoutesSkeleton />
          ) : (
            [
              sourceRouteStats?.browser,
              sourceRouteStats?.server,
              sourceRouteStats?.serverFallback,
            ].map((stats, index) => {
              const rate = stats?.successRate ?? null;
              const value = rate === null ? '—' : `${Math.round(rate * 100)}%`;
              return (
                <span
                  key={SOURCE_ROUTE_LABELS[index]}
                  aria-label={`${SOURCE_ROUTE_LABELS[index]} ${value}`}
                  className={`${SOURCE_ROW_COLUMNS.routeRate} text-xs tabular-nums ${rate === null ? HEALTH_SCORE_CLASS.insufficient : rate < 0.5 ? HEALTH_SCORE_CLASS.poor : 'text-gray-500 dark:text-gray-400'}`}
                >
                  {value}
                </span>
              );
            })
          )}
        </div>
        <div data-source-column='mode' className={SOURCE_ROW_COLUMNS.mode}>
          <Select
            variant='pill'
            className='w-full'
            triggerClassName='w-full justify-between whitespace-nowrap'
            align='end'
            value={proxyMode}
            onChange={(value) => {
              if (isSourceProxyMode(value))
                onChangeProxyMode(source.key, value);
            }}
            options={PROXY_MODE_OPTIONS}
            disabled={isProxyModeLoading}
            showSelectedIcon={false}
            ariaLabel={`${source.name}流量路由`}
          />
        </div>
        <div
          data-source-column='enabled'
          className={SOURCE_ROW_COLUMNS.enabled}
        >
          <AdminStatusSwitch
            enabled={!source.disabled}
            isLoading={isToggleLoading}
            ariaLabel={`${source.name}状态`}
            onToggle={() => onToggleEnable(source.key)}
          />
        </div>
        <div data-source-column='more' className={SOURCE_ROW_COLUMNS.more}>
          <MoreMenu
            label={`${source.name} 的操作`}
            items={[
              {
                label: '编辑',
                onSelect: () => onEdit(source),
                disabled: isDeleteLoading,
              },
              {
                label: '检测',
                onSelect: () => onValidate(source.key),
                disabled: isValidationLoading,
              },
              {
                label: source.nsfw ? '取消成人内容标记' : '标记为成人内容',
                onSelect: () => onToggleNsfw(source.key),
                disabled: isNsfwLoading,
              },
              {
                label: source.adminOnly ? '对所有用户开放' : '仅管理员可用',
                onSelect: () => onToggleAdminOnly(source.key),
                disabled: isAdminOnlyLoading,
              },
              {
                label: source.browseDisabled ? '开启分类浏览' : '关闭分类浏览',
                onSelect: () => onToggleBrowse(source.key),
                disabled: isBrowseLoading,
              },
              {
                label: '删除',
                onSelect: () => onDelete(source.key),
                danger: true,
                disabled: isDeleteLoading,
              },
            ]}
          />
        </div>
      </div>
    </li>
  );
}
