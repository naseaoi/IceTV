'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  type ContinueWatchingFilter,
  CONTINUE_WATCHING_PAGE_SIZE,
} from '@/features/continue-watching/lib/layout';
import {
  clearAllPlayRecords,
  deletePlayRecords,
  getPlayRecordPage,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { writeContinueWatchingPageCount } from '@/lib/local-preferences';
import { hasPlayRecordUpdate, isPlayRecordShelved } from '@/lib/play-records';
import type { PlayRecord, PlayRecordPage } from '@/lib/types';
import { getErrorMessage, isAbortError } from '@/lib/user-facing-error';

export type ContinueWatchingItem = PlayRecord & { key: string };

export interface ContinueWatchingCounts {
  all: number | null;
  updated: number | null;
  shelved: number | null;
}

function toItems(records: Record<string, PlayRecord>): ContinueWatchingItem[] {
  return Object.entries(records)
    .map(([key, record]) => ({ ...record, key }))
    .sort((left, right) => right.save_time - left.save_time);
}

function fetchFirstPage(filter: ContinueWatchingFilter) {
  return filter !== 'all'
    ? getPlayRecordPage(CONTINUE_WATCHING_PAGE_SIZE, null, {
        filter,
      })
    : getPlayRecordPage(CONTINUE_WATCHING_PAGE_SIZE);
}

export function useContinueWatchingItems({
  filter = 'all',
  initialSkeletonCount = 0,
  initialCounts,
}: {
  filter?: ContinueWatchingFilter;
  initialSkeletonCount?: number;
  initialCounts?: ContinueWatchingCounts;
} = {}) {
  const [items, setItems] = useState<ContinueWatchingItem[]>([]);
  const [itemsFilter, setItemsFilter] = useState<ContinueWatchingFilter | null>(
    null,
  );
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [counts, setCounts] = useState<ContinueWatchingCounts>(
    initialCounts ?? { all: null, updated: null, shelved: null },
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [skeletonCount, setSkeletonCount] = useState(
    Math.min(initialSkeletonCount, CONTINUE_WATCHING_PAGE_SIZE),
  );
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const failedMore = useRef(false);
  const morePending = useRef(false);
  const itemsRef = useRef(items);
  const generationRef = useRef(0);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const applyPage = useCallback(
    (page: PlayRecordPage, activeFilter: ContinueWatchingFilter) => {
      setItemsFilter(activeFilter);
      setItems(toItems(page.items));
      setNextCursor(page.nextCursor);
      setCounts((current) => ({ ...current, [activeFilter]: page.total }));
      setSkeletonCount(Math.min(page.total, CONTINUE_WATCHING_PAGE_SIZE));
      setHasLoaded(true);
      hasLoadedRef.current = true;
      setLoading(false);
      setRefreshing(false);
    },
    [],
  );

  useEffect(() => {
    const generation = ++generationRef.current;
    setError(null);
    setLoading(!hasLoadedRef.current);
    setLoadingMore(false);
    morePending.current = false;
    failedMore.current = false;
    if (hasLoadedRef.current) setRefreshing(true);

    const loadInitial = async () => {
      try {
        const page = await fetchFirstPage(filter);
        if (generation !== generationRef.current) return;
        applyPage(page, filter);
      } catch (error) {
        if (generation === generationRef.current && !isAbortError(error))
          setError(getErrorMessage(error, '加载失败'));
      } finally {
        if (generation === generationRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };

    void loadInitial();

    const unsubscribeStates = subscribeToDataUpdates(
      'playRecordStatesUpdated',
      (updates: Record<string, PlayRecord>) => {
        let updatedDelta = 0;
        let shelvedDelta = 0;
        const merged = itemsRef.current.map((item) => {
          const update = updates[item.key];
          if (!update) return item;
          updatedDelta +=
            Number(hasPlayRecordUpdate(update)) -
            Number(hasPlayRecordUpdate(item));
          shelvedDelta +=
            Number(isPlayRecordShelved(update)) -
            Number(isPlayRecordShelved(item));
          return { ...update, key: item.key };
        });
        const visible = merged.filter((item) =>
          filter === 'updated'
            ? hasPlayRecordUpdate(item)
            : filter !== 'shelved' || isPlayRecordShelved(item),
        );
        itemsRef.current = visible;
        setItems(visible);
        setCounts((current) => ({
          ...current,
          updated:
            current.updated === null
              ? null
              : Math.max(0, current.updated + updatedDelta),
          shelved:
            current.shelved === null
              ? null
              : Math.max(0, current.shelved + shelvedDelta),
        }));
      },
    );

    return () => {
      generationRef.current += 1;
      unsubscribeStates();
    };
  }, [filter, applyPage, retryCount]);

  // 计数 cookie 记的是全部记录的首屏条数，筛选结果不写入
  useEffect(() => {
    if (
      filter === 'all' &&
      itemsFilter === filter &&
      hasLoaded &&
      !loading &&
      !refreshing
    )
      writeContinueWatchingPageCount(
        Math.min(items.length, CONTINUE_WATCHING_PAGE_SIZE),
      );
  }, [filter, itemsFilter, hasLoaded, items.length, loading, refreshing]);

  const loadMore = useCallback(async () => {
    if (
      itemsFilter !== filter ||
      !nextCursor ||
      morePending.current ||
      refreshing
    )
      return;
    morePending.current = true;
    setError(null);

    const generation = generationRef.current;
    setLoadingMore(true);
    try {
      const page = await getPlayRecordPage(
        CONTINUE_WATCHING_PAGE_SIZE,
        nextCursor,
        filter !== 'all' ? { filter } : undefined,
      );
      if (generation !== generationRef.current) return;
      setItems((current) => {
        const merged = new Map(
          [...current, ...toItems(page.items)].map((item) => [item.key, item]),
        );
        return Array.from(merged.values()).sort(
          (left, right) => right.save_time - left.save_time,
        );
      });
      setNextCursor(page.nextCursor);
      setCounts((current) => ({ ...current, [filter]: page.total }));
    } catch (error) {
      if (generation === generationRef.current && !isAbortError(error)) {
        failedMore.current = true;
        setError(getErrorMessage(error, '加载失败'));
      }
    } finally {
      if (generation === generationRef.current) {
        morePending.current = false;
        setLoadingMore(false);
      }
    }
  }, [filter, itemsFilter, refreshing, nextCursor]);

  const forgetItems = useCallback((keys: Set<string>) => {
    const removed = itemsRef.current.filter((item) => keys.has(item.key));
    if (removed.length === 0) return;
    const removedUpdated = removed.filter(hasPlayRecordUpdate).length;
    const removedShelved = removed.filter((record) =>
      isPlayRecordShelved(record),
    ).length;
    setItems((current) => current.filter((item) => !keys.has(item.key)));
    setCounts((counts) => ({
      shelved:
        counts.shelved === null
          ? null
          : Math.max(0, counts.shelved - removedShelved),
      all:
        counts.all === null ? null : Math.max(0, counts.all - removed.length),
      updated:
        counts.updated === null
          ? null
          : Math.max(0, counts.updated - removedUpdated),
    }));
  }, []);

  // 全部记录都已加载且全选时一次清空，否则按 key 批量删除
  const removeItems = useCallback(
    async (keys: string[]) => {
      if (keys.length === 0) return;
      const clearsEverything =
        filter === 'all' &&
        itemsFilter === filter &&
        !refreshing &&
        !nextCursor &&
        keys.length === items.length &&
        keys.every((key) => itemsRef.current.some((item) => item.key === key));
      if (clearsEverything) {
        await clearAllPlayRecords();
        setItems([]);
        setNextCursor(null);
        setCounts({ all: 0, updated: 0, shelved: 0 });
        setSkeletonCount(0);
        return;
      }
      try {
        await deletePlayRecords(keys);
      } catch (error) {
        // 分批删除可能已落库，重新读取以移除成功批次，同时保留确认框的错误反馈。
        setRetryCount((count) => count + 1);
        throw error;
      }
      forgetItems(new Set(keys));
    },
    [filter, itemsFilter, refreshing, forgetItems, items.length, nextCursor],
  );

  // 卡片菜单已完成删除请求，这里只同步列表
  const removeItem = useCallback(
    (key: string) => forgetItems(new Set([key])),
    [forgetItems],
  );

  return {
    error,
    retry: () =>
      failedMore.current
        ? void loadMore()
        : setRetryCount((count) => count + 1),
    items,
    counts,
    loading,
    refreshing,
    loadingMore,
    skeletonCount,
    hasMore: itemsFilter === filter && !!nextCursor,
    loadMore,
    removeItems,
    removeItem,
  };
}
