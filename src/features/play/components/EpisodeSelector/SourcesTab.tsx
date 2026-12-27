import {
  Activity,
  AlertCircle,
  LocateFixed,
  Plus,
  SearchX,
} from 'lucide-react';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { FLOATING_CONTROL_CLASS } from '@/components/floating-control';
import { ListEmptyState, SearchingState } from '@/components/ListState';
import { PLAYER_PANEL_INSET_CLASS } from '@/components/PlayerPanelTabBar';
import Spinner from '@/components/Spinner';
import { AddSourcesModal } from '@/features/play/components/EpisodeSelector/AddSourcesModal';
import { PanelActionButton } from '@/features/play/components/EpisodeSelector/PanelActionButton';
import {
  getSourceHealthChip,
  SourceHealthModal,
} from '@/features/play/components/EpisodeSelector/SourceHealthModal';
import {
  type SourceComparisonContext,
  buildMeasuredSourceCandidate,
  compareMeasuredSourceCandidates,
  parseLoadSpeedKBps,
} from '@/features/play/lib/autoSourceSwitchPolicy';
import type { SourcePlaybackDisplay } from '@/features/play/lib/playTypes';
import { useSourceHealthSummary } from '@/features/play/lib/sourceHealthSummary';
import { resolveSourceProbeEpisodeIndex } from '@/features/play/lib/sourceProbePolicy';
import {
  getSourceProbeFailureLabel,
  SOURCE_PROBE_CONCURRENCY,
} from '@/features/play/lib/sourceProbeRequestPolicy';
import {
  type ProbeEntry,
  type VideoInfo,
  clearMissingEpisodeEntry,
  getOrProbe,
  getSnapshot,
  isProbeEntryExpired,
  seedProbeResults,
  subscribe,
} from '@/features/play/lib/sourceProbeStore';
import {
  type SourceSelectionContext,
  EMPTY_SOURCE_SELECTION_CONTEXT,
} from '@/features/play/lib/sourceRoutePreference';
import { peekSourceSelectionContext } from '@/features/play/lib/sourceSelectionContext';
import { useSeasonSkin } from '@/features/season-skin/components/SeasonSkinProvider';
import { getDisplayEpisodeCount } from '@/lib/episode-groups';
import { collapseSourcesForDisplay } from '@/lib/source-bundle';
import { normalizeWorkTitle } from '@/lib/source-match';
import {
  type SourcePlaybackStat,
  readSourcePlaybackStats,
} from '@/lib/source-playback-stats';
import {
  readSourceWorkFailures,
  sourceWorkFailureKey,
  subscribeSourceWorkFailures,
} from '@/lib/source-work-failures';
import { SearchResult } from '@/lib/types';
import { getErrorMessage, isAbortError } from '@/lib/user-facing-error';

// 红色皮肤下当前线路本身是红色，失败改用灰字加图标区分
const FAILURE_STYLE = {
  default: {
    chip: 'bg-red-500/10 text-red-700 dark:bg-red-400/15 dark:text-red-300',
    name: 'text-gray-900 dark:text-gray-100',
    label: 'text-red-600 dark:text-red-400',
  },
  season: {
    chip: 'bg-gray-900/[0.06] text-gray-600 dark:bg-white/[0.08] dark:text-gray-300',
    name: 'text-gray-500 dark:text-gray-400',
    label: 'flex items-center gap-1 text-gray-500 dark:text-gray-400',
  },
};

const PLAYBACK_STATUS_LABEL: Record<SourcePlaybackDisplay['status'], string> = {
  loading: '加载中',
  playing: '播放中',
  failed: '播放失败',
  timeout: '加载超时',
  deferred: '等待重试',
};

const SOURCE_STATE_CLASS = 'min-h-0 flex-1 p-6 text-center';

export const VIDEO_INFO_BATCH_SIZE = SOURCE_PROBE_CONCURRENCY;

// 起播耗时的三档提示色，仅用于列表圆点
const PING_GOOD_MS = 1500;
const PING_FAIR_MS = 4000;

// 对数刻度：64 KB/s 起步、16 MB/s 满格，避免缓存命中的离群高速把其他源压成空条
const SPEED_BAR_MIN_KBPS = 64;
const SPEED_BAR_MAX_KBPS = 16 * 1024;

