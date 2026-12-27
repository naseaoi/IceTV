'use client';

import { Archive, Bell, BellOff, History } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import {
  LIBRARY_DANGER_BUTTON_CLASS,
  LIBRARY_PILL_BUTTON_CLASS,
  LIBRARY_TOOLBAR_BUTTON_CLASS,
  LibraryEmptyState,
} from '@/components/LibraryPage';
import { LibraryFilterChip } from '@/components/LibraryToolbar';
import { ListLoadingState } from '@/components/ListState';
import LoadErrorState from '@/components/LoadErrorState';
import ConfirmModal from '@/components/modals/ConfirmModal';
import {
  type ContinueWatchingCounts,
  useContinueWatchingItems,
} from '@/features/continue-watching/hooks/useContinueWatchingItems';
import { useTrackingGridEntries } from '@/features/continue-watching/hooks/useTrackingGridEntries';
import { useTrackingList } from '@/features/continue-watching/hooks/useTrackingList';
import {
  type ContinueWatchingFilter,
  CONTINUE_WATCHING_PAGE_SIZE,
  parseContinueWatchingFilter,
} from '@/features/continue-watching/lib/layout';
import type { TrackingListSeed } from '@/features/continue-watching/lib/tracking-calendar';
import { useInfiniteScroll } from '@/features/douban/hooks/useInfiniteScroll';
import { useCloseOnBack } from '@/hooks/useCloseOnBack';
import { useRetainedValue } from '@/hooks/useRetainedValue';
import { replaceSearchParamInUrl } from '@/lib/url-search-param';

import {
  ContinueWatchingGrid,
  toRecordGridEntries,
} from './ContinueWatchingGrid';
import {
  ContinueWatchingGridSkeleton,
  ContinueWatchingPageFrame,
  ContinueWatchingToolbarSkeleton,
} from './ContinueWatchingPageFrame';

