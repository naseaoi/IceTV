'use client';

import { useCallback, useEffect, useState } from 'react';

import { adminGet } from '@/features/admin/lib/api';
import type { SourceHealthReportItem } from '@/lib/source-quality-policy';
import type {
  SourcePlayFailureItem,
  SourceProxyFailureItem,
  SourceRouteStatsItem,
} from '@/lib/types';

export const SOURCE_INSIGHT_DAYS = 7;

export interface SourceInsights {
  routeStats: SourceRouteStatsItem[];
  proxyFailures: SourceProxyFailureItem[];
  playFailures: SourcePlayFailureItem[];
  health: Map<string, SourceHealthReportItem>;
  // 首次读取是否已返回（失败也算返回）；之后的刷新保留旧数据，不回到未返回
  routeStatsLoaded: boolean;
  healthLoaded: boolean;
}

const EMPTY_INSIGHTS: SourceInsights = {
  routeStats: [],
  proxyFailures: [],
  playFailures: [],
  health: new Map(),
  routeStatsLoaded: false,
  healthLoaded: false,
};

// 线路统计与源站质量两路独立读取，任一失败只清空该部分
export function useSourceInsights(
  reloadKey: unknown,
  enabled = true,
): SourceInsights & { refresh: () => void } {
  const [insights, setInsights] = useState<SourceInsights>(EMPTY_INSIGHTS);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const update = (patch: Partial<SourceInsights>) => {
      if (!cancelled) setInsights((prev) => ({ ...prev, ...patch }));
    };

    adminGet<{
      stats: SourceRouteStatsItem[];
      proxyFailures?: SourceProxyFailureItem[];
      playFailures?: SourcePlayFailureItem[];
    }>(
      `/api/admin/source-route-stats?days=${SOURCE_INSIGHT_DAYS}`,
      '读取路由统计失败',
    )
      .then((payload) =>
        update({
          routeStats: payload.stats || [],
          proxyFailures: payload.proxyFailures || [],
          playFailures: payload.playFailures || [],
          routeStatsLoaded: true,
        }),
      )
      .catch((error) => {
        console.warn('读取路由统计失败:', error);
        update({
          routeStats: [],
          proxyFailures: [],
          playFailures: [],
          routeStatsLoaded: true,
        });
      });
    adminGet<{ items: SourceHealthReportItem[] }>(
      `/api/admin/source-health?days=${SOURCE_INSIGHT_DAYS}`,
      '读取源站质量失败',
    )
      .then((payload) =>
        update({
          health: new Map(
            (payload.items || []).map((item) => [item.source, item]),
          ),
          healthLoaded: true,
        }),
      )
      .catch((error) => {
        console.warn('读取源站质量失败:', error);
        update({ health: new Map(), healthLoaded: true });
      });

    return () => {
      cancelled = true;
    };
  }, [reloadKey, enabled, revision]);

  return { ...insights, refresh };
}

export const SOURCE_USAGE_DAYS = 30;

export interface SourceUsageItem {
  source: string;
  sourceName: string;
  watchSeconds: number;
  userCount: number;
  workCount: number;
}

// 全站观看汇总按天变化，进入页面读一次即可，不随配置保存重新读取；返回 null 表示尚未返回
export function useSourceUsage(
  enabled = true,
): Map<string, SourceUsageItem> | null {
  const [usage, setUsage] = useState<Map<string, SourceUsageItem> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    adminGet<{ items: SourceUsageItem[] }>(
      `/api/admin/source-usage?days=${SOURCE_USAGE_DAYS}`,
      '读取源使用统计失败',
    )
      .then((payload) => {
        if (cancelled) return;
        setUsage(
          new Map((payload.items || []).map((item) => [item.source, item])),
        );
      })
      .catch((error) => {
        console.warn('读取源使用统计失败:', error);
        if (!cancelled) setUsage(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return usage;
}
