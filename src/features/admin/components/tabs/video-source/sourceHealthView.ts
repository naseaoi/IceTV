import {
  HEALTH_CHIP_CLASS,
  HEALTH_DAILY_CLASS,
  HEALTH_SCORE_CLASS,
} from '@/features/admin/lib/health-styles';
import {
  type SourceHealthReportItem,
  type SourceHealthTier,
  hasSourceSmoothDimension,
  isSmoothRateStuttering,
  SOURCE_HEALTH_MIN_PLAY_REPORTER_DAYS,
  SOURCE_HEALTH_MIN_SEARCH_ATTEMPTS,
  SOURCE_HEALTH_TIER_PRIORITY,
  SOURCE_SMOOTH_MAX_STALL_RATIO,
  SOURCE_SMOOTH_MAX_STALLS_PER_10_MIN,
} from '@/lib/source-quality-policy';
import type { SourceSmoothMediaType } from '@/lib/types';

const HOUR_MS = 60 * 60 * 1000;
// 代理出口判定：两条线路都要有足够观察时长，且代理卡顿率显著高于直连
const PROXY_STUTTER_MIN_WATCH_MS = 10 * HOUR_MS;
const PROXY_STUTTER_MIN_RATIO_FACTOR = 2;

export const SOURCE_SMOOTH_ROUTE_LABEL = {
  browser: '直连',
  server: '代理',
} as const;
export const SOURCE_SMOOTH_MEDIA_LABEL: Record<SourceSmoothMediaType, string> =
  {
    hls: 'HLS',
    mp4: 'MP4',
  };

export const SOURCE_HEALTH_TIER_LABEL: Record<SourceHealthTier, string> = {
  good: '优质',
  normal: '普通',
  poor: '低质',
  offline: '失联',
  insufficient: '样本不足',
};

export const SOURCE_HEALTH_SCORE_CLASS: Record<SourceHealthTier, string> =
  HEALTH_SCORE_CLASS;

export const SOURCE_HEALTH_CHIP_CLASS: Partial<
  Record<SourceHealthTier, string>
> = HEALTH_CHIP_CLASS;

export function sortByHealth<T extends { key: string }>(
  sources: readonly T[],
  health: ReadonlyMap<string, SourceHealthReportItem>,
): T[] {
  const rank = (source: T) => {
    const item = health.get(source.key);
    return {
      tier: SOURCE_HEALTH_TIER_PRIORITY[item?.tier ?? 'insufficient'],
      score: item?.score ?? -1,
    };
  };
  return sources
    .map((source, index) => ({ source, index, ...rank(source) }))
    .sort((a, b) => a.tier - b.tier || b.score - a.score || a.index - b.index)
    .map(({ source }) => source);
}

export function isSourceCleanupCandidate(
  item: SourceHealthReportItem | null | undefined,
): boolean {
  return item?.tier === 'poor' || item?.tier === 'offline';
}

