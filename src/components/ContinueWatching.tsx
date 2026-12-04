'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';

import ContinueCard from '@/components/ContinueCard';
import ContinueWatchingCardSkeleton from '@/components/ContinueWatchingCardSkeleton';
import ScrollableRow from '@/components/ScrollableRow';
import {
  SECTION_HEADER_CLASS,
  SECTION_LINK_TEXT_CLASS,
  SECTION_TITLE_TEXT_CLASS,
} from '@/components/section-header';
import { CONTINUE_WATCHING_LIMIT } from '@/features/continue-watching/lib/layout';
import { getAuthInfoFromBrowserCookie } from '@/lib/auth.client';
import type { PlayRecord } from '@/lib/db.client';
import {
  getCachedPlayRecordsSnapshot,
  getPlayRecordPage,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  readContinueWatchingCount,
  writeContinueWatchingCount,
} from '@/lib/local-preferences';
import {
  getPlayRecordEpisodeDisplay,
  getPlayRecordResumeGroup,
  hasPlayRecordUpdate,
  isTrackingEnabled,
} from '@/lib/play-records';
import { parseStorageKey } from '@/lib/utils';

interface ContinueWatchingProps {
  className?: string;
  initialSkeletonCount?: number;
  initialRecords?: Record<string, PlayRecord> | null;
  initialUpdateCount?: number;
  refreshOnMount?: boolean;
  initialFetchedAt?: number;
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

type PlayRecordWithKey = PlayRecord & { key: string };

function sortPlayRecords(
  allRecords: Record<string, PlayRecord>,
): PlayRecordWithKey[] {
  return Object.entries(allRecords)
    .map(([key, record]) => ({
      ...record,
      key,
    }))
    .sort((a, b) => b.save_time - a.save_time);
}

const PLAY_RECORD_EVENTS = [
  'playRecordsUpdated',
  'recentPlayRecordsUpdated',
  'playRecordStatesUpdated',
] as const;
const LIBRARY_WRITTEN_EVENT = 'userLibraryUpdated';

// 本标签页最近一次展示的记录与更新数：首页路由回退（loading.tsx）没有服务端种子，靠它直接渲染卡片，
// 否则回首页时先闪一遍骨架再换成同样的卡片。播放记录一有写入即作废，回退改用骨架
interface ShownContinueWatching {
  records: PlayRecordWithKey[];
  updateCount: number;
}

let shownMemory: (ShownContinueWatching & { username: string }) | null = null;
let releaseShownMemory: (() => void) | null = null;

function forgetShown() {
  releaseShownMemory?.();
  releaseShownMemory = null;
  shownMemory = null;
}

function readShown(): ShownContinueWatching | null {
  if (!shownMemory) return null;
  return getAuthInfoFromBrowserCookie()?.username === shownMemory.username
    ? shownMemory
    : null;
}

function rememberShown(shown: ShownContinueWatching) {
  const username = getAuthInfoFromBrowserCookie()?.username;
  if (!username || shown.records.length === 0) {
    forgetShown();
    return;
  }
  shownMemory = { username, ...shown };
  if (releaseShownMemory) return;
  const unsubscribers = PLAY_RECORD_EVENTS.map((event) =>
    subscribeToDataUpdates(event, forgetShown),
  );
  // 无本地缓存时播放保存不派发乐观事件，只在写入完成后派发此事件
  window.addEventListener(LIBRARY_WRITTEN_EVENT, forgetShown);
  releaseShownMemory = () => {
    unsubscribers.forEach((unsubscribe) => unsubscribe());
    window.removeEventListener(LIBRARY_WRITTEN_EVENT, forgetShown);
  };
}

function readInitialState(limit: number, fallbackSkeletonCount = 0) {
  if (typeof window === 'undefined') {
    return {
      playRecords: [] as PlayRecordWithKey[],
      loading: false,
      skeletonCount: 0,
    };
  }

  const isAuthenticated = !!getAuthInfoFromBrowserCookie()?.username;
  if (!isAuthenticated) {
    return {
      playRecords: [] as PlayRecordWithKey[],
      loading: false,
      skeletonCount: 0,
    };
  }

  const cachedRecords = getCachedPlayRecordsSnapshot();
  if (cachedRecords) {
    return {
      playRecords: sortPlayRecords(cachedRecords).slice(0, limit),
      loading: false,
      skeletonCount: 0,
    };
  }

  const shown = readShown();
  if (shown) {
    return { playRecords: shown.records, loading: false, skeletonCount: 0 };
  }

  const cachedCount = Math.max(
    fallbackSkeletonCount,
    readContinueWatchingCount(),
  );
  return {
    playRecords: [] as PlayRecordWithKey[],
    loading: cachedCount > 0,
    skeletonCount: cachedCount > 0 ? Math.min(cachedCount, limit) : 0,
  };
}

// 刚完成服务端查询时复用同次渲染的数据；预取、后退恢复的旧种子仍重新验证。
function isFreshInitialData(fetchedAt: number): boolean {
  const age = Date.now() - fetchedAt;
  return fetchedAt > 0 && age >= 0 && age < 5_000;
}

export default function ContinueWatching({
  className,
  initialSkeletonCount = 0,
  initialRecords = null,
  initialUpdateCount,
  initialFetchedAt = 0,
  refreshOnMount = true,
}: ContinueWatchingProps) {
  const continueWatchingLimit = CONTINUE_WATCHING_LIMIT;
  const normalizedInitialSkeletonCount = Math.min(
    initialSkeletonCount,
    continueWatchingLimit,
  );
  const seededRecords = useMemo(
    () =>
      initialRecords
        ? sortPlayRecords(initialRecords).slice(0, continueWatchingLimit)
        : null,
    [initialRecords, continueWatchingLimit],
  );
  // 记忆只在客户端写入，水合时总为空，不会与服务端输出不一致
  const [shown] = useState(() => (seededRecords ? null : readShown()));
  const startRecords = seededRecords ?? shown?.records ?? null;
  const [playRecords, setPlayRecords] = useState<PlayRecordWithKey[]>(
    startRecords ?? [],
  );
  const [loading, setLoading] = useState(
    !startRecords && normalizedInitialSkeletonCount > 0,
  );
  const [skeletonCount, setSkeletonCount] = useState(
    startRecords ? 0 : normalizedInitialSkeletonCount,
  );
  const seededUpdateCount =
    initialUpdateCount === undefined
      ? (shown?.updateCount ?? 0)
      : Math.max(0, Math.floor(initialUpdateCount));
  const [updateCount, setUpdateCount] = useState(seededUpdateCount);

  useEffect(() => {
    setUpdateCount(seededUpdateCount);
    if (!refreshOnMount || !getAuthInfoFromBrowserCookie()?.username) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;

    const refreshCount = () => {
      clearTimeout(timer);
      controller?.abort();
      // 首页种子与 recent 事件只有最近几条，计数只接受完整缓存快照。
      const snapshot = getCachedPlayRecordsSnapshot();
      if (snapshot) {
        setUpdateCount(
          Object.values(snapshot).filter(hasPlayRecordUpdate).length,
        );
        return;
      }

      timer = setTimeout(async () => {
        const request = new AbortController();
        controller = request;
        try {
          const page = await getPlayRecordPage(1, null, {
            filter: 'updated',
            signal: request.signal,
          });
          if (!request.signal.aborted) setUpdateCount(page.total);
        } catch (error) {
          if (!request.signal.aborted) {
            console.error('获取继续观看更新计数失败:', error);
          }
        }
      }, 100);
    };

    if (
      !isFreshInitialData(initialFetchedAt) ||
      initialUpdateCount === undefined ||
      getCachedPlayRecordsSnapshot()
    )
      refreshCount();
    const unsubscribers = PLAY_RECORD_EVENTS.map((event) =>
      subscribeToDataUpdates(event, refreshCount),
    );

    return () => {
      clearTimeout(timer);
      controller?.abort();
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
  }, [refreshOnMount, seededUpdateCount, initialFetchedAt, initialUpdateCount]);

  const updatePlayRecords = useCallback(
    (allRecords: Record<string, PlayRecord>) => {
      const sortedRecords = sortPlayRecords(allRecords).slice(
        0,
        continueWatchingLimit,
      );

      setPlayRecords(sortedRecords);
    },
    [continueWatchingLimit],
  );

  useEffect(() => {
    if (loading) return;

    writeContinueWatchingCount(playRecords.length);
    rememberShown({ records: playRecords, updateCount });
  }, [loading, playRecords, updateCount]);

  useIsomorphicLayoutEffect(() => {
    if (seededRecords) {
      setPlayRecords(seededRecords);
      setLoading(false);
      setSkeletonCount(0);
      return;
    }

    const nextState = readInitialState(
      continueWatchingLimit,
      normalizedInitialSkeletonCount,
    );
    setPlayRecords(nextState.playRecords);
    setLoading(nextState.loading);
    setSkeletonCount(nextState.skeletonCount);
  }, [continueWatchingLimit, normalizedInitialSkeletonCount, seededRecords]);

  useEffect(() => {
    if (!refreshOnMount) return;

    const isAuthenticated = !!getAuthInfoFromBrowserCookie()?.username;
    if (!isAuthenticated) return;

    const fetchPlayRecords = async () => {
      try {
        const page = await getPlayRecordPage(continueWatchingLimit);
        updatePlayRecords(page.items);
      } catch (error) {
        console.error('获取播放记录失败:', error);
        if (!seededRecords) {
          setPlayRecords([]);
        }
      } finally {
        setLoading(false);
      }
    };

    if (!seededRecords || !isFreshInitialData(initialFetchedAt))
      void fetchPlayRecords();

    const unsubscribe = subscribeToDataUpdates(
      'playRecordsUpdated',
      (newRecords: Record<string, PlayRecord>) => {
        updatePlayRecords(newRecords);
      },
    );
    const unsubscribeRecent = subscribeToDataUpdates(
      'recentPlayRecordsUpdated',
      (newRecords: Record<string, PlayRecord>) => {
        updatePlayRecords(newRecords);
      },
    );
    const unsubscribeStates = subscribeToDataUpdates(
      'playRecordStatesUpdated',
      (updates: Record<string, PlayRecord>) => {
        setPlayRecords((current) =>
          current.map((record) =>
            updates[record.key]
              ? { ...updates[record.key], key: record.key }
              : record,
          ),
        );
      },
    );

    return () => {
      unsubscribe();
      unsubscribeRecent();
      unsubscribeStates();
    };
  }, [
    continueWatchingLimit,
    refreshOnMount,
    seededRecords,
    updatePlayRecords,
    initialFetchedAt,
  ]);

  if (!loading && playRecords.length === 0) {
    return null;
  }

  const getProgress = (record: PlayRecord) => {
    if (record.total_time === 0) return 0;
    return (record.play_time / record.total_time) * 100;
  };

  return (
    <section className={`mb-2 ${className || ''}`}>
      <div className={SECTION_HEADER_CLASS}>
        <h2
          className={`${SECTION_TITLE_TEXT_CLASS} font-semibold tracking-tight text-gray-900 dark:text-gray-100`}
        >
          继续观看
        </h2>
        {(loading || playRecords.length > 0) && (
          <Link
            href={
              updateCount > 0
                ? '/continue-watching?filter=updated'
                : '/continue-watching'
            }
            className={`${SECTION_LINK_TEXT_CLASS} flex items-center ${
              updateCount > 0
                ? 'font-semibold text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300'
                : 'text-gray-500 transition-colors hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
            }`}
          >
            {updateCount > 0 ? `${updateCount} 部有更新` : '更多'}
            <ChevronRight className='h-4 w-4' />
          </Link>
        )}
      </div>
      <ScrollableRow>
        {loading
          ? Array.from({ length: skeletonCount }).map((_, index) => (
              <ContinueWatchingCardSkeleton key={index} />
            ))
          : playRecords.map((record) => {
              const parsedKey = parseStorageKey(record.key);
              if (!parsedKey) {
                return null;
              }

              const { source, id } = parsedKey;
              const episodeDisplay = getPlayRecordEpisodeDisplay(record);
              return (
                <ContinueCard
                  key={record.key}
                  source={source}
                  id={id}
                  title={record.title}
                  poster={record.cover}
                  year={record.year}
                  sourceName={record.source_name}
                  currentEpisode={episodeDisplay.currentEpisode}
                  totalEpisodes={episodeDisplay.totalEpisodes}
                  resumeEpisodeIndex={Math.max(0, record.index - 1)}
                  resumeGroup={getPlayRecordResumeGroup(record)}
                  progress={getProgress(record)}
                  hasUpdate={hasPlayRecordUpdate(record)}
                  trackingEnabled={isTrackingEnabled(record)}
                  availableEpisodes={episodeDisplay.totalEpisodes}
                  recordDuration={record.total_time}
                  resumeTime={Math.max(0, Math.floor(record.play_time || 0))}
                  query={record.search_title}
                  onDelete={() =>
                    setPlayRecords((prev) =>
                      prev.filter((r) => r.key !== record.key),
                    )
                  }
                />
              );
            })}
      </ScrollableRow>
    </section>
  );
}