export function ContinueWatchingPageClient({
  initialSkeletonCount = 0,
  initialCounts,
  initialTracking,
}: {
  initialSkeletonCount?: number;
  initialCounts?: ContinueWatchingCounts;
  initialTracking: TrackingListSeed;
}) {
  // 筛选以地址栏为准：前进后退恢复的是缓存的页面参数，组件内状态会与地址不一致
  const searchParams = useSearchParams();
  const filter = parseContinueWatchingFilter(searchParams?.get('filter'));
  const {
    items,
    placeholder,
    counts,
    loading,
    refreshing,
    loadingMore,
    error,
    retry,
    skeletonCount,
    hasMore,
    loadMore,
    removeItems,
    removeItem,
  } = useContinueWatchingItems({
    filter,
    initialSkeletonCount,
    initialCounts,
  });
  const tracking = useTrackingList(initialTracking);
  const trackingEntries = useTrackingGridEntries(tracking.items);
  const [editing, setEditing] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);

  // 更新计数与筛选同口径，消息已读和通知静音均保留尚未观看的更新。
  const updatedCount = counts.updated;
  const showUpdatedChip = filter === 'updated' || (updatedCount ?? 0) > 0;
  const shelvedCount = counts.shelved;
  const showShelvedChip = filter === 'shelved' || (shelvedCount ?? 0) > 0;
  const trackingCount = tracking.loaded ? tracking.items.length : null;
  const showTrackingChip = filter === 'tracking' || (trackingCount ?? 0) > 0;
  const trackingView = filter === 'tracking';
  // 从追更切到尚无快照的记录筛选时，播放记录分页给的是更早筛选的旧结果或尚无结果；
  // 期间继续展示追更（变淡），避免闪过无关列表或骨架，也让共有的卡片能滑到新位置
  const [showTracking, setShowTracking] = useState(trackingView);
  const recordsPending = !trackingView && (placeholder || loading);
  if (showTracking !== trackingView && !recordsPending) {
    setShowTracking(trackingView);
  }
  const busy = refreshing || (showTracking && recordsPending);
  const allSelected = items.length > 0 && selectedKeys.size === items.length;
  // 删除完成后选中会被清空，弹窗退场期间仍显示删除前的条数
  const confirmCount = useRetainedValue(
    confirmOpen && selectedKeys.size > 0 ? selectedKeys.size : null,
  );

  const sentinelRef = useInfiniteScroll<HTMLDivElement>({
    enabled: hasMore && !error && !loading && !refreshing && !loadingMore,
    onLoadMore: () => void loadMore(),
  });

  // 删除或筛选后已不在列表里的条目不再算作选中
  useEffect(() => {
    setSelectedKeys((current) => {
      const visible = new Set(items.map((item) => item.key));
      const next = new Set([...current].filter((key) => visible.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [items]);

  const exitEditing = () => {
    setEditing(false);
    setSelectedKeys(new Set());
  };
  useCloseOnBack(editing, exitEditing);

  const changeFilter = (next: ContinueWatchingFilter) => {
    if (next === filter) return;
    exitEditing();
    replaceSearchParamInUrl('filter', next === 'all' ? null : next);
  };

  const toggleSelected = (key: string) => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const deleteSelected = async () => {
    await removeItems(Array.from(selectedKeys));
    setConfirmOpen(false);
    exitEditing();
  };

  const toolbar = editing ? (
    <>
      <span className='text-sm text-gray-500 dark:text-gray-400'>
        已选{' '}
        <span className='font-medium tabular-nums text-gray-900 dark:text-gray-100'>
          {selectedKeys.size}
        </span>{' '}
        项
      </span>
      <div className='ml-auto flex items-center gap-1'>
        <button
          type='button'
          onClick={() =>
            setSelectedKeys(
              allSelected ? new Set() : new Set(items.map((item) => item.key)),
            )
          }
          className={LIBRARY_TOOLBAR_BUTTON_CLASS}
        >
          {allSelected ? '取消全选' : '全选'}
        </button>
        <button
          type='button'
          disabled={selectedKeys.size === 0}
          onClick={() => setConfirmOpen(true)}
          className={LIBRARY_DANGER_BUTTON_CLASS}
        >
          删除
        </button>
        <button
          type='button'
          onClick={exitEditing}
          className={LIBRARY_TOOLBAR_BUTTON_CLASS}
        >
          完成
        </button>
      </div>
    </>
  ) : !showTracking && loading && items.length === 0 ? (
    <ContinueWatchingToolbarSkeleton count={skeletonCount} />
  ) : (
    <>
      <div
        role='group'
        aria-label='筛选'
        className='flex min-w-0 gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
      >
        <LibraryFilterChip
          label='全部'
          count={counts.all ?? 0}
          loading={counts.all === null}
          active={filter === 'all'}
          onClick={() => changeFilter('all')}
        />
        {showUpdatedChip && (
          <LibraryFilterChip
            label='有更新'
            count={updatedCount ?? 0}
            loading={updatedCount === null}
            active={filter === 'updated'}
            onClick={() => changeFilter('updated')}
          />
        )}
        {showTrackingChip && (
          <LibraryFilterChip
            label='追更'
            count={trackingCount ?? 0}
            loading={trackingCount === null}
            active={trackingView}
            onClick={() => changeFilter('tracking')}
          />
        )}
        {showShelvedChip && (
          <LibraryFilterChip
            label='搁置中'
            count={shelvedCount ?? 0}
            loading={shelvedCount === null}
            active={filter === 'shelved'}
            onClick={() => changeFilter('shelved')}
          />
        )}
      </div>
      {!showTracking && items.length > 0 && (
        <button
          type='button'
          onClick={() => setEditing(true)}
          className={`ml-auto shrink-0 ${LIBRARY_TOOLBAR_BUTTON_CLASS}`}
        >
          编辑
        </button>
      )}
    </>
  );

  const entries = showTracking
    ? trackingEntries
    : toRecordGridEntries(items, {
        selecting: editing,
        selectedKeys,
        onToggleSelect: toggleSelected,
        onDelete: removeItem,
      });
  const activeTotal =
    (filter === 'tracking' ? null : counts[filter]) ?? items.length;

  let content: React.ReactNode;
  if (entries.length > 0) {
    // 各筛选共用同一个网格节点，切换时卡片按存储键滑到新位置
    content = (
      <>
        <ContinueWatchingGrid
          entries={entries}
          pendingCount={
            !showTracking && loadingMore
              ? Math.min(
                  Math.max(activeTotal - items.length, 1),
                  CONTINUE_WATCHING_PAGE_SIZE,
                )
              : 0
          }
        />
        {!showTracking && hasMore && !loadingMore && (
          <div ref={sentinelRef} className='mt-8 flex justify-center'>
            <button
              type='button'
              onClick={() => void loadMore()}
              className={LIBRARY_TOOLBAR_BUTTON_CLASS}
            >
              加载更多
            </button>
          </div>
        )}
      </>
    );
  } else if (showTracking) {
    content = tracking.error ? (
      <LoadErrorState message={tracking.error} onRetry={tracking.retry} />
    ) : !tracking.loaded ? (
      <ListLoadingState />
    ) : (
      <LibraryEmptyState
        icon={Bell}
        title='没有在追的作品'
        action={
          <button
            type='button'
            onClick={() => changeFilter('all')}
            className={LIBRARY_PILL_BUTTON_CLASS}
          >
            查看全部
          </button>
        }
      />
    );
  } else if (loading) {
    content = <ContinueWatchingGridSkeleton count={skeletonCount} />;
  } else if (error) {
    content = <LoadErrorState message={error} onRetry={retry} />;
  } else {
    content =
      filter === 'updated' ? (
        <LibraryEmptyState
          icon={BellOff}
          title='追更的剧集暂无更新'
          action={
            <button
              type='button'
              onClick={() => changeFilter('all')}
              className={LIBRARY_PILL_BUTTON_CLASS}
            >
              查看全部
            </button>
          }
        />
      ) : filter === 'shelved' ? (
        <LibraryEmptyState
          icon={Archive}
          title='没有搁置中的内容'
          action={
            <button
              type='button'
              onClick={() => changeFilter('all')}
              className={LIBRARY_PILL_BUTTON_CLASS}
            >
              查看全部
            </button>
          }
        />
      ) : (
        <LibraryEmptyState
          icon={History}
          title='还没有在看的内容'
          action={
            <Link href='/' className={LIBRARY_PILL_BUTTON_CLASS}>
              去首页逛逛
            </Link>
          }
        />
      );
  }

  return (
    <ContinueWatchingPageFrame toolbar={toolbar}>
      <div
        aria-busy={busy || undefined}
        inert={busy || undefined}
        className={`transition-opacity ${busy ? 'opacity-60' : ''}`}
      >
        {content}
      </div>

      {!showTracking && error && items.length > 0 && (
        <LoadErrorState message={error} onRetry={retry} />
      )}
      <ConfirmModal
        isOpen={confirmOpen}
        title={`删除 ${confirmCount ?? 0} 条播放记录？`}
        message='删除后无法从上次的进度继续播放。'
        danger
        cancelText='取消'
        confirmText='删除'
        onCancel={() => setConfirmOpen(false)}
        onConfirm={deleteSelected}
      />
    </ContinueWatchingPageFrame>
  );
}
