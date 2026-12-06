import { Fragment } from 'react';

import {
  HEALTH_PANEL_MUTED_CLASS as MUTED_CLASS,
  HEALTH_PANEL_STACK_CLASS,
  HealthPanelFooter,
  HealthPanelHeader,
  HealthPanelMetric,
  HealthPanelSection,
  HealthPanelStats,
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
  SOURCE_DAILY_STATUS,
  SOURCE_HEALTH_CHIP_CLASS,
  SOURCE_HEALTH_SCORE_CLASS,
  SOURCE_HEALTH_TIER_LABEL,
  SOURCE_SMOOTH_MEDIA_LABEL,
  SOURCE_SMOOTH_ROUTE_LABEL,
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
          {(item.smoothWatchMs > 0 || item.smoothBreakdown.length > 0) && (
            <HealthPanelSection label='卡顿'>
              <h3 className='text-xs font-medium'>卡顿</h3>
              <HealthPanelStats
                items={[
                  ['卡顿率', formatStallRatio(item.stallRatio)],
                  ['每 10 分钟', formatStallsPer10Min(item.stallsPer10Min)],
                  ['有效时长', formatHours(item.smoothWatchMs)],
                ]}
              />
              {item.smoothBreakdown.length > 0 && (
                <table className='w-full text-xs'>
                  <thead className={`text-xs ${MUTED_CLASS}`}>
                    <tr>
                      <th className='pb-1 text-left font-normal'>
                        线路 / 媒体
                      </th>
                      <th className='pb-1 text-right font-normal'>卡顿率</th>
                      <th className='pb-1 text-right font-normal'>次/10分</th>
                      <th className='pb-1 text-right font-normal'>采集时长</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.smoothBreakdown.map((layer) => {
                      const metrics = getStallMetrics(
                        layer.stallMs,
                        layer.watchMs,
                        layer.stallCount,
                      );
                      return (
                        <Fragment key={`${layer.routeMode}-${layer.mediaType}`}>
                          <tr>
                            <th
                              scope='row'
                              className='py-1 text-left font-normal'
                            >
                              {SOURCE_SMOOTH_ROUTE_LABEL[layer.routeMode]}{' '}
                              {SOURCE_SMOOTH_MEDIA_LABEL[layer.mediaType]}
                            </th>
                            <td className='text-right tabular-nums'>
                              {formatStallRatio(metrics.stallRatio)}
                            </td>
                            <td className='text-right tabular-nums'>
                              {formatStallsPer10Min(metrics.stallsPer10Min)}
                            </td>
                            <td className='text-right tabular-nums'>
                              {formatHours(layer.watchMs)}
                            </td>
                          </tr>
                          {layer.unknownMs >= 60_000 && (
                            <tr>
                              <td
                                colSpan={4}
                                className={`pb-1 text-[11px] ${MUTED_CLASS}`}
                              >
                                未归因等待{' '}
                                {Math.round(layer.unknownMs / 60_000)} 分钟
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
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
