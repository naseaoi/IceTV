import { Fragment } from 'react';

import {
  HEALTH_PANEL_MUTED_CLASS as MUTED_CLASS,
  HEALTH_PANEL_STACK_CLASS,
  HealthPanelFooter,
  HealthPanelHeader,
  HealthPanelMetric,
  HealthPanelSection,
} from '@/features/admin/components/HealthPanel';
import type { AdminSourceAlertDetail } from '@/features/admin/lib/admin-alerts';
import { formatLastOkDate } from '@/features/admin/lib/health-date';
import type { SourceHealthReportItem } from '@/lib/source-quality-policy';

import {
  formatHours,
  formatPercent,
  formatStallRatio,
  formatStallsPer10Min,
  getSourceHealthDimensions,
  getStallMetrics,
  isSourceStuttering,
  isStallRatioOverLimit,
  isStallsPer10MinOverLimit,
  SOURCE_DAILY_STATUS,
  SOURCE_HEALTH_CHIP_CLASS,
  SOURCE_HEALTH_SCORE_CLASS,
  SOURCE_HEALTH_TIER_LABEL,
  SOURCE_SMOOTH_MEDIA_LABEL,
  SOURCE_SMOOTH_ROUTE_LABEL,
  STALL_RATIO_LIMIT_LABEL,
  STALLS_PER_10_MIN_LIMIT_LABEL,
} from './sourceHealthView';
import {
  type PlayFailureRow,
  PLAY_FAILURE_KIND_LABEL,
  PLAY_FAILURE_STAGE_LABEL,
} from './sourceRouteView';

