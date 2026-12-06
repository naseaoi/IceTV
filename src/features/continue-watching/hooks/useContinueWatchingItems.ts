'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { useAuthSession } from '@/components/AuthProvider';
import {
  type ContinueWatchingFilter,
  type PlayRecordFilter,
  CONTINUE_WATCHING_PAGE_SIZE,
} from '@/features/continue-watching/lib/layout';
import { usePagedQuery } from '@/hooks/usePagedQuery';
import {
  clearAllPlayRecords,
  deletePlayRecords,
  getPlayRecordPage,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { writeContinueWatchingPageCount } from '@/lib/local-preferences';
import { hasPlayRecordUpdate, isPlayRecordShelved } from '@/lib/play-records';
import type { PlayRecord } from '@/lib/types';
import { getErrorMessage } from '@/lib/user-facing-error';

export type ContinueWatchingItem = PlayRecord & { key: string };

export interface ContinueWatchingCounts {
  all: number | null;
  updated: number | null;
  shelved: number | null;
}

const UNKNOWN_COUNTS: ContinueWatchingCounts = {
  all: null,
  updated: null,
  shelved: null,
};
const EMPTY_ITEMS: ContinueWatchingItem[] = [];

function toItems(records: Record<string, PlayRecord>): ContinueWatchingItem[] {
  return Object.entries(records)
    .map(([key, record]) => ({ ...record, key }))
    .sort((left, right) => right.save_time - left.save_time);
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
  const { session } = useAuthSession();
  const profileId =
    session.status === 'authenticated' ? session.profileId : null;
  const [counts, setCounts] = useState(initialCounts ?? UNKNOWN_COUNTS);
  const [skeletonCount, setSkeletonCount] = useState(
    Math.min(initialSkeletonCount, CONTINUE_WATCHING_PAGE_SIZE),
  );
  const [countsScope, setCountsScope] = useState(profileId);
  const activeScope = useRef(profileId);
  useEffect(() => {
    activeScope.current = profileId;
  }, [profileId]);
  if (countsScope !== profileId) {
    setCountsScope(profileId);
    setCounts(UNKNOWN_COUNTS);
    setSkeletonCount(0);
  }

  // 追更筛选另有数据源，播放记录分页停用并保留上一筛选的结果
  const recordFilter: PlayRecordFilter | null =
    filter === 'tracking' ? null : filter;
  const fetchPage = useCallback(
    async (cursor: string | undefined, signal: AbortSignal) => {
      const pageFilter = recordFilter ?? 'all';
      const page = await getPlayRecordPage(
        CONTINUE_WATCHING_PAGE_SIZE,
        cursor ?? null,
        { filter: pageFilter === 'all' ? undefined : pageFilter, signal },
      );
      return { ...page, items: toItems(page.items), filter: pageFilter };
    },
    [recordFilter],
  );
  const {
    data,
    currentData,
    isPlaceholderData,
    initialLoading: loading,
    refreshing,
    loadingMore,
    error,
    errorPhase,
    retry,
    refresh,
    loadMore,
    updateData,
  } = usePagedQuery({
    scopeKey: profileId,
    queryKey: recordFilter ?? 'all',
    enabled: recordFilter !== null,
    fetchPage,
    getItemKey: (item) => item.key,
  });

  useEffect(() => {
    if (!currentData || !recordFilter) return;
    setCounts((current) => ({ ...current, [recordFilter]: currentData.total }));
    setSkeletonCount(Math.min(currentData.total, CONTINUE_WATCHING_PAGE_SIZE));
  }, [currentData, recordFilter]);

  useEffect(
    () =>
      subscribeToDataUpdates(
        'playRecordStatesUpdated',
        (updates: Record<string, PlayRecord>) => {
          updateData((page) => {
            if (!page) return page;
            let updatedDelta = 0;
            let shelvedDelta = 0;
            const merged = page.items.map((item) => {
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
            const items = merged.filter((item) =>
              page.filter === 'updated'
                ? hasPlayRecordUpdate(item)
                : page.filter !== 'shelved' || isPlayRecordShelved(item),
            );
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
            const delta =
              page.filter === 'updated'
                ? updatedDelta
                : page.filter === 'shelved'
                  ? shelvedDelta
                  : 0;
            return { ...page, items, total: Math.max(0, page.total + delta) };
          });
        },
      ),
    [updateData],
  );

  // 计数 cookie 只记录已完成加载的全部记录，快照后台刷新期间保持原值。
  useEffect(() => {
    if (filter === 'all' && currentData && !loading && !refreshing && !error)
      writeContinueWatchingPageCount(
        Math.min(currentData.items.length, CONTINUE_WATCHING_PAGE_SIZE),
      );
  }, [filter, currentData, loading, refreshing, error]);

  const forgetItems = useCallback(
    (keys: Set<string>) => {
      updateData((page) => {
        if (!page) return page;
        const removed = page.items.filter((item) => keys.has(item.key));
        const removedUpdated = removed.filter(hasPlayRecordUpdate).length;
        const removedShelved = removed.filter((item) =>
          isPlayRecordShelved(item),
        ).length;
        setCounts((counts) => ({
          all:
            counts.all === null
              ? null
              : Math.max(0, counts.all - removed.length),
          updated:
            counts.updated === null
              ? null
              : Math.max(0, counts.updated - removedUpdated),
          shelved:
            counts.shelved === null
              ? null
              : Math.max(0, counts.shelved - removedShelved),
        }));
        return {
          ...page,
          items: page.items.filter((item) => !keys.has(item.key)),
          total: Math.max(0, page.total - removed.length),
        };
      });
    },
    [updateData],
  );

  const removeItems = useCallback(
    async (keys: string[]) => {
      if (keys.length === 0) return;
      const selected = new Set(keys);
      // currentData 排除其他筛选的占位；refreshing 排除切回时的旧快照。
      const clearsEverything =
        filter === 'all' &&
        currentData !== null &&
        !loading &&
        !refreshing &&
        !error &&
        !currentData.nextCursor &&
        keys.length === selected.size &&
        selected.size === currentData.items.length &&
        currentData.items.every((item) => selected.has(item.key));
      if (clearsEverything) {
        await clearAllPlayRecords();
        if (activeScope.current !== profileId) return;
        updateData((page) =>
          page ? { ...page, items: [], nextCursor: null, total: 0 } : page,
        );
        setCounts({ all: 0, updated: 0, shelved: 0 });
        setSkeletonCount(0);
        return;
      }
      try {
        await deletePlayRecords(keys);
      } catch (error) {
        // 分批删除可能已落库，重新读取成功批次，同时保留确认框的错误反馈。
        if (activeScope.current === profileId) refresh();
        throw error;
      }
      if (activeScope.current === profileId) forgetItems(selected);
    },
    [
      filter,
      currentData,
      loading,
      refreshing,
      error,
      profileId,
      updateData,
      refresh,
      forgetItems,
    ],
  );

  // 卡片菜单已完成删除请求，这里只同步列表。
  const removeItem = useCallback(
    (key: string) => forgetItems(new Set([key])),
    [forgetItems],
  );

  return {
    error: error ? getErrorMessage(error, '加载失败') : null,
    retry: errorPhase === 'more' ? retry : refresh,
    items: data?.items ?? EMPTY_ITEMS,
    // items 暂为上一筛选的结果，当前筛选的首页仍在加载
    placeholder: isPlaceholderData,
    counts,
    loading,
    refreshing,
    loadingMore,
    skeletonCount,
    hasMore: Boolean(currentData?.nextCursor),
    loadMore,
    removeItems,
    removeItem,
  };
}
