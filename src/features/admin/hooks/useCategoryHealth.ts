'use client';

import { useCallback, useEffect, useState } from 'react';

import { adminGet, adminPost } from '@/features/admin/lib/api';
import type {
  CategoryHealthCheckResult,
  CategoryHealthReport,
  CategoryHealthReportItem,
} from '@/lib/category-health-types';
import { getErrorMessage } from '@/lib/user-facing-error';

export const CATEGORY_HEALTH_DAYS = 7;

// 检测由当前标签页持有，切换后台 tab 后仍保留在途锁与完成通知。
const inFlight = new Map<string, Promise<CategoryHealthCheckResult>>();
const checkSubscribers = new Set<(completed: boolean) => void>();
const notifyChecks = (completed: boolean) => {
  for (const subscriber of checkSubscribers) subscriber(completed);
};

async function checkCategory(query: string) {
  if (inFlight.has(query)) return;
  const request = adminPost<CategoryHealthCheckResult>(
    '/api/admin/category-health',
    { query },
    '检测分类失败',
  );
  inFlight.set(query, request);
  notifyChecks(false);
  try {
    return await request;
  } finally {
    inFlight.delete(query);
    // 请求失败也可能已经写入样本，通知仍挂载的实例读取服务端真相。
    notifyChecks(true);
  }
}

export function useCategoryHealth(reloadKey: unknown, enabled = true) {
  const [health, setHealth] = useState<Map<string, CategoryHealthReportItem>>(
    () => new Map(),
  );
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [checking, setChecking] = useState<ReadonlySet<string>>(
    () => new Set(inFlight.keys()),
  );
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    const syncChecks = (completed: boolean) => {
      setChecking(new Set(inFlight.keys()));
      if (completed && enabled) refresh();
    };
    checkSubscribers.add(syncChecks);
    syncChecks(false);
    return () => {
      checkSubscribers.delete(syncChecks);
    };
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    adminGet<CategoryHealthReport>(
      `/api/admin/category-health?days=${CATEGORY_HEALTH_DAYS}`,
      '读取分类运行状态失败',
      controller.signal,
    )
      .then((report) => {
        if (!Array.isArray(report.items)) {
          throw new Error('Invalid category health report');
        }
        if (!controller.signal.aborted) {
          setHealth(new Map(report.items.map((item) => [item.query, item])));
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setError(getErrorMessage(reason, '读取分类运行状态失败'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reloadKey, enabled, revision]);

  return { health, loading, error, refresh, check: checkCategory, checking };
}