function speedBarRatio(kbps: number): number {
  if (kbps <= 0) return 0;
  const ratio =
    Math.log(kbps / SPEED_BAR_MIN_KBPS) /
    Math.log(SPEED_BAR_MAX_KBPS / SPEED_BAR_MIN_KBPS);
  return Math.min(1, Math.max(0.04, ratio));
}

function pingDotClass(pingTime: number): string {
  if (pingTime <= PING_GOOD_MS) return 'bg-emerald-500';
  if (pingTime <= PING_FAIR_MS) return 'bg-amber-500';
  return 'bg-red-500';
}

function SourcesTabMessage({
  icon,
  text,
}: {
  icon: React.ReactNode;
  text: string;
}) {
  return (
    <div className='flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 p-6 text-center'>
      {icon}
      <p className='text-[13px] text-gray-500 dark:text-gray-400'>{text}</p>
    </div>
  );
}

interface SourcesTabProps {
  availableSources: SearchResult[];
  sourceSearchLoading: boolean;
  sourceSearchError: string | null;
  isActive?: boolean;
  currentSource?: string;
  currentId?: string;
  sourcePlaybackDisplay?: SourcePlaybackDisplay;
  currentEpisodeIndex?: number;
  videoTitle?: string;
  searchKeyword?: string;
  onSourceChange?: (source: string, id: string, title: string) => void;
  precomputedVideoInfo?: Map<string, VideoInfo>;
  activeDetail?: SearchResult | null;
  onSourceDetailFetched?: (updated: SearchResult) => void;
  onAddSources?: (newSources: SearchResult[]) => void;
}

export function getCompletedProbeInfo(
  entry: ProbeEntry | undefined,
): VideoInfo | undefined {
  if (!entry) return undefined;
  return entry.source === 'pending' ||
    entry.source === 'queued' ||
    entry.source === 'deferred'
    ? entry.previousInfo
    : entry.info;
}

export function isActivelyProbing(entry: ProbeEntry | undefined): boolean {
  return entry?.source === 'pending';
}

const isSortingReadyVideoInfo = (videoInfo?: VideoInfo): boolean => {
  if (!videoInfo || videoInfo.hasError || videoInfo.missingEpisode) {
    return false;
  }
  return (
    videoInfo.loadSpeed !== '测量中...' &&
    videoInfo.loadSpeed !== '未知' &&
    videoInfo.loadSpeed !== '播放中'
  );
};

const getSortStatusRank = (videoInfo?: VideoInfo): number => {
  if (isSortingReadyVideoInfo(videoInfo)) {
    return 0;
  }
  if (videoInfo?.hasError) {
    return 2;
  }
  return 1;
};

function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean } }
  ).connection;
  return connection?.saveData === true;
}

export function sortSourcesForDisplay(
  displaySources: SearchResult[],
  probeSnapshot: ReadonlyMap<string, ProbeEntry>,
  playbackStats: ReadonlyMap<string, SourcePlaybackStat> = new Map(),
  selectionContext: SourceSelectionContext = EMPTY_SOURCE_SELECTION_CONTEXT,
  now = Date.now(),
  workFailures = readSourceWorkFailures(now),
): SearchResult[] {
  const comparisonContext: SourceComparisonContext = {
    selectionContext,
    playbackStats,
    workFailures,
    now,
  };
  return displaySources
    .map((source, index) => {
      const sourceKey = `${source.source}-${source.id}`;
      const entry = probeSnapshot.get(sourceKey);
      const videoInfo = getCompletedProbeInfo(entry);
      const hasMeasuredInfo = isSortingReadyVideoInfo(videoInfo);

      return {
        source,
        sortStatusRank: getSortStatusRank(videoInfo),
        measured: buildMeasuredSourceCandidate(
          source,
          index,
          hasMeasuredInfo ? videoInfo : undefined,
        ),
      };
    })
    .sort(
      (a, b) =>
        a.sortStatusRank - b.sortStatusRank ||
        compareMeasuredSourceCandidates(
          a.measured,
          b.measured,
          comparisonContext,
        ),
    )
    .map((item) => item.source);
}

