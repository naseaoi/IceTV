'use client';

import { History, SearchX } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import HomePosterCardSkeleton from '@/components/HomePosterCardSkeleton';
import {
  LIBRARY_DANGER_BUTTON_CLASS,
  LIBRARY_PILL_BUTTON_CLASS,
  LIBRARY_STICKY_TOOLBAR_CLASS,
  LIBRARY_TOOLBAR_BUTTON_CLASS as TOOLBAR_BUTTON_CLASS,
  LibraryEmptySkeleton,
  LibraryEmptyState,
} from '@/components/LibraryPage';
import { LibrarySearchField } from '@/components/LibraryToolbar';
import LoadErrorState from '@/components/LoadErrorState';
import ConfirmModal from '@/components/modals/ConfirmModal';
import { POSTER_GRID_CLASS } from '@/components/poster-grid-layout';
import SkeletonText from '@/components/SkeletonText';
import { HistoryPosterCard } from '@/features/playback-stats/components/HistoryPosterCard';
import {
  usePlaybackHistory,
  usePlaybackHistoryPlaceholder,
  usePlayHistorySession,
} from '@/features/playback-stats/hooks/usePlaybackHistory';
import { groupWatchHistoryByDay } from '@/features/playback-stats/lib/history';
import { useCloseOnBack } from '@/hooks/useCloseOnBack';
import { useListLayoutMotion } from '@/hooks/useListLayoutMotion';
import type { WatchHistoryEntry } from '@/lib/types';

const GROUP_TITLE_TEXT_CLASS = 'mb-3 text-sm font-medium';
const TOOLBAR_CLASS = `${LIBRARY_STICKY_TOOLBAR_CLASS} min-h-16`;