export function SourceHealthPanel({
  item,
  alert,
  days,
  playFailures,
}: {
  item: SourceHealthReportItem | null;
  alert: AdminSourceAlertDetail | null;
  days: number;
  playFailures?: readonly PlayFailureRow[];
}) {
  const tier = item?.tier ?? 'insufficient';
  return (
    <div className={HEALTH_PANEL_STACK_CLASS}>
      <HealthPanelHeader
        score={item?.score ?? null}
        label={SOURCE_HEALTH_TIER_LABEL[tier]}
        scoreClassName={SOURCE_HEALTH_SCORE_CLASS[tier]}
        chipClassName={SOURCE_HEALTH_CHIP_CLASS[tier]}
        days={days}
      >
        {alert && (
          <div
            className={`rounded-lg px-2.5 py-2 ${SOURCE_HEALTH_CHIP_CLASS.offline}`}
          >
            <p className='font-medium'>
              持续失效 · {formatLastOkDate(alert.lastSuccessDate)}成功
            </p>
            <p>
              最后成功后有 {alert.failureDays} 天搜索失败，共{' '}
              {alert.failureCount} 次
            </p>
          </div>
        )}
        {item && item.smoothRate !== null && isSourceStuttering(item) && (
          <p
            className={`rounded-lg px-2.5 py-2 ${SOURCE_HEALTH_CHIP_CLASS.poor}`}
          >
            卡顿多 · 播放流畅 {formatPercent(item.smoothRate)}
          </p>
        )}
      </HealthPanelHeader>
      {item ? (
        <>
          <HealthPanelSection>
            <div className={HEALTH_PANEL_STACK_CLASS}>
              {getSourceHealthDimensions(item).map((dimension) => (
                <HealthPanelMetric key={dimension.label} {...dimension} />
              ))}
              {(item.smoothWatchMs > 0 || item.smoothBreakdown.length > 0) && (
                <StallDiagnostics item={item} />
              )}
            </div>
          </HealthPanelSection>
          {!!playFailures?.length && (
            <HealthPanelSection label='播放失败'>
              <h3 className='text-xs font-medium'>播放失败</h3>
              <table className='w-full text-xs'>
                <thead className={`text-xs ${MUTED_CLASS}`}>
                  <tr>
                    <th className='pb-1 text-left font-normal'>阶段 / 原因</th>
                    <th className='pb-1 text-right font-normal'>播放</th>
                    <th className='pb-1 text-right font-normal'>测速</th>
                  </tr>
                </thead>
                <tbody>
                  {playFailures.map((row) => (
                    <tr key={`${row.stage}-${row.kind}`}>
                      <th scope='row' className='py-1 text-left font-normal'>
                        {PLAY_FAILURE_STAGE_LABEL[row.stage]}{' '}
                        {PLAY_FAILURE_KIND_LABEL[row.kind]}
                      </th>
                      <td className='text-right tabular-nums'>
                        {row.playCount}
                      </td>
                      <td className='text-right tabular-nums'>
                        {row.probeCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </HealthPanelSection>
          )}
          <HealthPanelFooter
            daily={item.daily}
            statuses={SOURCE_DAILY_STATUS}
            label='最近可用'
            value={formatLastOkDate(item.lastOkDate)}
          />
        </>
      ) : (
        <p className={MUTED_CLASS}>暂无质量数据</p>
      )}
    </div>
  );
}

const OVER_LIMIT_CLASS = SOURCE_HEALTH_SCORE_CLASS.poor;

function StallCells({
  ratio,
  per10Min,
  watchMs,
}: {
  ratio: number | null;
  per10Min: number | null;
  watchMs: number;
}) {
  return (
    <>
      <td
        className={`text-right tabular-nums ${isStallRatioOverLimit(ratio) ? OVER_LIMIT_CLASS : ''}`}
      >
        {formatStallRatio(ratio)}
      </td>
      <td
        className={`text-right tabular-nums ${isStallsPer10MinOverLimit(per10Min) ? OVER_LIMIT_CLASS : ''}`}
      >
        {formatStallsPer10Min(per10Min)}
      </td>
      <td className='text-right tabular-nums'>{formatHours(watchMs)}</td>
    </>
  );
}

/** 播放流畅维度的卡顿明细：合计按有效样本日统计，分层保留全部采集样本。 */
function StallDiagnostics({ item }: { item: SourceHealthReportItem }) {
  return (
    <section
      aria-label='卡顿'
      className='rounded-lg bg-gray-50 px-2.5 py-2 dark:bg-white/[0.04]'
    >
      <table className='w-full text-xs'>
        <thead className={MUTED_CLASS}>
          <tr className='align-bottom'>
            <th className='pb-1 text-left font-normal'>线路</th>
            <th className='pb-1 text-right font-normal'>
              卡顿率
              <span className='block text-[10px]'>
                {STALL_RATIO_LIMIT_LABEL}
              </span>
            </th>
            <th className='pb-1 text-right font-normal'>
              次/10分
              <span className='block text-[10px]'>
                {STALLS_PER_10_MIN_LIMIT_LABEL}
              </span>
            </th>
            <th className='pb-1 text-right font-normal'>时长</th>
          </tr>
        </thead>
        <tbody>
          <tr className='font-medium'>
            <th
              scope='row'
              className='py-1 text-left font-medium'
              title='仅统计有效样本日，分层含全部采集样本'
            >
              合计
            </th>
            <StallCells
              ratio={item.stallRatio}
              per10Min={item.stallsPer10Min}
              watchMs={item.smoothWatchMs}
            />
          </tr>
          {item.smoothBreakdown.map((layer) => {
            const metrics = getStallMetrics(
              layer.stallMs,
              layer.watchMs,
              layer.stallCount,
            );
            return (
              <Fragment key={`${layer.routeMode}-${layer.mediaType}`}>
                <tr>
                  <th scope='row' className='py-1 text-left font-normal'>
                    {SOURCE_SMOOTH_ROUTE_LABEL[layer.routeMode]}{' '}
                    {SOURCE_SMOOTH_MEDIA_LABEL[layer.mediaType]}
                  </th>
                  <StallCells
                    ratio={metrics.stallRatio}
                    per10Min={metrics.stallsPer10Min}
                    watchMs={layer.watchMs}
                  />
                </tr>
                {layer.unknownMs >= 60_000 && (
                  <tr>
                    <td
                      colSpan={4}
                      className={`pb-1 text-[11px] ${MUTED_CLASS}`}
                    >
                      未归因等待 {Math.round(layer.unknownMs / 60_000)} 分钟
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