export function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function formatLatency(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`;
}

export const SOURCE_DAILY_STATUS = {
  ok: { label: '正常', className: HEALTH_DAILY_CLASS.ok },
  degraded: { label: '不稳', className: HEALTH_DAILY_CLASS.degraded },
  down: { label: '异常', className: HEALTH_DAILY_CLASS.down },
  none: { label: '无样本', className: HEALTH_DAILY_CLASS.none },
};

export function getSourceHealthDimensions(item: SourceHealthReportItem) {
  return [
    {
      label: '搜索可用',
      rate: item.searchAvailability,
      scored: item.searchAttempts >= SOURCE_HEALTH_MIN_SEARCH_ATTEMPTS,
      sample: `${item.searchAttempts} 次${item.avgSearchLatencyMs === null ? '' : ` · 平均 ${formatLatency(item.avgSearchLatencyMs)}`}`,
    },
    {
      label: '播放可用',
      rate: item.playSuccessRate,
      scored: item.playReporterDays >= SOURCE_HEALTH_MIN_PLAY_REPORTER_DAYS,
      sample: `${item.playReporterDays} 上报者日 · 含测速`,
    },
    {
      label: '播放流畅',
      rate: item.smoothRate,
      scored: hasSourceSmoothDimension(item),
      sample: `${item.smoothReporterDays} 上报者日 · ${item.smoothAccounts} 人`,
    },
  ];
}

/** 流畅维度已计分且流畅日占比不足优质线，行内标出，提示质量分受卡顿拖累。 */
export function isSourceStuttering(
  item: SourceHealthReportItem | null | undefined,
): boolean {
  return (
    !!item &&
    hasSourceSmoothDimension(item) &&
    isSmoothRateStuttering(item.smoothRate)
  );
}

export function formatHours(ms: number): string {
  const hours = ms / HOUR_MS;
  return `${hours >= 10 ? Math.round(hours) : hours.toFixed(1)} 小时`;
}

/** 分层诊断与总览均以播放时长加已归因卡顿时长为分母，未知等待不计入。 */
export function getStallMetrics(
  stallMs: number,
  watchMs: number,
  stallCount: number,
) {
  const total = stallMs + watchMs;
  return {
    stallRatio: total > 0 ? stallMs / total : null,
    stallsPer10Min: total > 0 ? (stallCount * 600_000) / total : null,
  };
}

export const STALL_RATIO_LIMIT_LABEL = `≤${SOURCE_SMOOTH_MAX_STALL_RATIO * 100}%`;
export const STALLS_PER_10_MIN_LIMIT_LABEL = `≤${SOURCE_SMOOTH_MAX_STALLS_PER_10_MIN}`;

/** 与策略的单日流畅判定同口径：严格大于阈值才算超标。 */
export function isStallRatioOverLimit(ratio: number | null): boolean {
  return ratio !== null && ratio > SOURCE_SMOOTH_MAX_STALL_RATIO;
}

export function isStallsPer10MinOverLimit(value: number | null): boolean {
  return value !== null && value > SOURCE_SMOOTH_MAX_STALLS_PER_10_MIN;
}

export function formatStallRatio(ratio: number | null): string {
  return ratio === null ? '—' : `${(ratio * 100).toFixed(1)}%`;
}

export function formatStallsPer10Min(value: number | null): string {
  return value === null ? '—' : value.toFixed(1);
}

/**
 * 代理线路整体卡顿率明显高于直连时，瓶颈更可能在本站出口而非各源站。
 * 返回提示文案，条件不满足时返回 null。
 */
export function getProxyStutterNotice(
  items: Iterable<SourceHealthReportItem>,
): string | null {
  const totals = {
    browser: { watchMs: 0, stallMs: 0 },
    server: { watchMs: 0, stallMs: 0 },
  };
  for (const item of items) {
    for (const layer of item.smoothBreakdown) {
      totals[layer.routeMode].watchMs += layer.watchMs;
      totals[layer.routeMode].stallMs += layer.stallMs;
    }
  }
  const { browser, server } = totals;
  if (
    browser.watchMs < PROXY_STUTTER_MIN_WATCH_MS ||
    server.watchMs < PROXY_STUTTER_MIN_WATCH_MS
  ) {
    return null;
  }
  const ratio = (route: { watchMs: number; stallMs: number }) =>
    route.stallMs / (route.watchMs + route.stallMs);
  const serverRatio = ratio(server);
  const browserRatio = ratio(browser);
  if (
    serverRatio <= SOURCE_SMOOTH_MAX_STALL_RATIO ||
    serverRatio < browserRatio * PROXY_STUTTER_MIN_RATIO_FACTOR
  ) {
    return null;
  }
  return `代理线路整体卡顿率 ${(serverRatio * 100).toFixed(1)}%，直连 ${(browserRatio * 100).toFixed(1)}%，优先排查本站出口带宽`;
}
