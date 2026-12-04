import {
  Dispatch,
  MutableRefObject,
  SetStateAction,
  useEffect,
  useRef,
} from 'react';

import type {
  SourceRecommendation,
  VideoQualityInfo,
} from '@/features/play/hooks/usePlayPageState';
import {
  type HistoryRestoreGate,
  peekHistoryRestoreEpisodeIndex,
  waitForHistoryRestore,
} from '@/features/play/hooks/usePlayProgress';
import { AUTO_SOURCE_SWITCH_MAX_ATTEMPTS } from '@/features/play/lib/autoSourceSwitchPolicy';
import { hasDetailContentChange } from '@/features/play/lib/detailContentChange';
import {
  readDetailSnapshot,
  saveDetailSnapshot,
} from '@/features/play/lib/detailSnapshot';
import { fragmentMemoryCache } from '@/features/play/lib/fragmentMemoryCache';
import {
  type ProbeSegmentSample,
  checkM3u8PlaylistAvailable,
  takeProbeSegmentSample,
} from '@/features/play/lib/hls-utils';
import {
  peekResolvedLazyEpisodeUrl,
  resolveLazyEpisodeUrl,
} from '@/features/play/lib/lazyEpisode';
import {
  isPlayPagePath,
  replacePlayPageUrl,
} from '@/features/play/lib/playPageUrl';
import { calculateSourceScore } from '@/features/play/lib/playUtils';
import {
  classifySourceProbeFailure,
  SOURCE_PROBE_CONCURRENCY,
  SourceProbeDeferredError,
} from '@/features/play/lib/sourceProbeRequestPolicy';
import {
  getOrProbe,
  holdBackgroundSourceProbes,
} from '@/features/play/lib/sourceProbeStore';
import {
  type SourceSelectionContext,
  compareSourceRoutePreference,
  preferDirectRouteSources,
} from '@/features/play/lib/sourceRoutePreference';
import { getSourceSelectionContext } from '@/features/play/lib/sourceSelectionContext';
import {
  type VodPlaybackIntent,
  reportVodPlaybackOutcome,
} from '@/features/play/lib/vodPlaybackIntent';
import { probeVodEpisodeUrl } from '@/features/play/lib/vodProbe';
import {
  buildVodProxyUrl,
  isVodM3u8Url,
} from '@/features/play/lib/vodProxyUrl';
import { waitForSharedLoad, withAbortableTimeout } from '@/lib/concurrency';
import {
  generateStorageKey,
  getCachedPlayRecordsSnapshot,
  readPlayRecordsForPlayback,
} from '@/lib/db.client';
import { remapEpisodeIndexToDetail } from '@/lib/episode-groups';
import { isLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { readAutoSwitchSource } from '@/lib/local-preferences';
import { PLAYER_EXIT_EVENT } from '@/lib/navigation-return';
import {
  consumeMatchingPlayIntent,
  hasMatchingPlayIntent,
  savePlayIntent,
} from '@/lib/play-intent';
import { prefetchM3U8 } from '@/lib/player-runtime';
import { getSourcePlaybackRoute } from '@/lib/proxy-modes';
import { mergeSourceBundle } from '@/lib/source-bundle';
import {
  isTrustedSourcePlaybackStat,
  readSourcePlaybackStats,
  sortSourcesByPlaybackStats,
} from '@/lib/source-playback-stats';
import {
  readSourceWorkFailures,
  sourceWorkFailureKey,
} from '@/lib/source-work-failures';
import {
  type SourcePlayFailureKind,
  PlayRecord,
  SearchResult,
} from '@/lib/types';
import { parseStorageKey } from '@/lib/utils';
import {
  fetchSharedPlaybackDetail,
  getSharedPlaybackDetail,
  getSharedPlaybackSearch,
  PlaybackDetailResourceLimitedError,
} from '@/lib/video-prefetch';

const DETAIL_CACHE_TTL_MS = 3 * 60 * 1000;
const IS_DEVELOPMENT = process.env.NODE_ENV !== 'production';
const SOURCE_PROBE_FOREGROUND_LIMIT = SOURCE_PROBE_CONCURRENCY;
const TRUSTED_SOURCE_PLAYLIST_CHECK_TIMEOUT_MS = 3_000;
// 起播等历史恢复的上限：播放记录接口正常远在此内返回；超时按当前集起播，记录迟到时照旧由历史恢复换集
const HISTORY_RESTORE_WAIT_TIMEOUT_MS = 1_000;
const STARTUP_SEARCH_TIMEOUT_MS = 30_000;
const detailCache = new Map<
  string,
  { data: SearchResult; expiresAt: number }
>();

function getCachedDetail(source: string, id: string): SearchResult | null {
  if (IS_DEVELOPMENT) {
    return null;
  }

  const key = `${source}::${id}`;
  const entry = detailCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    detailCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCachedDetail(source: string, id: string, data: SearchResult) {
  if (IS_DEVELOPMENT) {
    return;
  }

  const key = `${source}::${id}`;
  detailCache.set(key, { data, expiresAt: Date.now() + DETAIL_CACHE_TTL_MS });
  if (detailCache.size > 100) {
    const oldest = detailCache.keys().next().value;
    if (oldest) detailCache.delete(oldest);
  }
}

type SourceProbeResult = {
  source: SearchResult;
  testResult: VideoQualityInfo;
};

function getSourceKey(source: Pick<SearchResult, 'source' | 'id'>) {
  return `${source.source}-${source.id}`;
}

// 与 finalizePlaybackDetail 的越界回退一致：请求的集不存在时从第 1 集起播
function resolveTargetEpisodeIndex(
  episodeCount: number,
  requestedEpisodeIndex: number,
): number {
  return Number.isInteger(requestedEpisodeIndex) &&
    requestedEpisodeIndex >= 0 &&
    requestedEpisodeIndex < episodeCount
    ? requestedEpisodeIndex
    : 0;
}

function scoreProbeResults(results: SourceProbeResult[]) {
  const validSpeeds = results
    .map((result) => {
      const match = result.testResult.loadSpeed.match(
        /^([\d.]+)\s*(Mbps|KB\/s|MB\/s)$/,
      );
      if (!match) return 0;
      const value = parseFloat(match[1]);
      const unit = match[2];
      if (unit === 'Mbps') return (value * 1024) / 8;
      return unit === 'MB/s' ? value * 1024 : value;
    })
    .filter((speed) => speed > 0);
  const maxSpeed = validSpeeds.length > 0 ? Math.max(...validSpeeds) : 1024;
  const validPings = results
    .map((result) => result.testResult.pingTime)
    .filter((ping) => ping > 0);
  const minPing = validPings.length > 0 ? Math.min(...validPings) : 50;
  const maxPing = validPings.length > 0 ? Math.max(...validPings) : 1000;

  return results
    .map((result) => ({
      ...result,
      score: calculateSourceScore(
        result.testResult,
        maxSpeed,
        minPing,
        maxPing,
      ),
    }))
    .sort((a, b) => b.score - a.score);
}

async function preferBestSource(
  sources: SearchResult[],
  getRequestedEpisodeIndex: (source: SearchResult) => number,
  getActiveSourceKey: () => string,
  getPlayingSourceKey: () => string,
  setPrecomputedVideoInfo: Dispatch<
    SetStateAction<Map<string, VideoQualityInfo>>
  >,
  setSourceRecommendation: Dispatch<
    SetStateAction<SourceRecommendation | null>
  >,
  selectionContext: SourceSelectionContext,
  signal?: AbortSignal,
): Promise<SearchResult> {
  if (sources.length === 1) return sources[0];

  setSourceRecommendation(null);
  const { proxyModes } = selectionContext;
  if (signal?.aborted) return sources[0];

  const playbackStats = readSourcePlaybackStats();
  const now = Date.now();
  const workFailures = readSourceWorkFailures(now);
  const comparePriority = (a: SearchResult, b: SearchResult) =>
    compareSourceRoutePreference(
      a,
      b,
      selectionContext,
      playbackStats,
      now,
      workFailures,
    );
  const candidates = preferDirectRouteSources(
    sortSourcesByPlaybackStats(
      sources,
      (source) => source.source,
      playbackStats,
      now,
    ),
    selectionContext,
    playbackStats,
    now,
    workFailures,
  );
  const collectedResults: SourceProbeResult[] = [];
  const failedSourceKeys = new Set<string>();
  let selectedKey = '';
  // 选中前各源按自己续播的集测；选中后换源沿用选中源的集，备选预取和后台测速都按这一集
  let selectedEpisodeIndex: number | null = null;
  let recommendedKey = '';
  // 首分片样本只留给最终选中的源起播复用：决策前暂存，决策后到达的样本直接丢弃
  const pendingSamples = new Map<string, ProbeSegmentSample>();
  let samplesSettled = false;

  const settleProbeSamples = (target: SearchResult | null) => {
    samplesSettled = true;
    const sample = target
      ? pendingSamples.get(getSourceKey(target))
      : undefined;
    pendingSamples.clear();
    if (sample) {
      fragmentMemoryCache.put(sample.url, sample.entry);
    }
  };

  const getTargetEpisodeUrl = (source: SearchResult): string | undefined => {
    const episodes = source.episodes || [];
    return episodes[
      resolveTargetEpisodeIndex(
        episodes.length,
        selectedEpisodeIndex ?? getRequestedEpisodeIndex(source),
      )
    ];
  };

  const selectSource = (source: SearchResult) => {
    holdBackgroundSourceProbes();
    selectedKey = getSourceKey(source);
    selectedEpisodeIndex = resolveTargetEpisodeIndex(
      (source.episodes || []).length,
      getRequestedEpisodeIndex(source),
    );
  };

  const writeProbeInfo = (source: SearchResult, info: VideoQualityInfo) => {
    const key = getSourceKey(source);
    setPrecomputedVideoInfo((prev) => {
      const next = new Map(prev);
      next.set(key, info);
      return next;
    });
  };

  const notifyBetterSource = () => {
    if (!selectedKey) return;
    // 起播后页面可能已手动或自动换源，按页面当前的源判断；页面还没有当前源时以选中源为准
    const activeKey = getActiveSourceKey() || selectedKey;
    const scored = scoreProbeResults(
      candidates.flatMap((source) => {
        const result = collectedResults.find((item) => item.source === source);
        return result ? [result] : [];
      }),
    ).sort((a, b) => comparePriority(a.source, b.source) || b.score - a.score);
    const best = scored[0];
    if (!best) return;
    const bestKey = getSourceKey(best.source);
    // 选中源同样不推荐：页面从它换走后不推荐换回，页面提交选中源之前当前源也可能还是链接里带的源
    if (bestKey === activeKey || bestKey === selectedKey) return;
    if (bestKey === recommendedKey) return;
    // 当前源测出失败时不必比分，直接推荐测通的最优源
    if (!failedSourceKeys.has(activeKey)) {
      const active = scored.find(
        (item) => getSourceKey(item.source) === activeKey,
      );
      if (
        !active ||
        (comparePriority(best.source, active.source) ||
          active.score - best.score) >= 0
      )
        return;
    }

    recommendedKey = bestKey;
    setSourceRecommendation({
      source: best.source.source,
      id: best.source.id,
      title: best.source.title,
      sourceName: best.source.source_name || best.source.source || '更优源',
      quality: best.testResult.quality,
      loadSpeed: best.testResult.loadSpeed,
    });
  };

  const probeSource = async (
    source: SearchResult,
    foreground = false,
  ): Promise<SourceProbeResult | null> => {
    if (signal?.aborted || navigator.onLine === false) return null;
    // 已真实起播的当前源不再下载样本测速：面板沿用播放器上报的实测信息，也不会因此记失败并推荐换源
    if (getSourceKey(source) === getPlayingSourceKey()) return null;
    const episodeUrl = getTargetEpisodeUrl(source);
    if (!episodeUrl) {
      failedSourceKeys.add(getSourceKey(source));
      writeProbeInfo(source, {
        quality: '未知',
        loadSpeed: '未知',
        pingTime: 0,
        hasError: true,
        failureKind: 'invalid',
      });
      return null;
    }

    try {
      const route = getSourcePlaybackRoute(
        source.source,
        episodeUrl,
        proxyModes,
      );
      const testResult = await getOrProbe(source, {
        foreground,
        signal,
        probeIdentity: JSON.stringify([episodeUrl, route]),
        shouldSkip: () => getSourceKey(source) === getPlayingSourceKey(),
        probe: async (probeSignal) => {
          const info = await probeVodEpisodeUrl(
            episodeUrl,
            route,
            source.source,
            probeSignal,
          );
          const sample = takeProbeSegmentSample(info);
          if (sample && !samplesSettled && !signal?.aborted)
            pendingSamples.set(getSourceKey(source), sample);
          return info;
        },
      });
      if (!testResult || signal?.aborted) return null;
      if (testResult.hasError) {
        failedSourceKeys.add(getSourceKey(source));
        writeProbeInfo(source, testResult);
        return null;
      }
      const result = { source, testResult };
      collectedResults.push(result);
      writeProbeInfo(source, testResult);
      notifyBetterSource();
      return result;
    } catch (error) {
      if (
        !signal?.aborted &&
        !!navigator.onLine &&
        (error as Error)?.name !== 'AbortError' &&
        !(error instanceof SourceProbeDeferredError)
      ) {
        failedSourceKeys.add(getSourceKey(source));
        writeProbeInfo(source, {
          quality: '错误',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
          failureKind: classifySourceProbeFailure(error),
        });
      }
      return null;
    }
  };

  // 与播放器同样携带线路与源标识，服务端清单缓存按源分区，缺参数会落到另一份缓存
  const buildPlaybackPlaylistUrl = (source: SearchResult, episodeUrl: string) =>
    buildVodProxyUrl({
      rawUrl: episodeUrl,
      ...getSourcePlaybackRoute(source.source, episodeUrl, proxyModes),
      sourceKey: source.source,
      playbackRequestMode: 'initial',
    });

  // 可信按站点统计，这部片在该站仍可能是死链：直接起播前限时只取一次清单，不通就回到常规测速
  const isTargetPlaylistAvailable = async (
    source: SearchResult,
  ): Promise<boolean> => {
    const rawUrl = getTargetEpisodeUrl(source);
    if (!rawUrl) return false;
    const deadline = Date.now() + TRUSTED_SOURCE_PLAYLIST_CHECK_TIMEOUT_MS;
    try {
      const episodeUrl = isLazyEpisodeUrl(rawUrl)
        ? await withAbortableTimeout(
            (resolveSignal) =>
              resolveLazyEpisodeUrl(source.source, rawUrl, {
                probe: true,
                signal: resolveSignal,
              }),
            TRUSTED_SOURCE_PLAYLIST_CHECK_TIMEOUT_MS,
            'Episode url resolve timeout',
            signal,
          )
        : rawUrl;
      const remainingMs = deadline - Date.now();
      return (
        remainingMs > 0 &&
        isVodM3u8Url(episodeUrl) &&
        (await checkM3u8PlaylistAvailable(
          buildPlaybackPlaylistUrl(source, episodeUrl),
          remainingMs,
          signal,
        ))
      );
    } catch {
      return false;
    }
  };

  const prefetchRunnerUp = (winner: SearchResult) => {
    const winnerKey = getSourceKey(winner);
    const runnerUp = candidates.find((source) => {
      const key = getSourceKey(source);
      return (
        key !== winnerKey &&
        !failedSourceKeys.has(key) &&
        !!getTargetEpisodeUrl(source)
      );
    });
    const rawUrl = runnerUp ? getTargetEpisodeUrl(runnerUp) : undefined;
    if (!runnerUp || !rawUrl) return;
    const episodeUrl = isLazyEpisodeUrl(rawUrl)
      ? peekResolvedLazyEpisodeUrl(runnerUp.source, rawUrl)
      : rawUrl;
    if (!episodeUrl || !isVodM3u8Url(episodeUrl)) return;
    prefetchM3U8(
      buildPlaybackPlaylistUrl(runnerUp, episodeUrl),
      getSourcePlaybackRoute(runnerUp.source, episodeUrl, proxyModes),
    );
  };

  const probeBatchUntilSuccess = async (
    batch: SearchResult[],
  ): Promise<SourceProbeResult | null> => {
    if (batch.length === 0) return null;

    return new Promise((resolve) => {
      let pending = batch.length;
      let resolved = false;

      batch.forEach((source) => {
        probeSource(source, true)
          .then((result) => {
            if (result && !resolved) {
              resolved = true;
              selectSource(result.source);
              resolve(result);
            }
          })
          .finally(() => {
            pending -= 1;
            if (pending === 0 && !resolved) {
              resolve(null);
            }
          });
      });
    });
  };

  const probeRemainingSources = async (remainingSources: SearchResult[]) => {
    for (
      let start = 0;
      start < remainingSources.length && !signal?.aborted;
      start += SOURCE_PROBE_FOREGROUND_LIMIT
    ) {
      const batch = remainingSources.slice(
        start,
        start + SOURCE_PROBE_FOREGROUND_LIMIT,
      );
      await Promise.all(batch.map((source) => probeSource(source)));
    }
  };

  // 近期稳定起播过且有目标集的常用源，目标集清单可用时直接起播，测速推迟到后台只用于换源推荐
  const trustedSource = candidates.find(
    (source) =>
      isTrustedSourcePlaybackStat(playbackStats.get(source.source)) &&
      !!source.episodes?.[getRequestedEpisodeIndex(source)],
  );
  if (
    trustedSource &&
    comparePriority(trustedSource, candidates[0]) === 0 &&
    (await isTargetPlaylistAvailable(trustedSource)) &&
    !signal?.aborted
  ) {
    selectSource(trustedSource);
    settleProbeSamples(null);
    prefetchRunnerUp(trustedSource);
    void (async () => {
      if (signal?.aborted) return;
      await probeSource(trustedSource);
      await probeRemainingSources(
        candidates.filter((source) => source !== trustedSource),
      );
    })();
    return trustedSource;
  }

  // 同优先级内仍并发抢先起播；跨等级或线路分批，避免中转源抢先完成而绕过偏好。
  for (let start = 0; start < candidates.length && !signal?.aborted; ) {
    const batch = candidates
      .slice(start, start + SOURCE_PROBE_FOREGROUND_LIMIT)
      .filter((source) => comparePriority(source, candidates[start]) === 0);
    const result = await probeBatchUntilSuccess(batch);
    start += batch.length;
    if (result) {
      settleProbeSamples(result.source);
      void probeRemainingSources(candidates.slice(start));
      prefetchRunnerUp(result.source);
      return result.source;
    }
  }

  settleProbeSamples(null);
  return candidates[0];
}
export function updateVideoUrl(
  detailData: SearchResult | null,
  episodeIndex: number,
  currentVideoUrl: string,
  setVideoUrl: Dispatch<SetStateAction<string>>,
) {
  if (
    !detailData ||
    !detailData.episodes ||
    episodeIndex >= detailData.episodes.length
  ) {
    setVideoUrl('');
    return;
  }
  const newUrl = detailData?.episodes[episodeIndex] || '';
  if (newUrl !== currentVideoUrl) {
    setVideoUrl(newUrl);
  }
}

function mergeSourceResult(
  preferred: SearchResult,
  fallback?: SearchResult,
): SearchResult {
  return {
    ...fallback,
    ...preferred,
    title: preferred.title || fallback?.title || '',
    poster: preferred.poster || fallback?.poster || '',
    episodes:
      preferred.episodes && preferred.episodes.length > 0
        ? preferred.episodes
        : fallback?.episodes || [],
    episodes_titles:
      preferred.episodes_titles && preferred.episodes_titles.length > 0
        ? preferred.episodes_titles
        : fallback?.episodes_titles || [],
    source_name: preferred.source_name || fallback?.source_name || '',
    year:
      preferred.year && preferred.year !== 'unknown'
        ? preferred.year
        : fallback?.year || preferred.year,
    class: preferred.class || fallback?.class,
    desc: preferred.desc || fallback?.desc,
    type_name: preferred.type_name || fallback?.type_name,
    douban_id: preferred.douban_id || fallback?.douban_id,
  };
}

// ---------------------------------------------------------------------------
// usePlayInit 入口初始化 hook
// ---------------------------------------------------------------------------

interface UsePlayInitParams {
  onSourceUnavailable?: (message: string) => void;
  playbackIntentRef: MutableRefObject<VodPlaybackIntent>;
  currentSource: string;
  currentId: string;
  currentSourceRef: MutableRefObject<string>;
  currentIdRef: MutableRefObject<string>;
  // 页面最近一次真实起播的源，后台测速据此跳过正在播放的当前源
  playbackStartedSourceRef: MutableRefObject<Pick<
    SearchResult,
    'source' | 'id'
  > | null>;
  videoTitle: string;
  searchTitle: string;
  searchType: string;
  needPreferRef: MutableRefObject<boolean>;
  videoTitleRef: MutableRefObject<string>;
  videoYearRef: MutableRefObject<string>;
  currentEpisodeIndex: number;
  optimizationEnabled: boolean;
  historyRestoreGateRef: MutableRefObject<HistoryRestoreGate>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  setLoadingStage: Dispatch<
    SetStateAction<'searching' | 'preferring' | 'fetching' | 'ready'>
  >;
  setLoadingMessage: Dispatch<SetStateAction<string>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setDetail: Dispatch<SetStateAction<SearchResult | null>>;
  setCurrentSource: Dispatch<SetStateAction<string>>;
  setCurrentId: Dispatch<SetStateAction<string>>;
  setVideoTitle: Dispatch<SetStateAction<string>>;
  setVideoYear: Dispatch<SetStateAction<string>>;
  setVideoCover: Dispatch<SetStateAction<string>>;
  setVideoDoubanId: Dispatch<SetStateAction<number>>;
  setCurrentEpisodeIndex: Dispatch<SetStateAction<number>>;
  setNeedPrefer: Dispatch<SetStateAction<boolean>>;
  setAvailableSources: Dispatch<SetStateAction<SearchResult[]>>;
  setSourceSearchLoading: Dispatch<SetStateAction<boolean>>;
  setSourceSearchError: Dispatch<SetStateAction<string | null>>;
  setPrecomputedVideoInfo: Dispatch<
    SetStateAction<Map<string, VideoQualityInfo>>
  >;
  setSourceRecommendation: Dispatch<
    SetStateAction<SourceRecommendation | null>
  >;
}

interface QuickSearchResponse {
  detail?: SearchResult | null;
  sources?: SearchResult[];
}

export function usePlayInit({
  onSourceUnavailable,
  playbackIntentRef,
  currentSource,
  currentId,
  currentSourceRef,
  currentIdRef,
  playbackStartedSourceRef,
  videoTitle,
  searchTitle,
  searchType,
  needPreferRef,
  videoTitleRef,
  videoYearRef,
  currentEpisodeIndex,
  optimizationEnabled,
  historyRestoreGateRef,
  setLoading,
  setLoadingStage,
  setLoadingMessage,
  setError,
  setDetail,
  setCurrentSource,
  setCurrentId,
  setVideoTitle,
  setVideoYear,
  setVideoCover,
  setVideoDoubanId,
  setCurrentEpisodeIndex,
  setNeedPrefer,
  setAvailableSources,
  setSourceSearchLoading,
  setSourceSearchError,
  setPrecomputedVideoInfo,
  setSourceRecommendation,
}: UsePlayInitParams) {
  const initialParamsRef = useRef({
    onSourceUnavailable,
    playbackIntentRef,
    currentEpisodeIndex,
    currentId,
    currentIdRef,
    currentSource,
    currentSourceRef,
    historyRestoreGateRef,
    needPreferRef,
    optimizationEnabled,
    playbackStartedSourceRef,
    searchTitle,
    searchType,
    setAvailableSources,
    setCurrentEpisodeIndex,
    setCurrentId,
    setCurrentSource,
    setDetail,
    setError,
    setLoading,
    setLoadingMessage,
    setLoadingStage,
    setNeedPrefer,
    setPrecomputedVideoInfo,
    setSourceRecommendation,
    setSourceSearchError,
    setSourceSearchLoading,
    setVideoCover,
    setVideoDoubanId,
    setVideoTitle,
    setVideoYear,
    videoTitle,
    videoTitleRef,
    videoYearRef,
  });

  useEffect(() => {
    const abortController = new AbortController();
    const { signal } = abortController;
    const handlePlayerExit = () => abortController.abort();
    window.addEventListener(PLAYER_EXIT_EVENT, handlePlayerExit);
    const {
      onSourceUnavailable,
      playbackIntentRef,
      currentEpisodeIndex,
      currentId,
      currentIdRef,
      currentSource,
      currentSourceRef,
      historyRestoreGateRef,
      needPreferRef,
      optimizationEnabled,
      playbackStartedSourceRef,
      searchTitle,
      searchType,
      setAvailableSources,
      setCurrentEpisodeIndex,
      setCurrentId,
      setCurrentSource,
      setDetail,
      setError,
      setLoading,
      setLoadingMessage,
      setLoadingStage,
      setNeedPrefer,
      setPrecomputedVideoInfo,
      setSourceRecommendation,
      setSourceSearchError,
      setSourceSearchLoading,
      setVideoCover,
      setVideoDoubanId,
      setVideoTitle,
      setVideoYear,
      videoTitle,
      videoTitleRef,
      videoYearRef,
    } = initialParamsRef.current;

    const fetchDetailData = async (
      source: string,
      id: string,
    ): Promise<SearchResult> => {
      const detailData = await waitForSharedLoad(
        () => fetchSharedPlaybackDetail(source, id),
        signal,
      );
      setCachedDetail(source, id, detailData);
      saveDetailSnapshot(source, id, detailData);
      return detailData;
    };

    // 后台刷新详情
    const revalidateDetailSnapshot = (
      source: string,
      id: string,
      snapshot: SearchResult,
    ) => {
      const promise = fetchDetailData(source, id);
      historyRestoreGateRef.current.detailRefresh = {
        key: `${source}+${id}`,
        promise: promise
          .then((fresh) => (fresh.episodes?.length ? fresh : null))
          .catch(() => null),
      };
      void promise
        .then((fresh) => {
          if (signal.aborted) return;
          if (!fresh.episodes || fresh.episodes.length === 0) return;
          if (!hasDetailContentChange(snapshot, fresh)) return;
          // 历史恢复可能已按快照的分组结构定下集索引，换成新详情时须同步换算，否则分组源会退到上一集
          if (
            currentSourceRef.current === source &&
            currentIdRef.current === id
          ) {
            setCurrentEpisodeIndex((index) =>
              remapEpisodeIndexToDetail(snapshot, fresh, index),
            );
          }
          setDetail((prev) =>
            prev && prev.source === source && prev.id === id
              ? mergeSourceResult(fresh, prev)
              : prev,
          );
          setAvailableSources((prev) => mergeSourceBundle(prev, fresh));
        })
        .catch(() => undefined);
    };

    type DetailFetchResult =
      | { status: 'ok'; detail: SearchResult }
      | { status: 'resource-limited' }
      | { status: 'offline' }
      | { status: 'aborted' }
      | { status: 'failed' };

    const initDetailTasks = new Map<string, Promise<DetailFetchResult>>();
    const detailFailureKinds = new Map<string, SourcePlayFailureKind>();
    const fetchSourceDetail = (
      source: string,
      id: string,
    ): Promise<DetailFetchResult> => {
      const key = JSON.stringify([source, id]);
      let task = initDetailTasks.get(key);
      if (!task) {
        task = loadSourceDetail(source, id);
        initDetailTasks.set(key, task);
      }
      return task;
    };

    const loadSourceDetail = async (
      source: string,
      id: string,
    ): Promise<DetailFetchResult> => {
      try {
        const cached = getCachedDetail(source, id);
        if (cached?.episodes?.length) {
          return { status: 'ok', detail: cached };
        }
        const snapshot = readDetailSnapshot(source, id);
        if (snapshot?.episodes?.length) {
          revalidateDetailSnapshot(source, id, snapshot);
          return { status: 'ok', detail: snapshot };
        }
        const shared = getSharedPlaybackDetail(source, id);
        const detailData = shared
          ? await waitForSharedLoad(() => shared, signal)
          : await fetchDetailData(source, id);
        if (!detailData?.episodes?.length) {
          detailFailureKinds.set(JSON.stringify([source, id]), 'invalid');
          return { status: 'failed' };
        }
        return { status: 'ok', detail: detailData };
      } catch (err) {
        if (signal.aborted || (err as Error)?.name === 'AbortError') {
          return { status: 'aborted' };
        }
        if (err instanceof PlaybackDetailResourceLimitedError) {
          return { status: 'resource-limited' };
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          return { status: 'offline' };
        }
        console.error('获取视频详情失败:', err);
        detailFailureKinds.set(
          JSON.stringify([source, id]),
          classifySourceProbeFailure(err),
        );
        return { status: 'failed' };
      }
    };

    let sourceSearchFailed = false;
    const fetchSourcesData = async (query: string): Promise<SearchResult[]> => {
      setSourceSearchLoading(true);
      setSourceSearchError(null);
      try {
        const data = await withAbortableTimeout(
          (searchSignal) =>
            waitForSharedLoad(
              () =>
                getSharedPlaybackSearch(query) ??
                (async () => {
                  const response = await fetch(
                    `/api/search?q=${encodeURIComponent(query.trim())}`,
                    { signal: searchSignal },
                  );
                  if (!response.ok) throw new Error('播放源搜索失败');
                  return response.json();
                })(),
              searchSignal,
            ),
          STARTUP_SEARCH_TIMEOUT_MS,
          '播放源搜索失败',
          signal,
        );
        if (
          data.totalSources > 0 &&
          data.failedSources?.length >= data.totalSources &&
          !data.results?.length
        ) {
          throw new Error('播放源搜索失败');
        }
        sourceSearchFailed = false;

        const { filterSourcesForPlayback } =
          await import('@/lib/playback-source-match');
        if (signal.aborted) return [];
        const results = filterSourcesForPlayback(data.results, {
          title: videoTitleRef.current,
          year: videoYearRef.current,
          searchType:
            searchType === 'tv' || searchType === 'movie' ? searchType : '',
        });
        setAvailableSources((prev) => {
          const detailed = prev.filter(
            (item) => item.episodes && item.episodes.length > 0,
          );
          const sourceOrder = new Map(
            results.map((item, index) => [item.source, index]),
          );
          return detailed
            .reduce((acc, item) => mergeSourceBundle(acc, item), results)
            .sort(
              (a, b) =>
                (sourceOrder.get(a.source) ?? Number.MAX_SAFE_INTEGER) -
                (sourceOrder.get(b.source) ?? Number.MAX_SAFE_INTEGER),
            );
        });
        return results;
      } catch {
        if (signal.aborted) return [];
        sourceSearchFailed = true;
        setSourceSearchError('播放源搜索失败');
        return [];
      } finally {
        if (!signal.aborted) setSourceSearchLoading(false);
      }
    };

    const fetchQuickPlayableData = async (
      query: string,
      quickSignal = signal,
    ): Promise<QuickSearchResponse | null> => {
      const params = new URLSearchParams({ q: query.trim() });
      if (videoYearRef.current) {
        params.set('year', videoYearRef.current);
      }
      if (searchType === 'tv' || searchType === 'movie') {
        params.set('stype', searchType);
      }

      try {
        return await withAbortableTimeout(
          (searchSignal) =>
            waitForSharedLoad(async () => {
              const response = await fetch(
                `/api/search/quick?${params.toString()}`,
                { signal: searchSignal },
              );
              if (!response.ok) return null;
              return (await response.json()) as QuickSearchResponse;
            }, searchSignal),
          STARTUP_SEARCH_TIMEOUT_MS,
          '播放源搜索失败',
          quickSignal,
        );
      } catch {
        return null;
      }
    };

    let aggregateGroupRawToClear = '';
    // 候选身份确定后定向读取；测速不等待远端历史，仍可使用本地快照。
    let startupPlayRecordsRequest: Promise<Record<string, PlayRecord>> | null =
      null;
    let startupPlayRecordsFresh: Promise<Record<string, PlayRecord>> | null =
      null;
    let startupPlayRecords: Record<string, PlayRecord> | null = null;
    const requestStartupRecords = (
      sources: { source: string; id: string }[],
    ) => {
      const read = readPlayRecordsForPlayback(
        sources.map((source) => generateStorageKey(source.source, source.id)),
      );
      startupPlayRecordsRequest = read.cached
        ? Promise.resolve(read.cached)
        : read.fresh;
      startupPlayRecordsFresh = read.cached ? read.fresh : null;
      void startupPlayRecordsFresh?.catch(() => undefined);
      void startupPlayRecordsRequest.then(
        (records) => {
          startupPlayRecords = records;
        },
        () => undefined,
      );
    };

    // 短地址只有源与 ID，原源详情不可用时按本人播放记录里的标题转搜其他源
    const restoreEntryTitleFromRecord = async (source: string, id: string) => {
      const key = generateStorageKey(source, id);
      const records = await withAbortableTimeout(
        () => {
          if (startupPlayRecordsRequest) return startupPlayRecordsRequest;
          const read = readPlayRecordsForPlayback([key]);
          return read.cached ? Promise.resolve(read.cached) : read.fresh;
        },
        HISTORY_RESTORE_WAIT_TIMEOUT_MS,
        'History lookup timeout',
        signal,
      ).catch(() => null);
      const record = records?.[key];
      if (!record?.title) return;
      // ref 会被状态同步覆盖，两处一起写
      videoTitleRef.current = record.title;
      setVideoTitle(record.title);
      if (!videoYearRef.current) {
        videoYearRef.current = record.year;
        setVideoYear(record.year);
      }
    };

    const clearAggregateGroup = () => {
      const rawToClear = aggregateGroupRawToClear;
      if (!rawToClear) return;
      aggregateGroupRawToClear = '';
      window.setTimeout(() => {
        try {
          if (sessionStorage.getItem('aggregate_group') === rawToClear) {
            sessionStorage.removeItem('aggregate_group');
          }
        } catch {
          return;
        }
      }, 10000);
    };

    const clearInvalidAggregateGroup = (raw: string) => {
      try {
        if (sessionStorage.getItem('aggregate_group') === raw) {
          sessionStorage.removeItem('aggregate_group');
        }
      } catch {
        return;
      }
    };

    const loadAggregateGroup = (): Promise<SearchResult[] | null> | null => {
      try {
        const raw = sessionStorage.getItem('aggregate_group');
        if (raw) {
          const parsed = JSON.parse(raw) as SearchResult[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            return import('@/lib/playback-source-match')
              .then(({ filterSourcesForPlayback }) => {
                if (signal.aborted) return null;
                const playableGroup = filterSourcesForPlayback(parsed, {
                  title: videoTitleRef.current,
                  year: videoYearRef.current,
                  searchType:
                    searchType === 'tv' || searchType === 'movie'
                      ? searchType
                      : '',
                });
                if (playableGroup.length === 0) {
                  clearInvalidAggregateGroup(raw);
                  return null;
                }
                aggregateGroupRawToClear = raw;
                return parsed;
              })
              .catch(() => null);
          }
        }
      } catch {
        return null;
      }
      return null;
    };

    const failInit = (message: string) => {
      clearAggregateGroup();
      setError(message);
      setLoading(false);
    };

    const reportDetailFailure = (source: string, id: string) => {
      reportVodPlaybackOutcome(playbackIntentRef.current, source, false, id, {
        stage: 'detail',
        kind: detailFailureKinds.get(JSON.stringify([source, id])) ?? 'unknown',
      });
    };

    const finalizePlaybackDetail = async (detailData: SearchResult) => {
      if (signal.aborted || !isPlayPagePath(window.location.pathname)) {
        return;
      }
      if (!detailData.episodes || detailData.episodes.length === 0) {
        failInit('当前源加载失败');
        return;
      }

      setNeedPrefer(false);
      setCurrentSource(detailData.source);
      setCurrentId(detailData.id);
      const resolvedYear =
        detailData.year && detailData.year !== 'unknown'
          ? detailData.year
          : videoYearRef.current || detailData.year;
      setVideoYear(resolvedYear);
      setVideoTitle(detailData.title || videoTitleRef.current);
      setVideoCover(detailData.poster);
      setVideoDoubanId(detailData.douban_id || 0);
      setDetail(detailData);
      if (currentEpisodeIndex >= detailData.episodes.length) {
        setCurrentEpisodeIndex(0);
      }

      if (signal.aborted || !replacePlayPageUrl(detailData)) {
        return;
      }
      clearAggregateGroup();

      setLoadingStage('ready');
      setLoadingMessage('准备就绪，即将开始播放...');
      // 播放器在放行后才创建：历史恢复还没定下续播的集和时间就放行，会先按当前集起播再被换集
      if (detailData.episodes.length > 0) {
        const historyRestoreGate = historyRestoreGateRef.current;
        historyRestoreGate.playRecords = startupPlayRecordsRequest;
        historyRestoreGate.playRecordsFresh = startupPlayRecordsFresh;
        await waitForHistoryRestore(
          historyRestoreGate,
          detailData,
          HISTORY_RESTORE_WAIT_TIMEOUT_MS,
          signal,
        );
        historyRestoreGate.playRecords = null;
        historyRestoreGate.playRecordsFresh = null;
        if (signal.aborted) return;
      }
      setLoading(false);
    };

    const getActiveSourceKey = () => {
      const source = currentSourceRef.current;
      const id = currentIdRef.current;
      return source && id ? getSourceKey({ source, id }) : '';
    };

    // 起播登记的源必须仍是当前源：页面换源后登记的是旧源，新的当前源还没起播
    const getPlayingSourceKey = () => {
      const started = playbackStartedSourceRef.current;
      const activeKey = getActiveSourceKey();
      return started && getSourceKey(started) === activeKey ? activeKey : '';
    };

    const initAll = async () => {
      const initIntent = playbackIntentRef.current;
      if (signal.aborted) return;
      if (!currentSource && !currentId && !videoTitle && !searchTitle) {
        setError('缺少必要参数');
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadingStage(currentSource && currentId ? 'fetching' : 'searching');
      setLoadingMessage(
        currentSource && currentId
          ? '正在获取视频详情...'
          : '正在搜索播放源...',
      );

      let preferRequested = needPreferRef.current;
      let requestedSource = currentSource;
      let requestedId = currentId;
      const quickQuery = searchTitle || videoTitle;
      const quickController = new AbortController();
      signal.addEventListener('abort', () => quickController.abort(), {
        once: true,
      });
      const cachedGroupTask = loadAggregateGroup();
      const cachedGroup = cachedGroupTask ? await cachedGroupTask : null;
      if (signal.aborted) return;
      const titleEntry = !currentSource && !currentId;
      const quickPromise =
        titleEntry && !cachedGroup && optimizationEnabled && quickQuery
          ? fetchQuickPlayableData(quickQuery, quickController.signal)
          : Promise.resolve(null);
      if (titleEntry && quickQuery) {
        const records = await withAbortableTimeout(
          async (historySignal) => {
            const params = new URLSearchParams({
              title: videoTitle || quickQuery,
              year: videoYearRef.current,
            });
            const response = await fetch(`/api/playrecords?${params}`, {
              signal: historySignal,
            });
            if (!response.ok) return {};
            return (await response.json()) as Record<string, PlayRecord>;
          },
          HISTORY_RESTORE_WAIT_TIMEOUT_MS,
          'History lookup timeout',
          signal,
        ).catch(() => ({}) as Record<string, PlayRecord>);
        if (signal.aborted) return;
        const entry = Object.entries(records)[0];
        const target = entry && parseStorageKey(entry[0]);
        if (target) {
          preferRequested = false;
          requestedSource = target.source;
          requestedId = target.id;
          startupPlayRecords = records;
          startupPlayRecordsRequest = Promise.resolve(records);
          startupPlayRecordsFresh = null;
          quickController.abort();
          savePlayIntent({
            source: target.source,
            id: target.id,
            episodeIndex: entry[1].index - 1,
            resumeTime: entry[1].play_time,
            recordDuration: entry[1].total_time,
            knownEpisodeCount: entry[1].group_total ?? entry[1].total_episodes,
            groupLabel: entry[1].group_label,
            groupIndex: entry[1].group_index,
            groupTotal: entry[1].group_total,
          });
        }
      }

      if (
        requestedSource &&
        requestedId &&
        !preferRequested &&
        !hasMatchingPlayIntent({ source: requestedSource, id: requestedId })
      ) {
        requestStartupRecords([{ source: requestedSource, id: requestedId }]);
      }

      const failedDetailKeys = new Set<string>();
      const requestedKey =
        requestedSource && requestedId
          ? getSourceKey({ source: requestedSource, id: requestedId })
          : '';

      if (requestedSource && requestedId && !preferRequested) {
        const fastDetailResult = await fetchSourceDetail(
          requestedSource,
          requestedId,
        );
        if (signal.aborted || fastDetailResult.status === 'aborted') return;
        if (fastDetailResult.status === 'resource-limited') {
          failInit('本站资源暂时受限，请稍后重试');
          return;
        }
        if (fastDetailResult.status === 'offline') {
          failInit('网络已断开，请联网后重试');
          return;
        }
        if (fastDetailResult.status === 'ok') {
          const fastDetail = fastDetailResult.detail;
          setAvailableSources(mergeSourceBundle([], fastDetail));
          // 短地址不带标题，候选源搜索与过滤改用详情里的标题和年份
          if (!videoTitleRef.current) {
            videoTitleRef.current = fastDetail.title;
            if (!videoYearRef.current && fastDetail.year !== 'unknown') {
              videoYearRef.current = fastDetail.year;
            }
          }
          void fetchSourcesData(searchTitle || videoTitleRef.current);
          await finalizePlaybackDetail(fastDetail);
          return;
        }
        failedDetailKeys.add(requestedKey);
      }

      // quick 竞速在服务端已优先直连源，这里不等待选源上下文
      const selectionContextPromise = getSourceSelectionContext();
      let deferredQuickDetail: SearchResult | undefined;
      if (
        !cachedGroup &&
        !requestedSource &&
        !requestedId &&
        optimizationEnabled
      ) {
        const quickData = await quickPromise;
        if (signal.aborted) return;

        const quickDetail = quickData?.detail;
        // quick 的服务端竞速看不到浏览器失败记忆，命中时先走完整候选决策。
        if (
          quickDetail?.episodes &&
          quickDetail.episodes.length > 0 &&
          !readSourceWorkFailures().has(
            sourceWorkFailureKey(quickDetail.source, quickDetail.id),
          )
        ) {
          requestStartupRecords([quickDetail]);
          const quickSources = quickData?.sources || [quickDetail];
          saveDetailSnapshot(quickDetail.source, quickDetail.id, quickDetail);
          setAvailableSources(
            quickSources.reduce(
              (acc, item) => mergeSourceBundle(acc, item),
              [] as SearchResult[],
            ),
          );
          void fetchSourcesData(quickQuery);
          await finalizePlaybackDetail(quickDetail);
          // quick 可能直接用搜索结果起播，与详情快照同样后台核对一次完整详情
          revalidateDetailSnapshot(
            quickDetail.source,
            quickDetail.id,
            quickDetail,
          );
          return;
        }
        if (quickDetail?.episodes?.length) deferredQuickDetail = quickDetail;
      }

      let sourcesInfo: SearchResult[];
      if (cachedGroup) {
        const { filterSourcesForPlayback } =
          await import('@/lib/playback-source-match');
        if (signal.aborted) return;
        sourcesInfo = filterSourcesForPlayback(cachedGroup, {
          title: videoTitleRef.current,
          year: videoYearRef.current,
          searchType:
            searchType === 'tv' || searchType === 'movie' ? searchType : '',
        });
        setAvailableSources(sourcesInfo);
        setSourceSearchLoading(false);
      } else {
        if (
          !searchTitle &&
          !videoTitleRef.current &&
          requestedSource &&
          requestedId
        ) {
          await restoreEntryTitleFromRecord(requestedSource, requestedId);
          if (signal.aborted) return;
        }
        const query = searchTitle || videoTitleRef.current;
        sourcesInfo = query ? await fetchSourcesData(query) : [];
      }
      if (signal.aborted || initIntent !== playbackIntentRef.current) return;
      if (deferredQuickDetail) {
        sourcesInfo = mergeSourceBundle(sourcesInfo, deferredQuickDetail);
        setAvailableSources(sourcesInfo);
      }
      if (
        requestedSource &&
        requestedId &&
        !failedDetailKeys.has(requestedKey)
      ) {
        const detailedResult = await fetchSourceDetail(
          requestedSource,
          requestedId,
        );
        if (signal.aborted || detailedResult.status === 'aborted') return;
        if (detailedResult.status === 'resource-limited') {
          failInit('本站资源暂时受限，请稍后重试');
          return;
        }
        if (detailedResult.status === 'offline') {
          failInit('网络已断开，请联网后重试');
          return;
        }
        if (detailedResult.status === 'ok') {
          const matchedSource = sourcesInfo.find(
            (source) =>
              source.source === requestedSource && source.id === requestedId,
          );
          const mergedCurrentSource = mergeSourceResult(
            detailedResult.detail,
            matchedSource,
          );
          sourcesInfo = mergeSourceBundle(sourcesInfo, mergedCurrentSource);
        } else {
          failedDetailKeys.add(requestedKey);
        }
        setAvailableSources(sourcesInfo);
      }
      if (signal.aborted) return;
      if (sourcesInfo.length === 0) {
        if (
          requestedSource &&
          requestedId &&
          failedDetailKeys.has(requestedKey)
        ) {
          reportDetailFailure(requestedSource, requestedId);
        }
        failInit(sourceSearchFailed ? '播放源搜索失败' : '未找到匹配结果');
        return;
      }

      const matchedTarget =
        requestedSource && requestedId && !preferRequested
          ? sourcesInfo.find(
              (source) =>
                source.source === requestedSource && source.id === requestedId,
            )
          : undefined;
      const target =
        matchedTarget &&
        (!failedDetailKeys.has(requestedKey) ||
          (matchedTarget.episodes?.length ?? 0) > 0)
          ? matchedTarget
          : undefined;
      const replacingUnavailableSource = !!(
        requestedSource &&
        requestedId &&
        !preferRequested &&
        !target
      );
      if (
        requestedSource &&
        requestedId &&
        failedDetailKeys.has(requestedKey) &&
        !target
      ) {
        reportDetailFailure(requestedSource, requestedId);
      }
      const candidateSources = sourcesInfo.filter(
        (source) =>
          !failedDetailKeys.has(getSourceKey(source)) ||
          (source.episodes?.length ?? 0) > 0,
      );
      if (candidateSources.length === 0) {
        failInit('当前源加载失败');
        return;
      }
      if (
        replacingUnavailableSource &&
        failedDetailKeys.has(requestedKey) &&
        !readAutoSwitchSource()
      ) {
        failInit('当前源加载失败');
        return;
      }
      if (replacingUnavailableSource) {
        if (failedDetailKeys.has(requestedKey)) {
          playbackIntentRef.current.attempts += 1;
        }
        // 原源记录决定接续的集，原源无记录时按选中候选自己的记录恢复
        requestStartupRecords([
          { source: requestedSource, id: requestedId },
          ...candidateSources,
        ]);
      } else if (
        !startupPlayRecordsRequest &&
        (!requestedSource || !requestedId || preferRequested)
      ) {
        requestStartupRecords(candidateSources);
      }

      let detailData: SearchResult;
      let orderedCandidates: SearchResult[];
      if (target) {
        detailData = target;
        orderedCandidates = [
          target,
          ...candidateSources.filter((source) => source !== target),
        ];
      } else if (candidateSources.length === 1) {
        detailData = candidateSources[0];
        orderedCandidates = candidateSources;
      } else {
        // 只有多候选需要排序时才等选源上下文，固定源与单候选不让健康接口的尾延迟进入起播
        const selectionContext = await selectionContextPromise;
        if (signal.aborted) return;
        orderedCandidates = preferDirectRouteSources(
          candidateSources,
          selectionContext,
          readSourcePlaybackStats(),
          Date.now(),
          readSourceWorkFailures(),
        );
        detailData = orderedCandidates[0];
        if (optimizationEnabled) {
          setLoadingStage('preferring');
          setLoadingMessage('正在优选最佳播放源...');

          // 续播的集按已到的播放记录预判，未到时退回本地缓存，不为测速等待记录请求
          const cachedPlayRecords = getCachedPlayRecordsSnapshot();
          detailData = await preferBestSource(
            candidateSources,
            (source) =>
              peekHistoryRestoreEpisodeIndex(
                source,
                startupPlayRecords ?? cachedPlayRecords,
              ) ?? currentEpisodeIndex,
            getActiveSourceKey,
            getPlayingSourceKey,
            setPrecomputedVideoInfo,
            setSourceRecommendation,
            selectionContext,
            signal,
          );
        }
      }
      if (signal.aborted) return;

      const intent = playbackIntentRef.current;
      let resolvedDetail: SearchResult | null = null;
      let candidate: SearchResult | undefined = detailData;
      while (candidate) {
        if (candidate.episodes && candidate.episodes.length > 0) {
          resolvedDetail = candidate;
          break;
        }
        setLoadingStage('fetching');
        setLoadingMessage('正在获取视频详情...');
        const detailResult = await fetchSourceDetail(
          candidate.source,
          candidate.id,
        );
        if (signal.aborted || detailResult.status === 'aborted') return;
        if (detailResult.status === 'resource-limited') {
          failInit('本站资源暂时受限，请稍后重试');
          return;
        }
        if (detailResult.status === 'offline') {
          failInit('网络已断开，请联网后重试');
          return;
        }
        if (detailResult.status === 'ok') {
          const merged = mergeSourceResult(detailResult.detail, candidate);
          sourcesInfo = mergeSourceBundle(sourcesInfo, merged);
          setAvailableSources(sourcesInfo);
          resolvedDetail = merged;
          break;
        }

        const failedKey = getSourceKey(candidate);
        failedDetailKeys.add(failedKey);
        reportDetailFailure(candidate.source, candidate.id);

        if (
          !readAutoSwitchSource() ||
          intent.attempts >= AUTO_SOURCE_SWITCH_MAX_ATTEMPTS
        ) {
          failInit('当前源加载失败');
          return;
        }
        const nextCandidate = orderedCandidates.find(
          (item) => !failedDetailKeys.has(getSourceKey(item)),
        );
        if (!nextCandidate) {
          failInit('当前源加载失败');
          return;
        }
        intent.attempts += 1;
        console.warn('当前源详情获取失败，自动切换其他源', {
          from: failedKey,
          to: getSourceKey(nextCandidate),
          reason: 'detail-failed',
        });
        candidate = nextCandidate;
      }
      if (!resolvedDetail) {
        failInit('当前源加载失败');
        return;
      }
      detailData = resolvedDetail;

      if (signal.aborted) return;
      if (replacingUnavailableSource) {
        const intent = consumeMatchingPlayIntent({
          source: requestedSource,
          id: requestedId,
          episodeCount: Number.MAX_SAFE_INTEGER,
        });
        if (!intent && startupPlayRecordsRequest) {
          await withAbortableTimeout(
            () => startupPlayRecordsRequest!,
            HISTORY_RESTORE_WAIT_TIMEOUT_MS,
            'History lookup timeout',
            signal,
          ).catch(() => undefined);
        }
        if (signal.aborted) return;
        const record =
          startupPlayRecords?.[
            generateStorageKey(requestedSource, requestedId)
          ];
        if (intent || record) {
          const episodeIndex = resolveTargetEpisodeIndex(
            detailData.episodes.length,
            intent?.episodeIndex ?? (record ? record.index - 1 : 0),
          );
          savePlayIntent({
            source: detailData.source,
            id: detailData.id,
            episodeIndex,
            resumeTime: 0,
          });
          setCurrentEpisodeIndex(episodeIndex);
        }
        onSourceUnavailable?.('原播放源已不可用，已切换到其他源');
      }
      await finalizePlaybackDetail(detailData);
    };

    initAll();

    return () => {
      window.removeEventListener(PLAYER_EXIT_EVENT, handlePlayerExit);
      abortController.abort();
    };
  }, []);
}
