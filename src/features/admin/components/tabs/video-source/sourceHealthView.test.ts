import type { SourceHealthReportItem } from '@/lib/source-quality-policy';

import {
  formatHours,
  formatStallRatio,
  formatStallsPer10Min,
  getProxyStutterNotice,
  getSourceHealthDimensions,
  getStallMetrics,
  isSourceCleanupCandidate,
  isSourceStuttering,
  sortByHealth,
} from './sourceHealthView';

const HOUR_MS = 60 * 60 * 1000;

function item(
  overrides: Partial<SourceHealthReportItem> = {},
): SourceHealthReportItem {
  return {
    source: 'a',
    score: 90,
    tier: 'good',
    searchAttempts: 40,
    searchAvailability: 0.95,
    avgSearchLatencyMs: 1250,
    playReporterDays: 6,
    playSuccessRate: 0.8,
    smoothReporterDays: 0,
    smoothAccounts: 0,
    smoothRate: null,
    stallRatio: null,
    stallsPer10Min: null,
    smoothWatchMs: 0,
    smoothBreakdown: [],
    lastOkDate: '2026-11-04',
    daily: [],
    ...overrides,
  };
}

describe('sourceHealthView', () => {
  it('flags only poor and offline sources for cleanup', () => {
    expect(isSourceCleanupCandidate(item({ tier: 'poor' }))).toBe(true);
    expect(isSourceCleanupCandidate(item({ tier: 'offline' }))).toBe(true);
    expect(isSourceCleanupCandidate(item({ tier: 'insufficient' }))).toBe(
      false,
    );
    expect(isSourceCleanupCandidate(null)).toBe(false);
  });

  it('维度采用原始比率和策略门槛，保留样本说明', () => {
    expect(getSourceHealthDimensions(item())).toEqual([
      {
        label: '搜索可用',
        rate: 0.95,
        scored: true,
        sample: '40 次 · 平均 1.3 秒',
      },
      {
        label: '播放可用',
        rate: 0.8,
        scored: true,
        sample: '6 上报者日 · 含测速',
      },
      {
        label: '播放流畅',
        rate: null,
        scored: false,
        sample: '0 上报者日 · 0 人',
      },
    ]);
    const dimensions = (overrides: Partial<SourceHealthReportItem>) =>
      getSourceHealthDimensions(item(overrides)).map(({ scored }) => scored);
    expect(
      dimensions({
        searchAttempts: 9,
        playReporterDays: 2,
        smoothReporterDays: 19,
        smoothAccounts: 5,
      }),
    ).toEqual([false, false, false]);
    expect(
      dimensions({
        searchAttempts: 10,
        playReporterDays: 3,
        smoothReporterDays: 20,
        smoothAccounts: 5,
      }),
    ).toEqual([true, true, true]);
    expect(dimensions({ smoothReporterDays: 20, smoothAccounts: 4 })[2]).toBe(
      false,
    );
    expect(
      getSourceHealthDimensions(item({ avgSearchLatencyMs: 200 }))[0].sample,
    ).toBe('40 次 · 平均 200 毫秒');
    expect(
      getSourceHealthDimensions(item({ avgSearchLatencyMs: null }))[0].sample,
    ).toBe('40 次');
  });

  it('卡顿分母包含已归因等待，空观察保留空值', () => {
    const metrics = getStallMetrics(60_000, 3_600_000, 6);
    expect(metrics.stallRatio).toBeCloseTo(60_000 / 3_660_000);
    expect(metrics.stallsPer10Min).toBeCloseTo(3_600_000 / 3_660_000);
    expect(formatStallRatio(metrics.stallRatio)).toBe('1.6%');
    expect(formatStallsPer10Min(metrics.stallsPer10Min)).toBe('1.0');
    expect(getStallMetrics(0, 0, 0)).toEqual({
      stallRatio: null,
      stallsPer10Min: null,
    });
    expect(formatStallRatio(null)).toBe('—');
    expect(formatStallsPer10Min(null)).toBe('—');
    expect(formatHours(8.5 * HOUR_MS)).toBe('8.5 小时');
    expect(formatHours(10 * HOUR_MS)).toBe('10 小时');
  });

  it('flags stuttering only when the smoothness dimension is scored', () => {
    const scored = { smoothReporterDays: 20, smoothAccounts: 5 };
    expect(isSourceStuttering(item({ ...scored, smoothRate: 0.8 }))).toBe(true);
    expect(isSourceStuttering(item({ ...scored, smoothRate: 0.9 }))).toBe(
      false,
    );
    expect(
      isSourceStuttering(
        item({ smoothReporterDays: 19, smoothAccounts: 5, smoothRate: 0.2 }),
      ),
    ).toBe(false);
    expect(isSourceStuttering(item({ ...scored, smoothRate: 0.8499 }))).toBe(
      true,
    );
    expect(isSourceStuttering(item({ ...scored, smoothRate: 0.85 }))).toBe(
      false,
    );
    expect(isSourceStuttering(item({ ...scored, smoothRate: null }))).toBe(
      false,
    );
    expect(
      isSourceStuttering(
        item({ smoothReporterDays: 20, smoothAccounts: 4, smoothRate: 0.2 }),
      ),
    ).toBe(false);
    expect(isSourceStuttering(null)).toBe(false);
    expect(isSourceStuttering(undefined)).toBe(false);
  });

  it('notices proxy-wide stutter only when proxy is clearly worse', () => {
    const layer = (
      routeMode: 'browser' | 'server',
      watchMs: number,
      stallMs: number,
    ) => ({
      source: 'a',
      routeMode,
      mediaType: 'hls' as const,
      watchMs,
      stallMs,
      stallCount: 1,
      unknownMs: 0,
      reporterDays: 10,
    });
    const withLayers = (...layers: ReturnType<typeof layer>[]) => [
      item({ smoothBreakdown: layers }),
    ];
    expect(
      getProxyStutterNotice(
        withLayers(
          layer('browser', 20 * HOUR_MS, 0.005 * 20 * HOUR_MS),
          layer('server', 20 * HOUR_MS, 0.04 * 20 * HOUR_MS),
        ),
      ),
    ).toBe('代理线路整体卡顿率 3.8%，直连 0.5%，优先排查本站出口带宽');
    // 代理不足直连两倍
    expect(
      getProxyStutterNotice(
        withLayers(
          layer('browser', 20 * HOUR_MS, 0.02 * 20 * HOUR_MS),
          layer('server', 20 * HOUR_MS, 0.03 * 20 * HOUR_MS),
        ),
      ),
    ).toBeNull();
    // 直连观察不足
    expect(
      getProxyStutterNotice(
        withLayers(
          layer('browser', 5 * HOUR_MS, 0),
          layer('server', 20 * HOUR_MS, 0.04 * 20 * HOUR_MS),
        ),
      ),
    ).toBeNull();
  });

  it('sorts by tier, then score, then manual order', () => {
    const sources = ['off', 'none', 'n80', 'g90', 'n85', 'poor', 'n80b'].map(
      (key) => ({ key }),
    );
    const health = new Map<string, SourceHealthReportItem>([
      ['off', item({ source: 'off', tier: 'offline', score: 8 })],
      ['n80', item({ source: 'n80', tier: 'normal', score: 80 })],
      ['g90', item({ source: 'g90', tier: 'good', score: 90 })],
      ['n85', item({ source: 'n85', tier: 'normal', score: 85 })],
      ['poor', item({ source: 'poor', tier: 'poor', score: 30 })],
      ['n80b', item({ source: 'n80b', tier: 'normal', score: 80 })],
    ]);
    expect(sortByHealth(sources, health).map(({ key }) => key)).toEqual([
      'g90',
      'n85',
      'n80',
      'n80b',
      'none',
      'poor',
      'off',
    ]);
  });
});
