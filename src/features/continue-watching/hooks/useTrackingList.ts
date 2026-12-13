'use client';

import { useCallback, useEffect, useState } from 'react';

import type { TrackingListSeed } from '@/features/continue-watching/lib/tracking-calendar';
import { fetchTrackingCalendar } from '@/features/continue-watching/lib/tracking-calendar-client';
import { type CacheUpdateEvent, subscribeToDataUpdates } from '@/lib/db.client';
import { getErrorMessage, isAbortError } from '@/lib/user-facing-error';

const STATE_EVENTS: CacheUpdateEvent[] = ['playRecordStatesUpdated'];
// 写入结束后再回源，避免在落库前读回旧数据
const LIBRARY_WRITTEN_EVENT = 'userLibraryUpdated';

// 刚完成服务端查询时复用同次渲染的数据；后退恢复、预取的旧种子重新验证
const FRESH_SEED_MS = 5_000;

function needsRevalidation(complete: boolean, fetchedAt: number): boolean {
  const age = Date.now() - fetchedAt;
  return !complete || fetchedAt <= 0 || age < 0 || age >= FRESH_SEED_MS;
}

export function useTrackingList(seed: TrackingListSeed) {
  const { complete, fetchedAt } = seed;
  const [items, setItems] = useState(seed.items);
  // 服务端没有完成查询（fetchedAt 为 0）时，首次回源前不知道真实条目
  const [loaded, setLoaded] = useState(fetchedAt > 0);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // 以查询时间识别种子：服务端重新渲染给出新种子时以它为准，调用方每次渲染新建对象也不会反复重置
  const [appliedFetchedAt, setAppliedFetchedAt] = useState(fetchedAt);
  if (appliedFetchedAt !== fetchedAt) {
    setAppliedFetchedAt(fetchedAt);
    setItems(seed.items);
    setLoaded(fetchedAt > 0);
    setError(null);
  }

  useEffect(() => {
    let controller: AbortController | null = null;
    const load = () => {
      controller?.abort();
      const current = new AbortController();
      controller = current;
      fetchTrackingCalendar(current.signal)
        .then((nextItems) => {
          if (current.signal.aborted) return;
          setItems(nextItems);
          setLoaded(true);
          setError(null);
        })
        .catch((error) => {
          if (current.signal.aborted || isAbortError(error)) return;
          // 已有列表时刷新失败保留当前内容，只有尚未加载过才展示错误
          console.warn('追更列表刷新失败', error);
          setError(getErrorMessage(error, '追更列表加载失败'));
        });
    };
    if (attempt > 0 || needsRevalidation(complete, fetchedAt)) load();
    const unsubscribes = STATE_EVENTS.map((event) =>
      subscribeToDataUpdates(event, load),
    );
    window.addEventListener(LIBRARY_WRITTEN_EVENT, load);
    return () => {
      controller?.abort();
      for (const unsubscribe of unsubscribes) unsubscribe();
      window.removeEventListener(LIBRARY_WRITTEN_EVENT, load);
    };
  }, [complete, fetchedAt, attempt]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((value) => value + 1);
  }, []);

  return { items, loaded, error: loaded ? null : error, retry };
}