export function PlaybackHistoryGridSkeleton({
  initialCount,
}: {
  initialCount?: number;
}) {
  const placeholder = usePlaybackHistoryPlaceholder(initialCount);
  const groups = placeholder.snapshot
    ? groupWatchHistoryByDay(placeholder.snapshot.items).map(
        (group) => group.entries.length,
      )
    : [placeholder.count];
  if (groups.length === 0 || groups.every((size) => size === 0))
    return <LibraryEmptySkeleton />;
  return (
    <div aria-hidden='true' className='space-y-8'>
      {groups.map((size, groupIndex) => (
        <div key={groupIndex}>
          <SkeletonText
            className={GROUP_TITLE_TEXT_CLASS}
            barClassName='h-3.5 w-16 rounded'
          />
          <div className={POSTER_GRID_CLASS}>
            {Array.from({ length: size }, (_, index) => (
              <HomePosterCardSkeleton key={index} className='w-full' subtitle />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function PlaybackHistoryPageSkeleton({
  initialCount,
}: {
  initialCount?: number;
}) {
  const { count } = usePlaybackHistoryPlaceholder(initialCount);
  return (
    <>
      <div className={TOOLBAR_CLASS}>
        <div className='skeleton h-10 w-full rounded-xl sm:w-80' />
        {count > 0 && (
          <div className='skeleton ml-auto h-9 w-[60px] shrink-0 rounded-full' />
        )}
      </div>
      <PlaybackHistoryGridSkeleton initialCount={initialCount} />
    </>
  );
}

function PlaybackHistoryGroupGrid({
  entries,
  selectedIds,
  ...cardProps
}: {
  entries: WatchHistoryEntry[];
  selectedIds: Set<string>;
} & Omit<
  React.ComponentProps<typeof HistoryPosterCard>,
  'entry' | 'selected'
>) {
  const containerRef = useListLayoutMotion<HTMLDivElement>(
    entries.map((entry) => entry.id),
  );
  return (
    <div ref={containerRef} className={`relative ${POSTER_GRID_CLASS}`}>
      {entries.map((entry) => (
        <div key={entry.id} data-list-motion-key={entry.id} className='w-full'>
          <HistoryPosterCard
            {...cardProps}
            entry={entry}
            selected={selectedIds.has(entry.id)}
          />
        </div>
      ))}
    </div>
  );
}

export function PlaybackHistoryLibrary({
  initialSkeletonCount,
}: {
  initialSkeletonCount?: number;
}) {
  const {
    items,
    loading,
    loadingMore,
    error,
    retry,
    refreshing,
    searchText,
    setSearchText,
    searchKeyword,
    hasMore,
    loadMore,
    removeEntries,
  } = usePlaybackHistory();
  const placeholder = usePlaybackHistoryPlaceholder(initialSkeletonCount);
  const { playHistoryItem, prefetchPlayPage, pendingEntryId } =
    usePlayHistorySession();
  const [editing, setEditing] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);

  const groups = useMemo(() => groupWatchHistoryByDay(items), [items]);
  const allSelected = items.length > 0 && selectedIds.size === items.length;

  const exitEditing = () => {
    setEditing(false);
    setSelectedIds(new Set());
  };
  useCloseOnBack(editing, exitEditing);

  const toggleSelected = (entry: WatchHistoryEntry) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(entry.id)) next.delete(entry.id);
      else next.add(entry.id);
      return next;
    });
  };

  const toggleAll = () => {
    setSelectedIds(
      allSelected ? new Set() : new Set(items.map((item) => item.id)),
    );
  };

  const deleteSelected = async () => {
    const removed = await removeEntries(Array.from(selectedIds));
    if (removed < selectedIds.size) throw new Error('删除未完成');
    setConfirmOpen(false);
    exitEditing();
  };

  let content: React.ReactNode;
  if (loading) {
    content = (
      <PlaybackHistoryGridSkeleton initialCount={initialSkeletonCount} />
    );
  } else if (error && items.length === 0) {
    content = <LoadErrorState message={error} onRetry={retry} />;
  } else if (items.length === 0) {
    content = searchKeyword ? (
      <LibraryEmptyState
        icon={SearchX}
        title='没有匹配的记录'
        action={
          <button
            type='button'
            onClick={() => setSearchText('')}
            className={LIBRARY_PILL_BUTTON_CLASS}
          >
            清除搜索
          </button>
        }
      />
    ) : (
      <LibraryEmptyState
        icon={History}
        title='还没有观看记录'
        action={
          <Link href='/' className={LIBRARY_PILL_BUTTON_CLASS}>
            去首页逛逛
          </Link>
        }
      />
    );
  } else {
    content = (
      <div
        className={`space-y-8 transition-opacity ${
          refreshing ? 'opacity-70' : 'opacity-100'
        }`}
      >
        {groups.map((group) => (
          <section key={group.key} aria-label={group.label}>
            <h3
              className={`${GROUP_TITLE_TEXT_CLASS} text-gray-500 dark:text-gray-400`}
            >
              {group.label}
            </h3>
            <PlaybackHistoryGroupGrid
              entries={group.entries}
              selectable={editing}
              selectedIds={selectedIds}
              onActivate={editing ? toggleSelected : playHistoryItem}
              onPrefetch={prefetchPlayPage}
              pendingEntryId={pendingEntryId}
              onDelete={async (item) => {
                if ((await removeEntries([item.id])) === 0)
                  throw new Error('删除未完成');
              }}
            />
          </section>
        ))}

        {hasMore && (
          <div className='flex justify-center'>
            <button
              type='button'
              disabled={loadingMore}
              onClick={() => void loadMore()}
              className={TOOLBAR_BUTTON_CLASS}
            >
              {loadingMore ? '加载中…' : '加载更多'}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className={TOOLBAR_CLASS}>
        {editing ? (
          <>
            <span className='text-sm text-gray-500 dark:text-gray-400'>
              已选{' '}
              <span className='font-medium tabular-nums text-gray-900 dark:text-gray-100'>
                {selectedIds.size}
              </span>{' '}
              项
            </span>
            <div className='ml-auto flex items-center gap-1'>
              <button
                type='button'
                onClick={toggleAll}
                className={TOOLBAR_BUTTON_CLASS}
              >
                {allSelected ? '取消全选' : '全选'}
              </button>
              <button
                type='button'
                disabled={selectedIds.size === 0}
                onClick={() => setConfirmOpen(true)}
                className={LIBRARY_DANGER_BUTTON_CLASS}
              >
                删除
              </button>
              <button
                type='button'
                onClick={exitEditing}
                className={TOOLBAR_BUTTON_CLASS}
              >
                完成
              </button>
            </div>
          </>
        ) : (
          <>
            <LibrarySearchField
              label='搜索观看记录'
              query={searchText}
              onQueryChange={setSearchText}
              className='w-full sm:w-80'
            />
            {loading
              ? placeholder.count > 0 && (
                  <div
                    aria-hidden='true'
                    className='skeleton ml-auto h-9 w-[60px] shrink-0 rounded-full'
                  />
                )
              : items.length > 0 && (
                  <button
                    type='button'
                    onClick={() => setEditing(true)}
                    className={`${TOOLBAR_BUTTON_CLASS} ml-auto`}
                  >
                    编辑
                  </button>
                )}
          </>
        )}
      </div>

      {content}

      {error && items.length > 0 && (
        <LoadErrorState message={error} onRetry={retry} />
      )}
      <ConfirmModal
        isOpen={confirmOpen}
        title={`删除 ${selectedIds.size} 条观看记录？`}
        danger
        cancelText='取消'
        confirmText='删除'
        onCancel={() => setConfirmOpen(false)}
        onConfirm={deleteSelected}
      />
    </>
  );
}
