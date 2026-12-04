'use client';

import { useCallback, useEffect, useState } from 'react';

import { getSearchHistory, subscribeToDataUpdates } from '@/lib/db.client';

// enabled 为 false 时不读取，供顶栏等按需加载的入口延迟到首次聚焦
export function useSearchHistory(enabled = true) {
  const [history, setHistory] = useState<string[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const retry = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let updated = false;
    setLoading(true);
    setFailed(false);
    getSearchHistory()
      .then((next) => {
        if (!cancelled && !updated) setHistory(next);
      })
      .catch((error) => {
        if (!cancelled && !updated) setFailed(true);
        console.error('获取搜索历史失败:', error);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const unsubscribe = subscribeToDataUpdates<string[]>(
      'searchHistoryUpdated',
      (next) => {
        updated = true;
        setFailed(false);
        setHistory(next);
        setLoading(false);
      },
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [enabled, version]);

  return { history, loading, failed, retry };
}
