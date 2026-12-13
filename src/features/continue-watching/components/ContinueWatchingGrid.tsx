'use client';

import type { ComponentProps } from 'react';

import ContinueCard from '@/components/ContinueCard';
import ContinueWatchingCardSkeleton from '@/components/ContinueWatchingCardSkeleton';
import type { ContinueWatchingItem } from '@/features/continue-watching/hooks/useContinueWatchingItems';
import { CONTINUE_WATCHING_GRID_CLASS } from '@/features/continue-watching/lib/layout';
import { useListLayoutMotion } from '@/hooks/useListLayoutMotion';
import {
  getPlayRecordEpisodeDisplay,
  getPlayRecordResumeGroup,
  hasPlayRecordUpdate,
  isTrackingEnabled,
} from '@/lib/play-records';
import { parseStorageKey } from '@/lib/utils';

export interface ContinueGridEntry {
  // 播放记录与追更条目共用存储键，切换筛选时同一作品据此对应
  key: string;
  card: Omit<ComponentProps<typeof ContinueCard>, 'fluid'>;
}

function getProgress(record: ContinueWatchingItem) {
  if (record.total_time <= 0) return 0;
  return (record.play_time / record.total_time) * 100;
}

export function toRecordGridEntries(
  items: ContinueWatchingItem[],
  {
    selecting,
    selectedKeys,
    onToggleSelect,
    onDelete,
  }: {
    selecting: boolean;
    selectedKeys: Set<string>;
    onToggleSelect: (key: string) => void;
    onDelete: (key: string) => void;
  },
): ContinueGridEntry[] {
  return items.flatMap((record) => {
    const parsedKey = parseStorageKey(record.key);
    if (!parsedKey) return [];
    const episodeDisplay = getPlayRecordEpisodeDisplay(record);
    return [
      {
        key: record.key,
        card: {
          source: parsedKey.source,
          id: parsedKey.id,
          title: record.title,
          poster: record.cover,
          year: record.year,
          sourceName: record.source_name,
          currentEpisode: episodeDisplay.currentEpisode,
          totalEpisodes: episodeDisplay.totalEpisodes,
          resumeEpisodeIndex: Math.max(0, record.index - 1),
          resumeGroup: getPlayRecordResumeGroup(record),
          progress: getProgress(record),
          hasUpdate: hasPlayRecordUpdate(record),
          trackingEnabled: isTrackingEnabled(record),
          availableEpisodes: episodeDisplay.totalEpisodes,
          recordDuration: record.total_time,
          resumeTime: Math.max(0, Math.floor(record.play_time || 0)),
          query: record.search_title,
          onDelete: () => onDelete(record.key),
          selectable: selecting,
          selected: selectedKeys.has(record.key),
          onSelect: () => onToggleSelect(record.key),
        },
      },
    ];
  });
}

// 各筛选（含追更）共用这一个网格：调用方须让它在筛选切换时保持挂载，两边都有的作品才会滑到新位置
export function ContinueWatchingGrid({
  entries,
  pendingCount = 0,
}: {
  entries: ContinueGridEntry[];
  // 加载更多时追加在末尾的骨架数
  pendingCount?: number;
}) {
  const containerRef = useListLayoutMotion<HTMLDivElement>(
    entries.map((entry) => entry.key),
  );

  return (
    <div
      ref={containerRef}
      className={`relative ${CONTINUE_WATCHING_GRID_CLASS}`}
    >
      {entries.map(({ key, card }) => (
        <div key={key} data-list-motion-key={key} className='min-w-0'>
          <ContinueCard {...card} fluid />
        </div>
      ))}
      {Array.from({ length: pendingCount }, (_, index) => (
        <ContinueWatchingCardSkeleton key={`pending-${index}`} fluid />
      ))}
    </div>
  );
}