export const SourcesTab: React.FC<SourcesTabProps> = ({
  availableSources,
  sourceSearchLoading,
  sourceSearchError,
  isActive = false,
  currentSource,
  currentId,
  sourcePlaybackDisplay,
  currentEpisodeIndex = 0,
  videoTitle,
  searchKeyword,
  onSourceChange,
  precomputedVideoInfo,
  activeDetail = null,
  onSourceDetailFetched,
  onAddSources,
}) => {
  const seasonal = useSeasonSkin().skin !== null;
  const failureStyle = FAILURE_STYLE[seasonal ? 'season' : 'default'];
  const probeSnapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot,
  );

  const currentSourceKeyRef = useRef('');
  currentSourceKeyRef.current =
    currentSource && currentId ? `${currentSource}-${currentId}` : '';
  const activeDetailRef = useRef(activeDetail);
  activeDetailRef.current = activeDetail;
  const currentEpisodeIndexRef = useRef(currentEpisodeIndex);
  currentEpisodeIndexRef.current = currentEpisodeIndex;
  const onSourceDetailFetchedRef = useRef(onSourceDetailFetched);
  onSourceDetailFetchedRef.current = onSourceDetailFetched;
  const currentItemRef = useRef<HTMLButtonElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const userScrollingRef = useRef(false);
  const programmaticScrollRef = useRef(false);
  const userScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const programmaticScrollTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const [isCurrentInView, setIsCurrentInView] = useState(true);
  const [deferredNow, setDeferredNow] = useState(() => Date.now());

  const displaySources = useMemo(
    () => collapseSourcesForDisplay(availableSources, currentSource, currentId),
    [availableSources, currentSource, currentId],
  );
  const displaySourcesRef = useRef(displaySources);
  displaySourcesRef.current = displaySources;
  const displaySourcesKey = useMemo(
    () => displaySources.map((s) => `${s.source}-${s.id}`).join('\0'),
    [displaySources],
  );

  const searchMorePending = useRef(false);
  const [searchMoreError, setSearchMoreError] = useState<string | null>(null);
  const [isSearchingMore, setIsSearchingMore] = useState(false);
  const [searchMoreDone, setSearchMoreDone] = useState(false);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const panelAbortControllerRef = useRef<AbortController | null>(null);
  const activeProbingKeysRef = useRef<Set<string>>(new Set());
  const getPanelSignal = useCallback(() => {
    if (
      !panelAbortControllerRef.current ||
      panelAbortControllerRef.current.signal.aborted
    ) {
      panelAbortControllerRef.current = new AbortController();
      activeProbingKeysRef.current.clear();
    }
    return panelAbortControllerRef.current.signal;
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    panelAbortControllerRef.current = controller;
    const probingKeys = activeProbingKeysRef.current;
    probingKeys.clear();
    return () => {
      controller.abort();
      probingKeys.clear();
      if (panelAbortControllerRef.current === controller) {
        panelAbortControllerRef.current = null;
      }
    };
  }, []);
  const [showAddSourcesModal, setShowAddSourcesModal] = useState(false);
  const {
    summary: healthSummary,
    status: healthStatus,
    retry: retryHealthSummary,
  } = useSourceHealthSummary(isActive);
  const [workFailures, setWorkFailures] = useState<ReadonlySet<string>>(
    new Set(),
  );
  useEffect(() => {
    const refresh = () => setWorkFailures(readSourceWorkFailures());
    const unsubscribe = subscribeSourceWorkFailures(refresh);
    refresh();
    return unsubscribe;
  }, [isActive]);
  const [healthModalSource, setHealthModalSource] = useState<string | null>(
    null,
  );
  const [isHealthModalOpen, setIsHealthModalOpen] = useState(false);
  const healthModalSources = useMemo(
    () =>
      displaySources.map((source) => ({
        key: source.source,
        name: source.source_name,
      })),
    [displaySources],
  );
  const [searchCandidates, setSearchCandidates] = useState<SearchResult[]>([]);
  const [playbackStats, setPlaybackStats] = useState<
    ReadonlyMap<string, SourcePlaybackStat>
  >(() => readSourcePlaybackStats());

  useEffect(() => {
    if (!isActive) return;
    setPlaybackStats(readSourcePlaybackStats());
  }, [isActive, currentSource, currentId]);

  useEffect(() => {
    if (!currentSource || !currentId) return;
    clearMissingEpisodeEntry(`${currentSource}-${currentId}`);
  }, [currentSource, currentId]);

  useEffect(() => {
    let nextRetryAt = Infinity;
    let hasExpiredCoolingEntry = false;
    const currentNow = Date.now();
    probeSnapshot.forEach((entry) => {
      if (entry.source !== 'deferred' || !entry.retryAt) return;
      if (entry.retryAt > currentNow) {
        nextRetryAt = Math.min(nextRetryAt, entry.retryAt);
      } else if (entry.retryAt > deferredNow) {
        hasExpiredCoolingEntry = true;
      }
    });
    if (!hasExpiredCoolingEntry && !Number.isFinite(nextRetryAt)) return;
    const delay = hasExpiredCoolingEntry
      ? 0
      : Math.max(0, nextRetryAt - currentNow);
    const refreshNow = () => setDeferredNow(Date.now());
    const timer = setTimeout(refreshNow, delay);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshNow();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [probeSnapshot, deferredNow]);

  useEffect(() => {
    if (!precomputedVideoInfo || precomputedVideoInfo.size === 0) return;
    seedProbeResults(precomputedVideoInfo.entries());
  }, [precomputedVideoInfo]);

  const probeSources = useCallback(
    (sources: SearchResult[], onEpisodeChanged?: () => void) => {
      const signal = getPanelSignal();
      const episodeIndex = currentEpisodeIndexRef.current;
      return Promise.all(
        sources.map((source) => {
          const key = `${source.source}-${source.id}`;
          activeProbingKeysRef.current.add(key);
          return Promise.resolve(
            getOrProbe(source, {
              signal,
              shouldSkip: () =>
                !isActiveRef.current ||
                `${source.source}-${source.id}` === currentSourceKeyRef.current,
              resolveEpisodeIndex: (resolved) =>
                resolveSourceProbeEpisodeIndex({
                  activeDetail: activeDetailRef.current,
                  currentEpisodeIndex: currentEpisodeIndexRef.current,
                  targetSource: resolved,
                }),
              onDetailFetched: (updated) =>
                onSourceDetailFetchedRef.current?.(updated),
            }),
          ).finally(() => {
            if (!signal.aborted) {
              activeProbingKeysRef.current.delete(key);
              // 在途时的切集被去重，结束后按最新目标和缓存重新判断，懒地址仍只测一次。
              if (episodeIndex !== currentEpisodeIndexRef.current)
                onEpisodeChanged?.();
            }
          });
        }),
      );
    },
    [getPanelSignal],
  );

  const runAutoProbe = useCallback(
    function runAutoProbe() {
      if (!isActiveRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false)
        return;
      if (isSaveDataEnabled()) return;
      const sources = displaySourcesRef.current;
      if (sources.length === 0) return;
      const currentKey = currentSourceKeyRef.current;
      const snapshot = getSnapshot();
      const currentNow = Date.now();
      const pending = sources.filter((source) => {
        const key = `${source.source}-${source.id}`;
        if (key === currentKey) return false;
        if (activeProbingKeysRef.current.has(key)) return false;
        const entry = snapshot.get(key);
        if (!entry) return true;
        if (entry.source === 'pending' || entry.source === 'queued') {
          // 交由 getOrProbe 按消费者计数去重：StrictMode 或快速重挂载时接管未中止的在途任务，已中止则新建。
          return true;
        }
        if (entry.source === 'deferred') {
          return (entry.retryAt ?? 0) <= currentNow;
        }
        if (isProbeEntryExpired(entry, currentNow)) {
          return true;
        }
        if (entry.source === 'player') {
          return false;
        }
        if (entry.isLazySource && !entry.info.missingEpisode) {
          return false;
        }
        if (source.episodes.length === 0) {
          return false;
        }
        const targetEpisodeIndex = resolveSourceProbeEpisodeIndex({
          activeDetail: activeDetailRef.current,
          currentEpisodeIndex: currentEpisodeIndexRef.current,
          targetSource: source,
        });
        if (entry.episodeIndex !== undefined) {
          return entry.episodeIndex !== targetEpisodeIndex;
        }
        return targetEpisodeIndex !== 0;
      });
      if (pending.length === 0) return;
      void probeSources(pending, runAutoProbe);
    },
    [probeSources],
  );

  const activeDetailKey = activeDetail
    ? `${activeDetail.source}-${activeDetail.id}-${activeDetail.episodes.length}`
    : '';

  useEffect(() => {
    if (!isActive) return;
    runAutoProbe();
    window.addEventListener('online', runAutoProbe);
    return () => {
      window.removeEventListener('online', runAutoProbe);
    };
  }, [
    isActive,
    displaySourcesKey,
    currentSource,
    currentId,
    currentEpisodeIndex,
    activeDetailKey,
    runAutoProbe,
  ]);

  const handleSourceClick = useCallback(
    (source: SearchResult) => {
      onSourceChange?.(source.source, source.id, source.title);
    },
    [onSourceChange],
  );

  const sortedSources = useMemo(() => {
    return sortSourcesForDisplay(
      displaySources,
      probeSnapshot,
      playbackStats,
      peekSourceSelectionContext(),
      undefined,
      workFailures,
    );
  }, [displaySources, probeSnapshot, playbackStats, workFailures]);

  const scrollCurrentIntoView = useCallback((smooth = true) => {
    const listContainer = listContainerRef.current;
    const currentItem = currentItemRef.current;
    if (!listContainer || !currentItem) return;

    requestAnimationFrame(() => {
      const containerRect = listContainer.getBoundingClientRect();
      const itemRect = currentItem.getBoundingClientRect();
      const targetScrollTop =
        listContainer.scrollTop +
        (itemRect.top - containerRect.top) -
        listContainer.clientHeight / 2 +
        currentItem.clientHeight / 2;

      const maxScrollTop =
        listContainer.scrollHeight - listContainer.clientHeight;
      const nextScrollTop = Math.max(
        0,
        Math.min(targetScrollTop, maxScrollTop),
      );

      programmaticScrollRef.current = true;
      if (programmaticScrollTimerRef.current) {
        clearTimeout(programmaticScrollTimerRef.current);
      }
      programmaticScrollTimerRef.current = setTimeout(() => {
        programmaticScrollRef.current = false;
      }, 800);

      listContainer.scrollTo({
        top: nextScrollTop,
        behavior: smooth ? 'smooth' : 'auto',
      });
    });
  }, []);

  useEffect(() => {
    if (!isActive) return;
    userScrollingRef.current = false;
    if (userScrollTimerRef.current) {
      clearTimeout(userScrollTimerRef.current);
      userScrollTimerRef.current = null;
    }
    scrollCurrentIntoView(true);
  }, [isActive, currentSource, currentId, scrollCurrentIntoView]);

  const hasDisplaySources = displaySources.length > 0;

  useEffect(() => {
    if (!hasDisplaySources) return;
    const listContainer = listContainerRef.current;
    if (!listContainer) return;

    const handleScroll = () => {
      if (!programmaticScrollRef.current) {
        userScrollingRef.current = true;
        if (userScrollTimerRef.current) {
          clearTimeout(userScrollTimerRef.current);
        }
        userScrollTimerRef.current = setTimeout(() => {
          userScrollingRef.current = false;
        }, 2000);
      }

      const currentItem = currentItemRef.current;
      if (!currentItem) {
        setIsCurrentInView(true);
        return;
      }
      const containerRect = listContainer.getBoundingClientRect();
      const itemRect = currentItem.getBoundingClientRect();
      const inView =
        itemRect.bottom > containerRect.top &&
        itemRect.top < containerRect.bottom;
      setIsCurrentInView(inView);
    };

    listContainer.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      listContainer.removeEventListener('scroll', handleScroll);
    };
  }, [hasDisplaySources]);

  useEffect(() => {
    return () => {
      if (userScrollTimerRef.current) clearTimeout(userScrollTimerRef.current);
      if (programmaticScrollTimerRef.current) {
        clearTimeout(programmaticScrollTimerRef.current);
      }
    };
  }, []);

  if (displaySources.length === 0) {
    if (sourceSearchLoading) {
      return (
        <SearchingState label='搜索中...' className={SOURCE_STATE_CLASS} />
      );
    }

    if (sourceSearchError) {
      return (
        <SourcesTabMessage
          icon={<AlertCircle className='h-6 w-6 text-red-400' />}
          text={sourceSearchError}
        />
      );
    }

    return (
      <ListEmptyState
        icon={<SearchX />}
        label='暂无可用的换源'
        className={SOURCE_STATE_CLASS}
      />
    );
  }

  return (
    <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
      <div className={`flex-shrink-0 pb-1 pt-3 ${PLAYER_PANEL_INSET_CLASS}`}>
        <div className='[container-type:inline-size]'>
          {/* 末尾按钮用负外边距抵消自身内边距，文字右边缘对齐下方网速列 */}
          <div className='flex flex-nowrap items-center justify-end gap-1'>
            <PanelActionButton
              aria-label='源站近况'
              title='源站近况'
              className='!px-1.5'
              onClick={() => {
                setHealthModalSource(null);
                setIsHealthModalOpen(true);
              }}
            >
              <Activity className='h-3.5 w-3.5' />
              <span className='hidden [@container(min-width:272px)]:inline'>
                源站近况
              </span>
            </PanelActionButton>
            <PanelActionButton
              className='-mr-1.5 !px-1.5'
              busy={isSearchingMore}
              onClick={async () => {
                if (!videoTitle || searchMorePending.current) return;
                searchMorePending.current = true;
                setSearchMoreError(null);
                setIsSearchingMore(true);
                setSearchMoreDone(false);
                try {
                  const query = searchKeyword || videoTitle;
                  const res = await fetch(
                    `/api/search?q=${encodeURIComponent(query.trim())}`,
                  );
                  if (!res.ok) throw new Error('搜索失败');
                  const data = await res.json();
                  if (Array.isArray(data.results)) {
                    const normalizedTitle = normalizeWorkTitle(
                      videoTitle || '',
                    );
                    const filtered = (data.results as SearchResult[]).filter(
                      (s) => {
                        if (!normalizedTitle) return true;
                        const t = normalizeWorkTitle(s.title);
                        return t.length > 0 && t === normalizedTitle;
                      },
                    );

                    if (filtered.length > 0) {
                      setSearchCandidates(filtered);
                      setShowAddSourcesModal(true);
                    } else {
                      setSearchMoreDone(true);
                    }
                  }
                } catch (error) {
                  if (!isAbortError(error))
                    setSearchMoreError(getErrorMessage(error, '搜索失败'));
                  setSearchMoreDone(false);
                } finally {
                  searchMorePending.current = false;
                  setIsSearchingMore(false);
                }
              }}
            >
              <Plus className='h-3.5 w-3.5' />
              {searchMoreError
                ? '重试'
                : searchMoreDone
                  ? '搜索完成'
                  : '搜索更多源站'}
            </PanelActionButton>
          </div>
        </div>
      </div>

      {(searchMoreError || sourceSearchError) && (
        <p role='alert' className='px-3 py-2 text-sm text-red-500'>
          {searchMoreError || sourceSearchError}
        </p>
      )}

      <div className='relative flex min-h-0 flex-1 flex-col'>
        {/* 底部留白高于「回到当前源」按钮，滚到底时末行的重试不被遮挡 */}
        <div
          ref={listContainerRef}
          className='flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-14'
        >
          {sortedSources.map((source) => {
            const isCurrentSource =
              source.source?.toString() === currentSource?.toString() &&
              source.id?.toString() === currentId?.toString();
            const playbackStatus =
              sourcePlaybackDisplay?.source === source.source &&
              sourcePlaybackDisplay?.id === source.id
                ? sourcePlaybackDisplay.status
                : null;
            const playbackFailed =
              playbackStatus === 'failed' || playbackStatus === 'timeout';
            const sourceKey = `${source.source}-${source.id}`;
            const probeEntry = probeSnapshot.get(sourceKey);
            const isTesting = isActivelyProbing(probeEntry);
            const isQueuedManual =
              probeEntry?.source === 'queued' && probeEntry.manual === true;
            const videoInfo = getCompletedProbeInfo(probeEntry);
            const isMissingEpisode =
              !isCurrentSource && !!videoInfo?.missingEpisode;
            const hasError = !!videoInfo?.hasError;
            const quality =
              hasError || isMissingEpisode ? '' : videoInfo?.quality?.trim();
            const resolution =
              quality &&
              quality !== '错误' &&
              quality !== '未知' &&
              quality !== 'MP4'
                ? quality
                : '';
            const episodeCount = getDisplayEpisodeCount(source);
            const showTitle =
              !!source.title &&
              normalizeWorkTitle(source.title) !==
                normalizeWorkTitle(videoTitle || '');
            const isDeferred = probeEntry?.source === 'deferred';
            const isRetryDisabled =
              isDeferred && (probeEntry?.retryAt ?? 0) > deferredNow;
            const speed =
              videoInfo &&
              !hasError &&
              !isMissingEpisode &&
              videoInfo.loadSpeed !== '未知' &&
              videoInfo.loadSpeed !== '测量中...'
                ? videoInfo.loadSpeed
                : '';
            const pingTime =
              videoInfo &&
              !hasError &&
              !isMissingEpisode &&
              Number.isFinite(videoInfo.pingTime)
                ? videoInfo.pingTime
                : null;
            const details = [
              showTitle ? source.title : '',
              episodeCount > 1 ? `${episodeCount} 集` : '',
            ]
              .filter(Boolean)
              .join(' · ');
            const speedRatio = speed
              ? speedBarRatio(parseLoadSpeedKBps(speed))
              : 0;
            const recentFailure = workFailures.has(
              sourceWorkFailureKey(source.source, source.id),
            );
            const health = healthSummary[source.source];
            const healthChip = getSourceHealthChip(health, recentFailure);
            const healthChipClass =
              health?.tier === 'offline' && !recentFailure
                ? failureStyle.chip
                : healthChip?.className;

            return (
              <button
                key={sourceKey}
                ref={isCurrentSource ? currentItemRef : null}
                type='button'
                aria-current={isCurrentSource ? 'true' : undefined}
                onClick={() => {
                  if (!isCurrentSource) {
                    handleSourceClick(source);
                  }
                }}
                className={`relative flex w-full shrink-0 flex-col gap-2 rounded-lg px-2 py-2.5 text-left transition-colors ${
                  isCurrentSource
                    ? 'bg-brand-500/[0.08] dark:bg-brand-400/[0.1]'
                    : 'hover:bg-gray-900/[0.04] dark:hover:bg-white/[0.04]'
                }`}
              >
                <div className='flex min-w-0 items-center gap-1.5'>
                  <span
                    className={`min-w-0 truncate text-sm font-medium ${
                      isCurrentSource
                        ? 'text-brand-600 dark:text-brand-300'
                        : hasError
                          ? failureStyle.name
                          : 'text-gray-900 dark:text-gray-100'
                    }`}
                  >
                    {source.source_name}
                  </span>
                  {playbackStatus && (
                    <span
                      className={`shrink-0 rounded px-1 text-[10px] font-medium leading-4 ${playbackFailed ? failureStyle.chip : 'bg-brand-500/15 text-brand-600 dark:bg-brand-400/15 dark:text-brand-300'}`}
                    >
                      {PLAYBACK_STATUS_LABEL[playbackStatus]}
                    </span>
                  )}
                  {healthChip && (
                    <span
                      role='button'
                      tabIndex={0}
                      title={
                        recentFailure
                          ? '这部作品在本机 24 小时内播放失败过'
                          : '全站近期参考，点击查看源站近况'
                      }
                      className={`shrink-0 rounded px-1 text-[10px] font-medium leading-4 transition-opacity hover:opacity-80 ${healthChipClass}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setHealthModalSource(source.source);
                        setIsHealthModalOpen(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          e.currentTarget.click();
                        }
                      }}
                    >
                      {healthChip.label}
                    </span>
                  )}
                  {(details || resolution) && (
                    <span className='min-w-0 shrink-[4] truncate text-xs text-gray-500 dark:text-gray-400'>
                      {details}
                      {details && resolution && ' · '}
                      {resolution && <span title='分辨率'>{resolution}</span>}
                    </span>
                  )}
                  <span className='ml-auto shrink-0 pl-2 text-xs tabular-nums'>
                    {isTesting ? (
                      <span className='flex items-center gap-1.5 text-gray-400 dark:text-gray-500'>
                        <Spinner className='h-3 w-3' />
                        检测中
                      </span>
                    ) : isQueuedManual ? (
                      <span className='text-gray-400 dark:text-gray-500'>
                        排队中
                      </span>
                    ) : isDeferred ? (
                      <span
                        className='text-amber-600 dark:text-amber-400'
                        title='服务器检测额度已满，不代表播放源失效'
                      >
                        检测暂缓
                      </span>
                    ) : isMissingEpisode ? (
                      <span className='text-gray-400 dark:text-gray-500'>
                        无此集
                      </span>
                    ) : hasError ? (
                      <span className={failureStyle.label}>
                        {seasonal && (
                          <AlertCircle aria-hidden='true' className='h-3 w-3' />
                        )}
                        {getSourceProbeFailureLabel(videoInfo?.failureKind)}
                      </span>
                    ) : speed ? (
                      <span className='font-medium text-gray-800 dark:text-gray-200'>
                        {speed}
                      </span>
                    ) : (
                      videoInfo && (
                        <span className='text-gray-400 dark:text-gray-500'>
                          未测出网速
                        </span>
                      )
                    )}
                  </span>
                </div>

                <div className='flex w-full items-center gap-3'>
                  <span
                    aria-hidden='true'
                    className='h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-gray-900/[0.06] dark:bg-white/[0.08]'
                  >
                    {speedRatio > 0 && (
                      <span
                        className={`block h-full rounded-full ${
                          isCurrentSource
                            ? 'bg-brand-500 dark:bg-brand-400'
                            : 'bg-gray-400 dark:bg-gray-500'
                        }`}
                        style={{ width: `${speedRatio * 100}%` }}
                      />
                    )}
                  </span>
                  <span className='flex h-4 w-12 shrink-0 items-center justify-end gap-1 text-[11px] tabular-nums leading-4 text-gray-400 dark:text-gray-500'>
                    {!isTesting &&
                    !isQueuedManual &&
                    (hasError || isDeferred) ? (
                      <span
                        role='button'
                        tabIndex={isRetryDisabled ? -1 : 0}
                        aria-disabled={isRetryDisabled || undefined}
                        className={
                          isRetryDisabled
                            ? 'cursor-not-allowed opacity-50'
                            : 'hover:text-gray-900 dark:hover:text-white'
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          if (
                            isDeferred &&
                            (probeEntry?.retryAt ?? 0) > Date.now()
                          ) {
                            return;
                          }
                          void getOrProbe(source, {
                            force: true,
                            signal: getPanelSignal(),
                            resolveEpisodeIndex: (resolved) =>
                              resolveSourceProbeEpisodeIndex({
                                activeDetail: activeDetailRef.current,
                                currentEpisodeIndex:
                                  currentEpisodeIndexRef.current,
                                targetSource: resolved,
                              }),
                            onDetailFetched: (updated) =>
                              onSourceDetailFetchedRef.current?.(updated),
                          });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            if (
                              isDeferred &&
                              (probeEntry?.retryAt ?? 0) > Date.now()
                            ) {
                              return;
                            }
                            e.currentTarget.click();
                          }
                        }}
                      >
                        重试
                      </span>
                    ) : (
                      pingTime !== null && (
                        <>
                          <span
                            aria-hidden='true'
                            className={`h-1.5 w-1.5 rounded-full ${pingDotClass(pingTime)}`}
                          />
                          {(pingTime / 1000).toFixed(2)}s
                        </>
                      )
                    )}
                  </span>
                </div>
              </button>
            );
          })}
          {sourceSearchLoading && (
            <div
              role='status'
              aria-label='正在搜索更多源站'
              className='flex shrink-0 items-center justify-center gap-1.5 py-2.5 text-xs text-gray-400 dark:text-gray-500'
            >
              <Spinner className='h-3.5 w-3.5' />
              <span>正在搜索更多源站...</span>
            </div>
          )}
        </div>

        {!isCurrentInView && currentSource && currentId && (
          <button
            type='button'
            onClick={() => {
              userScrollingRef.current = false;
              if (userScrollTimerRef.current) {
                clearTimeout(userScrollTimerRef.current);
                userScrollTimerRef.current = null;
              }
              scrollCurrentIntoView(true);
            }}
            className={`${FLOATING_CONTROL_CLASS} absolute bottom-4 right-5 z-10 h-8 w-8`}
            aria-label='回到当前源'
            title='回到当前源'
          >
            <LocateFixed className='h-4 w-4' />
          </button>
        )}
      </div>

      <SourceHealthModal
        isOpen={isHealthModalOpen}
        onClose={() => setIsHealthModalOpen(false)}
        sources={healthModalSources}
        summary={healthSummary}
        status={healthStatus}
        onRetry={retryHealthSummary}
        focusSource={healthModalSource}
      />

      <AddSourcesModal
        isOpen={showAddSourcesModal}
        candidates={searchCandidates}
        existingKeys={
          new Set(availableSources.map((s) => `${s.source}-${s.id}`))
        }
        currentEpisodeCount={
          activeDetail ? getDisplayEpisodeCount(activeDetail) : undefined
        }
        onConfirm={async (selected) => {
          setShowAddSourcesModal(false);
          if (selected.length > 0) {
            onAddSources?.(selected);
            await probeSources(selected);
          }
          setSearchMoreDone(true);
        }}
        onCancel={() => {
          setShowAddSourcesModal(false);
          setSearchMoreDone(true);
        }}
      />
    </div>
  );
};
