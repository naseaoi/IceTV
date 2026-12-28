'use client';

import type Artplayer from 'artplayer';
import {
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import type {
  PlaybackRequestMode,
  SkipConfigState,
  VideoLoadingStage,
  VideoQualityInfo,
} from '@/features/play/hooks/usePlayPageState';
import {
  AUTO_SOURCE_SWITCH_MAX_ATTEMPTS,
  buildAutoSwitchSourceKey,
  createFailedMediaUrlMatcher,
  rankAutoSwitchCandidates,
  resolveKnownMediaUrl,
  selectAutoSwitchCandidates,
} from '@/features/play/lib/autoSourceSwitchPolicy';
import { carryOverDanmakuEpisodeMapping } from '@/features/play/lib/danmaku/episode-storage';
import { usesSiteDanmakuOnly } from '@/features/play/lib/danmaku/external-policy';
import { hasDetailContentChange } from '@/features/play/lib/detailContentChange';
import { saveDetailSnapshot } from '@/features/play/lib/detailSnapshot';
import { resolveEpisodeTargetIndex } from '@/features/play/lib/episodeMapping';
import {
  type SourceSwitchEpisodeAnchor,
  resolveActivePlayTime,
  resolveSourceSwitchEpisodeAnchor,
  resolveSourceSwitchResumeState,
} from '@/features/play/lib/episodeResumePolicy';
import { getHlsResourceRetryDelay } from '@/features/play/lib/hlsSourceFailure';
import { getVodStartupNow } from '@/features/play/lib/playerLoading';
import { replacePlayPageUrl } from '@/features/play/lib/playPageUrl';
import type { SourcePlaybackDisplay } from '@/features/play/lib/playTypes';
import type { ResumeMode } from '@/features/play/lib/resumePlayback';
import {
  type SourceProbeFailureKind,
  classifySourceProbeFailure,
} from '@/features/play/lib/sourceProbeRequestPolicy';
import {
  holdBackgroundSourceProbes,
  writeSourcePlaybackFailure,
} from '@/features/play/lib/sourceProbeStore';
import { peekSourceSelectionContext } from '@/features/play/lib/sourceSelectionContext';
import {
  type SourceSwitchCleanupTask,
  finalizeSourceSwitchCleanup,
  shouldFinalizeSourceSwitchCleanup,
} from '@/features/play/lib/sourceSwitchCleanup';
import { getVodRuntimeSourceUrl } from '@/features/play/lib/vodHlsRuntime';
import {
  type VodPlaybackIntent,
  canHandleVodPlaybackFailure,
  createVodPlaybackIntent,
  getVodSourceAttempt,
  reportVodPlaybackOutcome,
} from '@/features/play/lib/vodPlaybackIntent';
import { resolveVodStartupTimeouts } from '@/features/play/lib/vodSourcePlaybackPolicy';
import { deleteSkipConfig } from '@/lib/db.client';
import { toDisplayText } from '@/lib/display-text';
import {
  getContentEpisodeIndex,
  remapEpisodeIndexToDetail,
} from '@/lib/episode-groups';
import { isLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { readAutoSwitchSource } from '@/lib/local-preferences';
import { savePlayIntent } from '@/lib/play-intent';
import { getManagedVideo, runManagedVideoCleanup } from '@/lib/player-runtime';
import { getRuntimeConfig } from '@/lib/runtime-config';
import { mergeSourceBundle } from '@/lib/source-bundle';
import {
  readSourcePlaybackStats,
  recordSourceManualSelection,
} from '@/lib/source-playback-stats';
import type { SearchResult } from '@/lib/types';

const IS_DEVELOPMENT = process.env.NODE_ENV !== 'production';

function hasDisplayText(value?: string): boolean {
  const text = value?.trim();
  return !!text && text !== 'unknown';
}

function mergeSourceSwitchDetail(
  preferred: SearchResult,
  fallback?: SearchResult,
  previous?: SearchResult | null,
): SearchResult {
  return {
    ...fallback,
    ...preferred,
    title: hasDisplayText(preferred.title)
      ? preferred.title
      : hasDisplayText(fallback?.title)
        ? fallback!.title
        : previous?.title || '',
    poster: preferred.poster || fallback?.poster || previous?.poster || '',
    episodes:
      preferred.episodes && preferred.episodes.length > 0
        ? preferred.episodes
        : fallback?.episodes || [],
    episodes_titles:
      preferred.episodes_titles && preferred.episodes_titles.length > 0
        ? preferred.episodes_titles
        : fallback?.episodes_titles || [],
    source_name: preferred.source_name || fallback?.source_name || '',
    year: hasDisplayText(preferred.year)
      ? preferred.year
      : hasDisplayText(fallback?.year)
        ? fallback!.year
        : previous?.year || preferred.year || fallback?.year || '',
    class: preferred.class || fallback?.class || previous?.class,
    desc: preferred.desc || fallback?.desc || previous?.desc,
    type_name:
      preferred.type_name || fallback?.type_name || previous?.type_name,
    douban_id:
      preferred.douban_id || fallback?.douban_id || previous?.douban_id,
    related_sources:
      preferred.related_sources ||
      fallback?.related_sources ||
      previous?.related_sources,
  };
}

interface UseSourceSwitchOptions {
  cancelEpisodeResolve?: () => void;
  availableSources: SearchResult[];
  sourceSearchLoading: boolean;
  precomputedVideoInfo: ReadonlyMap<string, VideoQualityInfo>;
  currentEpisodeIndex: number;

  artPlayerRef: RefObject<Artplayer | null>;
  currentSourceRef: RefObject<string>;
  currentIdRef: RefObject<string>;
  detailRef: RefObject<SearchResult | null>;
  currentEpisodeIndexRef: RefObject<number>;
  skipConfigRef: RefObject<SkipConfigState>;
  resumeTimeRef: RefObject<number | null>;
  resumeModeRef: RefObject<ResumeMode>;
  stableCurrentTimeRef: RefObject<number>;
  clearTargetEpisodeProgressRef: RefObject<boolean>;
  sourceSwitchEpisodeAnchorRef: RefObject<SourceSwitchEpisodeAnchor | null>;
  playbackRequestModeRef: RefObject<PlaybackRequestMode>;
  playbackIntentRef: MutableRefObject<VodPlaybackIntent>;
  pendingSourceSwitchCleanupRef: RefObject<SourceSwitchCleanupTask | null>;
  sourceChangeRequestIdRef: RefObject<number>;
  videoUrlRef: RefObject<string>;

  setError: Dispatch<SetStateAction<string | null>>;
  setVideoUrl: Dispatch<SetStateAction<string>>;
  setVideoTitle: Dispatch<SetStateAction<string>>;
  setVideoYear: Dispatch<SetStateAction<string>>;
  setVideoCover: Dispatch<SetStateAction<string>>;
  setVideoDoubanId: Dispatch<SetStateAction<number>>;
  setCurrentSource: Dispatch<SetStateAction<string>>;
  setCurrentId: Dispatch<SetStateAction<string>>;
  setDetail: Dispatch<SetStateAction<SearchResult | null>>;
  setCurrentEpisodeIndex: Dispatch<SetStateAction<number>>;
  setAvailableSources: Dispatch<SetStateAction<SearchResult[]>>;
  setIsVideoLoading: Dispatch<SetStateAction<boolean>>;
  setVideoLoadingStage: Dispatch<SetStateAction<VideoLoadingStage>>;
  setVideoLoadingAttempt: Dispatch<SetStateAction<number>>;
  setPlaybackRetryNonce: Dispatch<SetStateAction<number>>;
  setRealtimeLoadSpeed: Dispatch<SetStateAction<string>>;
  setSourceSearchError: Dispatch<SetStateAction<string | null>>;

  registerSkipConfigMigration: (
    source: string,
    id: string,
    config: SkipConfigState,
  ) => Promise<boolean>;
  cleanupPlayer: () => void;
  // 自动换源的三个触发点都会调用，调用方负责只在本次加载尚未起播时计入失败
  onPlaybackStartFailed?: () => void;
  followerRef?: MutableRefObject<boolean>;
}

export function useSourceSwitch(options: UseSourceSwitchOptions) {
  const {
    availableSources,
    sourceSearchLoading,
    precomputedVideoInfo,
    currentEpisodeIndex,
    artPlayerRef,
    currentSourceRef,
    currentIdRef,
    detailRef,
    currentEpisodeIndexRef,
    skipConfigRef,
    resumeTimeRef,
    resumeModeRef,
    stableCurrentTimeRef,
    clearTargetEpisodeProgressRef,
    sourceSwitchEpisodeAnchorRef,
    playbackRequestModeRef,
    playbackIntentRef,
    pendingSourceSwitchCleanupRef,
    sourceChangeRequestIdRef,
    videoUrlRef,
    setError,
    setVideoUrl,
    setVideoTitle,
    setVideoYear,
    setVideoCover,
    setVideoDoubanId,
    setCurrentSource,
    setCurrentId,
    setDetail,
    setCurrentEpisodeIndex,
    setAvailableSources,
    setIsVideoLoading,
    setVideoLoadingStage,
    setVideoLoadingAttempt,
    setPlaybackRetryNonce,
    setRealtimeLoadSpeed,
    setSourceSearchError,
    cleanupPlayer,
    registerSkipConfigMigration,
    onPlaybackStartFailed,
    followerRef,
  } = options;

  const autoSwitchFailedKeysRef = useRef<Set<string>>(new Set());
  const autoSwitchFailedMediaUrlsRef = useRef<Set<string>>(new Set());
  const pendingAutoSwitchRef = useRef<{
    intent: VodPlaybackIntent;
    reason: string;
  } | null>(null);
  const tryAutoSwitchSourceRef = useRef<(reason: string) => boolean>(
    () => false,
  );
  // 从换源开始到提交新源为 true：旧源已停，期间的超时和失败回调属于被放弃的源，不能再触发换源或改动页面状态
  const sourceSwitchInFlightRef = useRef(false);
  // 无媒体运行时的资源暂缓进入可重试终态，阻断同意图迟到的超时/恢复失败回调。
  const resourceDeferredIntentRef = useRef<VodPlaybackIntent | null>(null);
  // 展示身份独立于已提交的业务身份；只由既有换源准备/结束分支更新。
  const [sourceSwitchTarget, setSourceSwitchTarget] =
    useState<SourcePlaybackDisplay | null>(null);
  // 进行中换源的详情请求；被新的换源取代或等待超过页面超时都要中止，否则加载层会一直停在切换中
  const clearSourceSwitchTarget = useCallback(() => {
    resourceDeferredIntentRef.current = null;
    setSourceSwitchTarget(null);
  }, []);
  const sourceDetailAbortRef = useRef<AbortController | null>(null);
  const sourceSwitchCleanupGenerationRef = useRef(0);
  // 拒绝换源后当前源要重新加载，重载会清掉播放器提示，留到重新起播后再显示
  const pendingPlaybackNoticeRef = useRef<string | null>(null);

  const cancelEpisodeResolve = options.cancelEpisodeResolve;
  const resetAutoSourceSwitch = useCallback(() => {
    cancelEpisodeResolve?.();
    sourceChangeRequestIdRef.current += 1;
    sourceDetailAbortRef.current?.abort();
    sourceDetailAbortRef.current = null;
    sourceSwitchInFlightRef.current = false;
    pendingAutoSwitchRef.current = null;
    resourceDeferredIntentRef.current = null;
    autoSwitchFailedKeysRef.current = new Set();
    autoSwitchFailedMediaUrlsRef.current = new Set();
    playbackIntentRef.current = createVodPlaybackIntent();
    pendingPlaybackNoticeRef.current = null;
    setSourceSwitchTarget(null);
  }, [sourceChangeRequestIdRef, cancelEpisodeResolve, playbackIntentRef]);

  useEffect(
    () => () => {
      sourceSwitchCleanupGenerationRef.current += 1;
      resetAutoSourceSwitch();
    },
    [resetAutoSourceSwitch],
  );

  const stopActiveHlsLoading = useCallback(() => {
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    if (!video) return;

    const managedVideo = getManagedVideo(video);
    try {
      // 连同本次加载的运行时一起释放，否则待执行的恢复重试或代理探测会在停止后重新拉流
      runManagedVideoCleanup(video);
      managedVideo.hls?.stopLoad?.();
      // 已缓冲的旧内容继续播放会照常触发 timeupdate/ended，驱动自动下一集和续播窗口判断
      video.pause();
    } catch (err) {
      console.warn('停止失败源加载失败:', err);
    }
    setRealtimeLoadSpeed('');
  }, [artPlayerRef, setRealtimeLoadSpeed]);

  const resolveCurrentPlayTime = useCallback(
    () =>
      resolveActivePlayTime({
        targetEpisodePending: clearTargetEpisodeProgressRef.current,
        playerCurrentTime: artPlayerRef.current?.currentTime || 0,
        pendingResumeTime: resumeTimeRef.current,
        stableCurrentTime: stableCurrentTimeRef.current,
      }),
    [
      artPlayerRef,
      resumeTimeRef,
      stableCurrentTimeRef,
      clearTargetEpisodeProgressRef,
    ],
  );

  // 按当前进度重新拉起同一地址；重试和拒绝换源共用
  const restartCurrentPlayback = useCallback(() => {
    if (resourceDeferredIntentRef.current) {
      resourceDeferredIntentRef.current = null;
      setSourceSwitchTarget(null);
    }
    const resumeTime = resolveCurrentPlayTime();
    if (resumeTime > 1) {
      resumeTimeRef.current = resumeTime;
      resumeModeRef.current = 'forced';
    }
    setError(null);
    setIsVideoLoading(true);
    setVideoLoadingAttempt((prev) => prev + 1);
    setPlaybackRetryNonce((prev) => prev + 1);
  }, [
    resolveCurrentPlayTime,
    resumeTimeRef,
    resumeModeRef,
    setError,
    setIsVideoLoading,
    setVideoLoadingAttempt,
    setPlaybackRetryNonce,
  ]);

  const showPendingPlaybackNotice = useCallback(() => {
    const notice = pendingPlaybackNoticeRef.current;
    pendingPlaybackNoticeRef.current = null;
    const player = artPlayerRef.current;
    if (!notice || !player) return;
    try {
      player.notice.show = toDisplayText(notice);
    } catch (err) {
      console.warn('显示换源拒绝提示失败:', err);
    }
  }, [artPlayerRef]);

  const handleSourceChange = useCallback(
    async (
      newSource: string,
      newId: string,
      newTitle: string,
      switchOptions?: { auto?: boolean },
    ) => {
      if (
        newSource === currentSourceRef.current &&
        newId === currentIdRef.current
      ) {
        return;
      }

      const targetSource = availableSources.find(
        (source) => source.source === newSource && source.id === newId,
      );
      if (!targetSource) {
        setError('未找到匹配结果');
        return;
      }
      const isAutoSwitch = switchOptions?.auto === true;
      if (!isAutoSwitch) {
        resetAutoSourceSwitch();
      }
      playbackRequestModeRef.current = isAutoSwitch
        ? 'auto-source'
        : 'manual-source';

      const intent = playbackIntentRef.current;
      const attempt = getVodSourceAttempt(intent, newSource, newId);
      attempt.startedAt = getVodStartupNow();
      cancelEpisodeResolve?.();
      const currentRequestId = ++sourceChangeRequestIdRef.current;
      const isCurrentRequest = () =>
        currentRequestId === sourceChangeRequestIdRef.current &&
        intent === playbackIntentRef.current;
      sourceSwitchInFlightRef.current = true;
      resourceDeferredIntentRef.current = null;
      setSourceSwitchTarget({
        source: newSource,
        id: newId,
        status: 'loading',
      });
      sourceDetailAbortRef.current?.abort();
      const detailAbortController = new AbortController();
      sourceDetailAbortRef.current = detailAbortController;
      pendingPlaybackNoticeRef.current = null;
      // 懒解析按请求号作废；旧源运行时不停掉的话，等新源详情期间它的失败会再次触发换源并覆盖本次选择
      stopActiveHlsLoading();
      const previousSource = currentSourceRef.current;
      const previousId = currentIdRef.current;
      const previousDetail = detailRef.current;
      const previousSkipConfig = { ...skipConfigRef.current };
      const currentPlayTime = resolveCurrentPlayTime();

      sourceSwitchCleanupGenerationRef.current += 1;
      pendingSourceSwitchCleanupRef.current = null;

      try {
        holdBackgroundSourceProbes();
        setVideoLoadingStage('sourceChanging');
        setIsVideoLoading(true);
        setVideoLoadingAttempt((prev) => prev + 1);
        setRealtimeLoadSpeed(
          isAutoSwitch ? '正在尝试其他源...' : '正在切换源站...',
        );
        setError(null);

        if (artPlayerRef.current) {
          try {
            artPlayerRef.current.pause();
            // Artplayer 的 pause() 会弹出「暂停」提示，程序性暂停不是用户操作
            artPlayerRef.current.notice.show = '';
          } catch (err) {
            console.warn('换源时暂停当前视频失败:', err);
          }
        }

        let newDetail = mergeSourceSwitchDetail(
          targetSource,
          targetSource,
          previousDetail,
        );

        const latestEpisodeIndex = Math.max(
          currentEpisodeIndex,
          currentEpisodeIndexRef.current,
        );
        const episodeAnchor = resolveSourceSwitchEpisodeAnchor({
          currentAnchor: sourceSwitchEpisodeAnchorRef.current,
          activeDetail: previousDetail,
          activeEpisodeIndex: latestEpisodeIndex,
        });
        const clearTargetEpisodeProgress =
          clearTargetEpisodeProgressRef.current;
        const resolveSwitchTarget = (detail: SearchResult) => {
          const resolved = resolveEpisodeTargetIndex(
            episodeAnchor.detail,
            episodeAnchor.episodeIndex,
            detail,
          );
          const inRange =
            !!detail.episodes && resolved.index < detail.episodes.length;
          const targetIndex = inRange ? resolved.index : 0;
          const preserveProgress = inRange && resolved.preserveProgress;
          return { targetIndex, preserveProgress };
        };
        // 普通源的候选与详情接口共用同一剧集解析，已能确认同一集时先起播，详情改为提交后后台刷新；
        // 懒解析源的搜索结果与详情的剧集结构可能不同，仍先等详情
        const candidateTarget = resolveSwitchTarget(newDetail);
        const commitBeforeDetail =
          candidateTarget.preserveProgress &&
          !isLazyEpisodeUrl(newDetail.episodes[candidateTarget.targetIndex]);

        let detailFailure: SourceProbeFailureKind = 'invalid';
        if (!commitBeforeDetail) {
          const config = getRuntimeConfig();
          const { idleMs } = resolveVodStartupTimeouts(
            newSource,
            config?.VOD_PAGE_TIMEOUT_SECONDS,
            config?.VOD_FRAGMENT_TIMEOUT_SECONDS,
          );
          // 详情只占一个无进展窗口，余下预算留给媒体和第二条线路。
          const detailTimer = setTimeout(
            () => detailAbortController.abort(),
            idleMs,
          );
          let resourceLimited = false;
          let rejectAborted: () => void = () => undefined;
          try {
            const fullDetail = await Promise.race([
              (async () => {
                const response = await fetch(
                  `/api/detail?source=${newSource}&id=${newId}`,
                  IS_DEVELOPMENT
                    ? {
                        cache: 'no-store',
                        signal: detailAbortController.signal,
                      }
                    : { signal: detailAbortController.signal },
                );
                resourceLimited =
                  getHlsResourceRetryDelay({ networkDetails: response }) !==
                  null;
                if (!response.ok)
                  detailFailure = classifySourceProbeFailure({
                    status: response.status,
                  });
                return response.ok
                  ? ((await response.json()) as SearchResult)
                  : null;
              })(),
              new Promise<never>((_resolve, reject) => {
                rejectAborted = () =>
                  reject(
                    new DOMException('Detail request aborted', 'AbortError'),
                  );
                detailAbortController.signal.addEventListener(
                  'abort',
                  rejectAborted,
                  { once: true },
                );
              }),
            ]);
            if (!isCurrentRequest()) return;
            if (resourceLimited) {
              resourceDeferredIntentRef.current = intent;
              setSourceSwitchTarget({
                source: newSource,
                id: newId,
                status: 'deferred',
              });
              setIsVideoLoading(false);
              setRealtimeLoadSpeed('');
              playbackRequestModeRef.current = 'initial';
              setError('本站资源暂时受限，请稍后重试');
              return;
            }
            if (fullDetail?.episodes?.length) {
              saveDetailSnapshot(newSource, newId, fullDetail);
              newDetail = mergeSourceSwitchDetail(
                fullDetail,
                targetSource,
                previousDetail,
              );
              setAvailableSources((prev) => mergeSourceBundle(prev, newDetail));
            }
          } catch (err) {
            detailFailure =
              (err as Error)?.name === 'AbortError'
                ? 'timeout'
                : classifySourceProbeFailure(err);
            if (isCurrentRequest() && (err as Error)?.name !== 'AbortError') {
              console.error('换源刷新详情失败:', err);
            }
          } finally {
            clearTimeout(detailTimer);
            detailAbortController.signal.removeEventListener(
              'abort',
              rejectAborted,
            );
          }
        }

        if (!isCurrentRequest()) return;
        if (!canHandleVodPlaybackFailure(intent, playbackIntentRef.current)) {
          // 离线期间候选尚未提交，撤回它的尝试名额。
          if (isAutoSwitch) {
            intent.attempts -= 1;
            autoSwitchFailedKeysRef.current.delete(
              buildAutoSwitchSourceKey(newSource, newId),
            );
          }
          setIsVideoLoading(false);
          setRealtimeLoadSpeed('');
          playbackRequestModeRef.current = 'initial';
          setSourceSwitchTarget({
            source: newSource,
            id: newId,
            status: 'deferred',
          });
          setError('网络已断开，请联网后重试');
          return;
        }

        const { targetIndex, preserveProgress } =
          resolveSwitchTarget(newDetail);
        // 详情明确不存在时，测速留下的旧剧集不能作为回退。
        const detailUnavailable =
          detailFailure === 'notFound' || !newDetail.episodes?.length;
        const rejectMissingEpisode =
          !preserveProgress &&
          (isAutoSwitch ||
            (!clearTargetEpisodeProgress &&
              getContentEpisodeIndex(
                episodeAnchor.detail,
                episodeAnchor.episodeIndex,
              ) > 0));

        if (detailUnavailable || rejectMissingEpisode) {
          setSourceSwitchTarget({
            source: newSource,
            id: newId,
            status: 'failed',
          });
          if (detailUnavailable)
            writeSourcePlaybackFailure(newSource, newId, detailFailure);
          if (detailUnavailable || isAutoSwitch) {
            reportVodPlaybackOutcome(intent, newSource, false, newId, {
              stage: 'detail',
              kind: detailUnavailable ? detailFailure : 'notFound',
            });
          }
          // 候选按搜索结果预筛过，拉到完整详情后仍缺目标集时换下一个，不能自动跳到别的集
          if (isAutoSwitch) {
            autoSwitchFailedKeysRef.current.add(
              buildAutoSwitchSourceKey(newSource, newId),
            );
            // 本次换源到此结束，放开进行中标记才能接着尝试下一个候选
            sourceSwitchInFlightRef.current = false;
            if (!tryAutoSwitchSourceRef.current('missing-episode')) {
              setIsVideoLoading(false);
              setRealtimeLoadSpeed('');
              playbackRequestModeRef.current = 'initial';
              setError('当前源加载失败');
            }
            return;
          }

          const notice = '该源没有当前这一集，已保留当前播放';
          if (artPlayerRef.current) {
            pendingPlaybackNoticeRef.current = notice;
          } else {
            setSourceSearchError(notice);
          }
          setVideoLoadingStage('initing');
          setRealtimeLoadSpeed('');
          playbackRequestModeRef.current = 'initial';
          // 换源开始时已停掉当前源，拒绝后按原进度重新拉起
          restartCurrentPlayback();
          return;
        }

        // 同一站点内切换版本不算对该源的偏好
        if (!isAutoSwitch && newSource !== previousSource) {
          recordSourceManualSelection(newSource);
        }
        sourceSwitchEpisodeAnchorRef.current = episodeAnchor;
        if (preserveProgress && !usesSiteDanmakuOnly(newDetail)) {
          carryOverDanmakuEpisodeMapping(
            [
              {
                source: previousSource,
                videoId: previousId,
                episodeIndex: latestEpisodeIndex,
              },
              ...(episodeAnchor.detail
                ? [
                    {
                      source: episodeAnchor.detail.source,
                      videoId: episodeAnchor.detail.id,
                      episodeIndex: episodeAnchor.episodeIndex,
                    },
                  ]
                : []),
            ],
            {
              source: newDetail.source,
              videoId: newDetail.id,
              episodeIndex: targetIndex,
            },
          );
        }
        setVideoUrl('');
        cleanupPlayer();

        const nextResumeState = resolveSourceSwitchResumeState({
          currentPlayTime,
          preserveProgress,
        });

        savePlayIntent({
          source: newDetail.source,
          id: newDetail.id,
          episodeIndex: targetIndex,
          resumeTime: nextResumeState.resumeTime,
        });

        resumeTimeRef.current = nextResumeState.resumeTime;
        resumeModeRef.current = nextResumeState.resumeMode;

        const nextYear = hasDisplayText(newDetail.year)
          ? newDetail.year
          : previousDetail?.year || '';
        const nextTitle =
          newDetail.title || newTitle || previousDetail?.title || '';
        setVideoTitle(nextTitle);
        setVideoYear(nextYear);
        setVideoCover(newDetail.poster);
        setVideoDoubanId(newDetail.douban_id || 0);
        // 登记时仍需读取旧源的写入队列，目标源的加载也必须看到迁移登记。
        if (
          previousSource &&
          previousId &&
          (previousSource !== newDetail.source || previousId !== newDetail.id)
        ) {
          pendingSourceSwitchCleanupRef.current = {
            previousSource,
            previousId,
            nextSource: newDetail.source,
            nextId: newDetail.id,
            skipConfigCleanupReady: registerSkipConfigMigration(
              newDetail.source,
              newDetail.id,
              previousSkipConfig,
            ),
            keepPreviousPlayRecord: clearTargetEpisodeProgress,
          };
        }
        setSourceSwitchTarget(null);
        setCurrentSource(newDetail.source);
        setCurrentId(newDetail.id);
        setDetail(newDetail);
        currentEpisodeIndexRef.current = targetIndex;
        setCurrentEpisodeIndex(targetIndex);
        // 刷新和分享要落到新源；init 只在挂载时读一次地址参数，替换地址不会重新搜索起播
        replacePlayPageUrl(newDetail);
        setRealtimeLoadSpeed('正在加载新源...');
        // 换源等待期间页面超时被压下，新源从这里重新计时
        setVideoLoadingAttempt((prev) => prev + 1);

        if (commitBeforeDetail) {
          const committedDetail = newDetail;
          void (async () => {
            try {
              const response = await fetch(
                `/api/detail?source=${newSource}&id=${newId}`,
                IS_DEVELOPMENT
                  ? { cache: 'no-store', signal: detailAbortController.signal }
                  : { signal: detailAbortController.signal },
              );
              const fresh = response.ok
                ? ((await response.json()) as SearchResult)
                : null;
              if (
                !fresh?.episodes?.length ||
                !isCurrentRequest() ||
                currentSourceRef.current !== newSource ||
                currentIdRef.current !== newId
              )
                return;
              saveDetailSnapshot(newSource, newId, fresh);
              const refreshed = mergeSourceSwitchDetail(
                fresh,
                targetSource,
                previousDetail,
              );
              const episodeIndex = currentEpisodeIndexRef.current;
              // 分组源靠前分组新增剧集后绝对索引会后移，须按分组身份换算
              const remappedIndex = remapEpisodeIndexToDetail(
                committedDetail,
                refreshed,
                episodeIndex,
              );
              // 新详情缺当前集时保留已提交的候选，由播放失败路径兜底，不在起播中途跳集
              if (remappedIndex >= refreshed.episodes.length) return;
              if (
                !hasDetailContentChange(committedDetail, refreshed) &&
                committedDetail.episodes[episodeIndex] ===
                  refreshed.episodes[remappedIndex]
              )
                return;
              currentEpisodeIndexRef.current = remappedIndex;
              setCurrentEpisodeIndex(remappedIndex);
              setDetail((prev) =>
                prev && prev.source === newSource && prev.id === newId
                  ? refreshed
                  : prev,
              );
              setAvailableSources((prev) => mergeSourceBundle(prev, refreshed));
            } catch (err) {
              if ((err as Error)?.name !== 'AbortError') {
                console.warn('换源后台刷新详情失败:', err);
              }
            }
          })();
        }
      } catch (err) {
        if (!isCurrentRequest()) {
          return;
        }
        pendingSourceSwitchCleanupRef.current = null;
        if (
          (err as Error)?.name !== 'AbortError' &&
          canHandleVodPlaybackFailure(intent, playbackIntentRef.current)
        ) {
          const kind = classifySourceProbeFailure(err);
          writeSourcePlaybackFailure(newSource, newId, kind);
          reportVodPlaybackOutcome(intent, newSource, false, newId, {
            stage: 'media',
            kind,
          });
          setSourceSwitchTarget({
            source: newSource,
            id: newId,
            status: 'failed',
          });
        } else {
          setSourceSwitchTarget({
            source: newSource,
            id: newId,
            status: 'deferred',
          });
        }
        setIsVideoLoading(false);
        setRealtimeLoadSpeed('');
        playbackRequestModeRef.current = 'initial';
        setError(err instanceof Error ? err.message : '换源失败');
      } finally {
        if (isCurrentRequest()) {
          sourceSwitchInFlightRef.current = false;
        }
      }
    },
    [
      cancelEpisodeResolve,
      availableSources,
      currentEpisodeIndex,
      artPlayerRef,
      currentSourceRef,
      currentIdRef,
      detailRef,
      currentEpisodeIndexRef,
      skipConfigRef,
      resumeTimeRef,
      resumeModeRef,
      clearTargetEpisodeProgressRef,
      sourceSwitchEpisodeAnchorRef,
      playbackRequestModeRef,
      playbackIntentRef,
      pendingSourceSwitchCleanupRef,
      sourceChangeRequestIdRef,
      setError,
      setVideoUrl,
      setVideoTitle,
      setVideoYear,
      setVideoCover,
      setVideoDoubanId,
      setCurrentSource,
      setCurrentId,
      setDetail,
      setCurrentEpisodeIndex,
      setAvailableSources,
      setIsVideoLoading,
      setVideoLoadingStage,
      setVideoLoadingAttempt,
      setRealtimeLoadSpeed,
      setSourceSearchError,
      cleanupPlayer,
      registerSkipConfigMigration,
      resetAutoSourceSwitch,
      stopActiveHlsLoading,
      restartCurrentPlayback,
      resolveCurrentPlayTime,
    ],
  );

  const tryAutoSwitchSource = useCallback(
    (reason: string): boolean => {
      if (
        !canHandleVodPlaybackFailure(
          playbackIntentRef.current,
          playbackIntentRef.current,
        )
      )
        return false;
      if (sourceSwitchInFlightRef.current) return true;
      // 跟随观影室时只能播放房主的源，换源会让时间轴对不上
      if (followerRef?.current || !readAutoSwitchSource()) return false;
      const curSource = currentSourceRef.current;
      const curId = currentIdRef.current;
      if (!curSource || !curId) return false;

      const failedKeys = autoSwitchFailedKeysRef.current;
      failedKeys.add(buildAutoSwitchSourceKey(curSource, curId));
      const failedMediaUrl =
        detailRef.current?.episodes?.[currentEpisodeIndexRef.current];
      if (failedMediaUrl) {
        autoSwitchFailedMediaUrlsRef.current.add(
          resolveKnownMediaUrl(curSource, failedMediaUrl),
        );
      }
      if (
        playbackIntentRef.current.attempts >= AUTO_SOURCE_SWITCH_MAX_ATTEMPTS
      ) {
        return false;
      }

      const episodeAnchor = resolveSourceSwitchEpisodeAnchor({
        currentAnchor: sourceSwitchEpisodeAnchorRef.current,
        activeDetail: detailRef.current,
        activeEpisodeIndex: Math.max(
          currentEpisodeIndex,
          currentEpisodeIndexRef.current,
        ),
      });
      const [target] = rankAutoSwitchCandidates(
        selectAutoSwitchCandidates({
          availableSources,
          excludedKeys: failedKeys,
          referenceDetail: episodeAnchor.detail,
          referenceEpisodeIndex: episodeAnchor.episodeIndex,
        }),
        precomputedVideoInfo,
        readSourcePlaybackStats(),
        Date.now(),
        peekSourceSelectionContext(),
        createFailedMediaUrlMatcher(
          autoSwitchFailedMediaUrlsRef.current,
          episodeAnchor.detail,
          episodeAnchor.episodeIndex,
        ),
      );
      if (!target) {
        if (!sourceSearchLoading) return false;
        // 搜索尚未结束，暂时没有候选不等于源已耗尽；等待仍属于当前意图，不占尝试名额。
        if (!pendingAutoSwitchRef.current) {
          pendingAutoSwitchRef.current = {
            intent: playbackIntentRef.current,
            reason,
          };
          stopActiveHlsLoading();
          setError(null);
          setVideoLoadingStage('sourceChanging');
          setIsVideoLoading(true);
        }
        return true;
      }

      pendingAutoSwitchRef.current = null;
      const targetKey = buildAutoSwitchSourceKey(target.source, target.id);
      // 发起即记为已尝试，换源完成前即使再次触发也不会重复选中同一目标
      failedKeys.add(targetKey);
      playbackIntentRef.current.attempts += 1;
      console.warn('当前源播放失败，自动切换其他源', {
        from: buildAutoSwitchSourceKey(curSource, curId),
        to: targetKey,
        reason,
      });
      void handleSourceChange(target.source, target.id, target.title, {
        auto: true,
      });
      return true;
    },
    [
      availableSources,
      precomputedVideoInfo,
      currentEpisodeIndex,
      currentSourceRef,
      currentIdRef,
      detailRef,
      currentEpisodeIndexRef,
      sourceSwitchEpisodeAnchorRef,
      playbackIntentRef,
      handleSourceChange,
      sourceSearchLoading,
      stopActiveHlsLoading,
      setError,
      setVideoLoadingStage,
      setIsVideoLoading,
      followerRef,
    ],
  );

  useEffect(() => {
    tryAutoSwitchSourceRef.current = tryAutoSwitchSource;
    const pending = pendingAutoSwitchRef.current;
    if (!pending) return;
    if (pending.intent !== playbackIntentRef.current) {
      pendingAutoSwitchRef.current = null;
      return;
    }
    if (tryAutoSwitchSource(pending.reason)) return;

    pendingAutoSwitchRef.current = null;
    setIsVideoLoading(false);
    setRealtimeLoadSpeed('');
    playbackRequestModeRef.current = 'initial';
    setError('当前源加载失败');
  }, [
    tryAutoSwitchSource,
    playbackIntentRef,
    playbackRequestModeRef,
    setIsVideoLoading,
    setRealtimeLoadSpeed,
    setError,
  ]);

  // 以下入口会被播放器实例和长生命周期 effect 捕获，经 ref 调用保持引用稳定
  const handleLoadingTimeout = useCallback(
    (intent = playbackIntentRef.current): boolean => {
      if (!canHandleVodPlaybackFailure(intent, playbackIntentRef.current)) {
        if (intent === playbackIntentRef.current) stopActiveHlsLoading();
        return false;
      }
      if (resourceDeferredIntentRef.current === intent) return true;
      if (pendingAutoSwitchRef.current) return true;
      // 换源等待详情期间的页面超时即详情请求超时：中止请求，按详情获取失败继续换源，提交新源时重新计时
      if (sourceSwitchInFlightRef.current) {
        sourceDetailAbortRef.current?.abort();
        return true;
      }
      if (!currentSourceRef.current || !currentIdRef.current) return false;

      const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
      const activeVideoUrl = videoUrlRef.current;
      // 懒解析换集会先清空 videoUrl，此时播放器上挂的仍是上一集的运行时，回退代理会重载上一集并把它的进度带进新集
      if (
        video &&
        activeVideoUrl &&
        getVodRuntimeSourceUrl(video) === activeVideoUrl &&
        getManagedVideo(video).__icetvSwitchToServerProxy?.(
          'page-loading-timeout',
        )
      ) {
        return true;
      }
      onPlaybackStartFailed?.();
      writeSourcePlaybackFailure(
        currentSourceRef.current,
        currentIdRef.current,
        'timeout',
      );
      reportVodPlaybackOutcome(
        intent,
        currentSourceRef.current,
        false,
        currentIdRef.current,
        { stage: 'media', kind: 'timeout' },
      );
      if (tryAutoSwitchSourceRef.current('loading-timeout')) {
        return true;
      }

      stopActiveHlsLoading();
      setRealtimeLoadSpeed('当前源加载超时');
      return false;
    },
    [
      artPlayerRef,
      currentSourceRef,
      currentIdRef,
      videoUrlRef,
      playbackIntentRef,
      stopActiveHlsLoading,
      setRealtimeLoadSpeed,
      onPlaybackStartFailed,
    ],
  );

  const handlePlaybackRecoveryExhausted = useCallback(
    (
      reason: string,
      failureKind: SourceProbeFailureKind = 'unknown',
      intent: VodPlaybackIntent = playbackIntentRef.current,
    ) => {
      if (!canHandleVodPlaybackFailure(intent, playbackIntentRef.current))
        return false;
      if (resourceDeferredIntentRef.current === intent) return true;
      if (sourceSwitchInFlightRef.current || pendingAutoSwitchRef.current)
        return true;
      onPlaybackStartFailed?.();
      reportVodPlaybackOutcome(
        intent,
        currentSourceRef.current,
        false,
        currentIdRef.current,
        { stage: 'media', kind: failureKind },
      );
      if (tryAutoSwitchSourceRef.current(reason)) return true;
      return false;
    },
    [onPlaybackStartFailed, currentSourceRef, currentIdRef, playbackIntentRef],
  );

  const handlePlaybackResourceDeferred = useCallback(
    (intent = playbackIntentRef.current): boolean => {
      // 暂缓不是失败；当前意图即使离线也要完成清理，旧意图或其他流程已接管时才忽略。
      if (
        intent !== playbackIntentRef.current ||
        sourceSwitchInFlightRef.current ||
        pendingAutoSwitchRef.current
      )
        return true;
      resourceDeferredIntentRef.current = intent;
      stopActiveHlsLoading();
      setSourceSwitchTarget({
        source: currentSourceRef.current,
        id: currentIdRef.current,
        status: 'deferred',
      });
      setIsVideoLoading(false);
      playbackRequestModeRef.current = 'initial';
      setError('服务器繁忙，请稍后重试');
      return true;
    },
    [
      playbackIntentRef,
      stopActiveHlsLoading,
      currentSourceRef,
      currentIdRef,
      setIsVideoLoading,
      playbackRequestModeRef,
      setError,
    ],
  );

  const handleEpisodeUrlResolveFailed = useCallback(
    (intent = playbackIntentRef.current, error?: unknown) => {
      if (!canHandleVodPlaybackFailure(intent, playbackIntentRef.current))
        return;
      if (resourceDeferredIntentRef.current === intent) return;
      if (sourceSwitchInFlightRef.current || pendingAutoSwitchRef.current)
        return;
      if (
        (error as { resourceLimited?: boolean } | undefined)?.resourceLimited
      ) {
        handlePlaybackResourceDeferred(intent);
        return;
      }
      onPlaybackStartFailed?.();
      const failureKind =
        error === undefined ? 'invalid' : classifySourceProbeFailure(error);
      writeSourcePlaybackFailure(
        currentSourceRef.current,
        currentIdRef.current,
        failureKind,
      );
      reportVodPlaybackOutcome(
        intent,
        currentSourceRef.current,
        false,
        currentIdRef.current,
        { stage: 'detail', kind: failureKind },
      );
      if (tryAutoSwitchSourceRef.current('episode-url-resolve-failed')) {
        return;
      }
      stopActiveHlsLoading();
      setRealtimeLoadSpeed('播放地址解析失败');
    },
    [
      stopActiveHlsLoading,
      setRealtimeLoadSpeed,
      handlePlaybackResourceDeferred,
      onPlaybackStartFailed,
      currentSourceRef,
      currentIdRef,
      playbackIntentRef,
    ],
  );

  const finalizePendingSourceSwitchCleanup = useCallback(
    async (activeSource: string, activeId: string) => {
      const task = pendingSourceSwitchCleanupRef.current;
      if (
        activeSource !== currentSourceRef.current ||
        activeId !== currentIdRef.current ||
        !shouldFinalizeSourceSwitchCleanup(task, activeSource, activeId)
      ) {
        return;
      }

      pendingSourceSwitchCleanupRef.current = null;

      // 跳过配置按源与视频保存，同源切集不能使已开始的清理失效。
      const generation = sourceSwitchCleanupGenerationRef.current;
      await finalizeSourceSwitchCleanup(task, {
        deleteSkipConfig,
        isCurrentSource: () =>
          generation === sourceSwitchCleanupGenerationRef.current &&
          activeSource === currentSourceRef.current &&
          activeId === currentIdRef.current,
      });
    },
    [pendingSourceSwitchCleanupRef, currentSourceRef, currentIdRef],
  );

  return {
    sourceSwitchTarget,
    clearSourceSwitchTarget,
    handleSourceChange,
    handleLoadingTimeout,
    handlePlaybackRecoveryExhausted,
    handlePlaybackResourceDeferred,
    handleEpisodeUrlResolveFailed,
    resetAutoSourceSwitch,
    playbackIntentRef,
    finalizePendingSourceSwitchCleanup,
    stopActiveHlsLoading,
    restartCurrentPlayback,
    showPendingPlaybackNotice,
  };
}
