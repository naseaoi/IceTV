'use client';

import { useMemo, useSyncExternalStore } from 'react';

import type { ContinueGridEntry } from '@/features/continue-watching/components/ContinueWatchingGrid';
import {
  type TrackingCalendarItem,
  type Weekday,
  getTrackingStatus,
  toWeekday,
} from '@/features/continue-watching/lib/tracking-calendar';

// 跨过本地午夜或页面从后台恢复时重新取「今天」
function subscribeToday(onChange: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    timer = setTimeout(() => {
      onChange();
      schedule();
    }, midnight.getTime() - Date.now());
  };
  const handleVisibility = () => {
    if (document.visibilityState !== 'visible') return;
    onChange();
    schedule();
  };
  schedule();
  document.addEventListener('visibilitychange', handleVisibility);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', handleVisibility);
  };
}
const getClientToday = () => toWeekday(new Date());
const getServerToday = () => null;

function toTrackingGridEntry(
  item: TrackingCalendarItem,
  today: Weekday | null,
): ContinueGridEntry {
  const status = getTrackingStatus(item, today);
  const total = item.totalEpisodes ?? 1;
  const resume = item.resume;
  return {
    key: item.key,
    card: {
      kind: resume ? 'record' : 'favorite',
      schedule:
        status && status.tone !== 'update'
          ? { tone: status.tone, label: status.label }
          : null,
      source: item.source,
      id: item.id,
      title: item.title,
      poster: item.cover,
      year: item.year,
      sourceName: item.sourceName,
      currentEpisode: item.episodeIndex ?? 0,
      totalEpisodes: total,
      availableEpisodes: total,
      resumeEpisodeIndex: resume?.episodeIndex,
      resumeGroup: resume?.group,
      progress:
        resume && resume.totalTime > 0
          ? (resume.playTime / resume.totalTime) * 100
          : 0,
      resumeTime: resume?.playTime ?? 0,
      recordDuration: resume?.totalTime,
      hasUpdate: item.hasUpdate,
      trackingEnabled: true,
      query: item.searchTitle,
    },
  };
}

// 「今天 / 明天」取浏览器本地时区，服务端与水合期间只显示星期。
// 删除记录、取消追更等写入完成后由 useTrackingList 回源刷新
export function useTrackingGridEntries(
  items: TrackingCalendarItem[],
): ContinueGridEntry[] {
  const today = useSyncExternalStore(
    subscribeToday,
    getClientToday,
    getServerToday,
  );
  return useMemo(
    () => items.map((item) => toTrackingGridEntry(item, today)),
    [items, today],
  );
}
