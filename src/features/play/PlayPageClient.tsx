'use client';

import type Artplayer from 'artplayer';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import AuthenticatedRoute from '@/components/AuthenticatedRoute';
import { RotateFullscreenHint } from '@/components/RotateFullscreenHint';
import {
  type CompletionTarget,
  CompletionCard,
} from '@/features/play/components/CompletionCard';
import { PlayMainContent } from '@/features/play/components/PlayMainContent';
import PlayPageLoading from '@/features/play/components/PlayPageLoading';
import { PlayErrorView } from '@/features/play/components/PlayStateViews';
import type { CurrentSourceVideoInfo } from '@/features/play/hooks/artPlayerTypes';
import { useArtPlayer } from '@/features/play/hooks/useArtPlayer';
import { useAuthRecovery } from '@/features/play/hooks/useAuthRecovery';
import { useDanmakuPreference } from '@/features/play/hooks/useDanmakuPreference';
import { useDanmakuWarmup } from '@/features/play/hooks/useDanmakuWarmup';
import { useEpisodeProgress } from '@/features/play/hooks/useEpisodeProgress';
import { useEpisodeSwitch } from '@/features/play/hooks/useEpisodeSwitch';
import { usePlayFavorite } from '@/features/play/hooks/usePlayFavorite';
import { updateVideoUrl, usePlayInit } from '@/features/play/hooks/usePlayInit';
import { usePlayMediaSession } from '@/features/play/hooks/usePlayMediaSession';
import { usePlayPageState } from '@/features/play/hooks/usePlayPageState';
import { usePlayProgress } from '@/features/play/hooks/usePlayProgress';
import {
  type PlayerFullscreenMode,
  useRotationFullscreen,
} from '@/features/play/hooks/useRotationFullscreen';
import { useSkipConfig } from '@/features/play/hooks/useSkipConfig';
import { useSourcePlaybackStatsRecorder } from '@/features/play/hooks/useSourcePlaybackStatsRecorder';
import { useSourceSwitch } from '@/features/play/hooks/useSourceSwitch';
import { useVodDownload } from '@/features/play/hooks/useVodDownload';
import { releasePlayerKeepingPosition } from '@/features/play/lib/artPlayerSettings';
import {
  applyDanmakuHeatmapVisibility,
  emitUserDanmaku,
  ensureDanmakuLoaded,
  getDanmakuPluginApi,
  preloadDanmakuPluginIfEnabled,
  reloadDanmaku,
} from '@/features/play/lib/danmaku/attach';
import { buildDanmakuLoadContext } from '@/features/play/lib/danmaku/context';
import { ExternalDanmakuContext } from '@/features/play/lib/danmaku/external-context';
import { usesSiteDanmakuOnly } from '@/features/play/lib/danmaku/external-policy';
import { getEpisodeProgressView } from '@/features/play/lib/episodeProgress';
import { fragmentMemoryCache } from '@/features/play/lib/fragmentMemoryCache';
import {
  peekResolvedLazyEpisodeUrl,
  resolveLazyEpisodeUrl,
} from '@/features/play/lib/lazyEpisode';
import { cancelNextEpisodePreload } from '@/features/play/lib/nextEpisodePreload';
import {
  getNextPlaybackEpisode,
  getPreviousPlaybackEpisode,
} from '@/features/play/lib/playbackStartPolicy';
import { getVodStartupNow } from '@/features/play/lib/playerLoading';
import { clearMatchingPlaybackCheckpoint } from '@/features/play/lib/playProgressRestore';
import { hasStartupSource } from '@/features/play/lib/playStartup';
import { clearPreloadedPlaylist } from '@/features/play/lib/preloadedPlaylist';
import {
  holdBackgroundSourceProbes,
  releaseBackgroundSourceProbes,
  writePlayerInfo,
} from '@/features/play/lib/sourceProbeStore';
import { shouldFinalizeSourceSwitchCleanup } from '@/features/play/lib/sourceSwitchCleanup';
import { getVodRuntimeSourceUrl } from '@/features/play/lib/vodHlsRuntime';
import {
  type VodPlaybackIntent,
  getVodSourceAttempt,
  reportVodPlaybackOutcome,
} from '@/features/play/lib/vodPlaybackIntent';
import { usePlaybackStatsReporter } from '@/features/playback-stats/hooks/usePlaybackStatsReporter';
import { PartyInviteCard } from '@/features/watch-party/components/PartyInviteCard';
import { PartyJoinErrorView } from '@/features/watch-party/components/PartyJoinErrorView';
import { PartyPlayerLayer } from '@/features/watch-party/components/PartyPlayerLayer';
import {
  type PartyPageEntry,
  WatchPartyProvider,
} from '@/features/watch-party/components/WatchPartyProvider';
import { usePartyState } from '@/features/watch-party/hooks/party-context';
import { usePartyInvite } from '@/features/watch-party/hooks/usePartyInvite';
import { usePartyPlayback } from '@/features/watch-party/hooks/usePartyPlayback';
import { useWatchingChannel } from '@/features/watch-party/hooks/useWatchingChannel';
import { useBackNavigation } from '@/hooks/useBackNavigation';
import { usePlayerKeyboard } from '@/hooks/usePlayerKeyboard';
import { deduplicatePlayRecords, generateStorageKey } from '@/lib/db.client';
import { toDisplayText } from '@/lib/display-text';
import {
  getDisplayEpisodeCount,
  getEpisodeDisplayNumber,
} from '@/lib/episode-groups';
import { isLazyEpisodeUrl } from '@/lib/lazy-episodes';
import {
  readBlockAdEnabled,
  readPartyBubbleEnabled,
  writePartyBubbleEnabled,
} from '@/lib/local-preferences';
import { PLAYER_EXIT_EVENT } from '@/lib/navigation-return';
import {
  destroyManagedHls,
  preloadPlayerModules,
  runManagedVideoCleanup,
} from '@/lib/player-runtime';
import { destroyArtPlayer } from '@/lib/player-utils';
import { preloadProxyModes } from '@/lib/proxy-modes';
import { mergeSourceBundle } from '@/lib/source-bundle';
import { showToast } from '@/lib/toast';
import { SearchResult } from '@/lib/types';

function AuthenticatedPlayPageClient({
  initialDanmakuEnabled,
  partyEntry,
}: {
  initialDanmakuEnabled: boolean | null;
  partyEntry: PartyPageEntry;
}) {
  const searchParams = useSearchParams();
  const goBack = useBackNavigation('/');

  useEffect(() => {
    preloadProxyModes();
    preloadPlayerModules();
    preloadDanmakuPluginIfEnabled();
  }, []);

  const currentPathname = usePathname();
  // 房主换源后地址栏要到新详情落定才更新，挂载目标以房间为准
  const pathname = partyEntry?.pathname ?? currentPathname;
  const state = usePlayPageState(searchParams, pathname, partyEntry?.blockAd);
  const {
    loading,
    setLoading,
    loadingStage,
    setLoadingStage,
    loadingMessage,
    setLoadingMessage,
    error,
    setError,
    detail,
    setDetail,
    favorited,
    setFavorited,
    skipConfig,
    setSkipConfig,
    skipConfigRef,
    lastSkipCheckRef,
    blockAdEnabled,
    setBlockAdEnabled,
    blockAdEnabledRef,
    autoPlayNextEnabled,
    setAutoPlayNextEnabled,
    autoPlayNextEnabledRef,
    videoTitle,
    setVideoTitle,
    videoYear,
    setVideoYear,
    videoCover,
    setVideoCover,
    videoDoubanId,
    setVideoDoubanId,
    currentSource,
    setCurrentSource,
    currentId,
    setCurrentId,
    searchTitle,
    searchType,
    needPreferRef,
    setNeedPrefer,
    currentEpisodeIndex,
    setCurrentEpisodeIndex,
    currentSourceRef,
    currentIdRef,
    videoTitleRef,
    videoYearRef,
    detailRef,
    currentEpisodeIndexRef,
    videoUrl,
    setVideoUrl,
    resumeTimeRef,
    resumeModeRef,
    allowAutoResumeRef,
    stableCurrentTimeRef,
    lastVolumeRef,
    lastPlaybackRateRef,
    availableSources,
    setAvailableSources,
    sourceSearchLoading,
    setSourceSearchLoading,
    sourceSearchError,
    setSourceSearchError,
    sourceChangeRequestIdRef,
    pendingSourceSwitchCleanupRef,
    sourceSwitchEpisodeAnchorRef,
    playbackRequestModeRef,
    playbackIntentRef: pagePlaybackIntentRef,
    optimizationEnabled,
    precomputedVideoInfo,
    setPrecomputedVideoInfo,
    sourceRecommendation,
    setSourceRecommendation,
    clearTargetEpisodeProgressRef,
    isEpisodeSelectorCollapsed,
    setIsEpisodeSelectorCollapsed,
    isVideoLoading,
    setIsVideoLoading,
    setIsPlaying,
    videoLoadingStage,
    setVideoLoadingStage,
    videoLoadingAttempt,
    setVideoLoadingAttempt,
    playbackRetryNonce,
    setPlaybackRetryNonce,
    realtimeLoadSpeed,
    setRealtimeLoadSpeed,
    saveIntervalRef,
    lastSaveTimeRef,
    playProgressSaveStateRef,
    historyRestoreGateRef,
    artPlayerRef,
    artRef,
    wakeLockRef,
  } = state;

  useLayoutEffect(() => {
    holdBackgroundSourceProbes();
    return releaseBackgroundSourceProbes;
  }, []);

  useLayoutEffect(() => {
    if (error) releaseBackgroundSourceProbes();
  }, [error]);

  const {
    enabled: danmakuEnabled,
    enabledRef: danmakuEnabledRef,
    onEnabledChange: onDanmakuEnabledChange,
  } = useDanmakuPreference(initialDanmakuEnabled);
  useDanmakuWarmup({
    enabledRef: danmakuEnabledRef,
    title: videoTitle || searchTitle,
    externalDanmakuEnabled: !!detail && !usesSiteDanmakuOnly(detail),
  });

  const handleToggleDanmaku = useCallback(() => {
    const player = artPlayerRef.current;
    const nextEnabled = !danmakuEnabledRef.current;
    const api = getDanmakuPluginApi(player);
    if (api) {
      if (nextEnabled) {
        api.show();
      } else {
        api.hide();
      }
      if (player?.template?.$player) {
        player.template.$player.dataset.danmukuVisible = String(nextEnabled);
      }
      return;
    }
    onDanmakuEnabledChange(nextEnabled);
  }, [artPlayerRef, danmakuEnabledRef, onDanmakuEnabledChange]);

  const handleSendDanmaku = useCallback(
    (text: string) => emitUserDanmaku(artPlayerRef.current, text),
    [artPlayerRef],
  );

  const totalEpisodes = detail?.episodes?.length || 0;
  // 缩址后仍保留入口类型，搜索、历史恢复与媒体加载共用同一遮罩。
  const [startupHasSource] = useState(() =>
    hasStartupSource(searchParams, pathname),
  );
  const dismissSourceRecommendation = useCallback(() => {
    setSourceRecommendation(null);
  }, [setSourceRecommendation]);

  const [artPlayer, setArtPlayer] = useState<Artplayer | null>(null);
  const [fullscreenMode, setFullscreenMode] =
    useState<PlayerFullscreenMode>('none');
  const toggleFullscreenIntent = useCallback(() => {
    setFullscreenMode((prev) => (prev === 'none' ? 'manual' : 'none'));
  }, []);
  const clearFullscreenIntent = useCallback(() => {
    setFullscreenMode('none');
  }, []);
  useRotationFullscreen({
    artPlayerRef,
    mode: fullscreenMode,
    loading: loading || isVideoLoading,
    onEnter: () => setFullscreenMode('auto'),
    onExit: clearFullscreenIntent,
  });

  const cleanupPlayer = useCallback(() => {
    const player = artPlayerRef.current;
    artPlayerRef.current = null;
    setArtPlayer(null);
    if (player) {
      try {
        if (player.video) {
          runManagedVideoCleanup(player.video);
          player.video.pause();
          player.video.removeAttribute('src');
          player.video.load();
          destroyManagedHls(player.video);
        }
        destroyArtPlayer(player);
      } catch (err) {
        console.warn('清理播放器资源时出错:', err);
      }
    }
  }, [artPlayerRef]);

  const { handleSkipConfigChange, registerSkipConfigMigration } = useSkipConfig(
    {
      currentSource,
      currentId,
      currentSourceRef,
      currentIdRef,
      skipConfigRef,
      artPlayerRef,
      setSkipConfig,
    },
  );

  useEffect(() => {
    if (!isVideoLoading && videoLoadingStage !== 'initing') {
      setVideoLoadingStage('initing');
    }
  }, [isVideoLoading, videoLoadingStage, setVideoLoadingStage]);

  const playbackStartedSourceRef = useRef<Pick<
    SearchResult,
    'source' | 'id'
  > | null>(null);

  const sourceUnavailableNoticeRef = useRef<string | null>(null);
  const handleSourceUnavailable = useCallback((message: string) => {
    sourceUnavailableNoticeRef.current = message;
  }, []);

  usePlayInit({
    onSourceUnavailable: handleSourceUnavailable,
    playbackIntentRef: pagePlaybackIntentRef,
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
  });

  const {
    followerRef,
    changeEpisodeRef: changePartyEpisodeRef,
    resolveStart: resolvePartyStart,
    isProgressHeld,
    samplePlayback,
    sampleOwnPosition,
  } = usePartyPlayback({
    artPlayerRef,
    artPlayer,
    detailRef,
    detail,
    currentSource,
    currentId,
    currentEpisodeIndex,
    currentEpisodeIndexRef,
    videoTitleRef,
    videoYearRef,
    resumeTimeRef,
    resumeModeRef,
    clearTargetEpisodeProgressRef,
    lastPlaybackRateRef,
    blockAdEnabled,
    loading,
    isVideoLoading,
    // 房内去广告跟随房主，退出后换回成员自己的设置
    onLeave: () => {
      const preferred = readBlockAdEnabled();
      if (preferred === blockAdEnabled) return;
      releasePlayerKeepingPosition({
        artPlayerRef,
        resumeTimeRef,
        resumeModeRef,
        stableCurrentTimeRef,
        clearTargetEpisodeProgressRef,
      });
      setBlockAdEnabled(preferred);
    },
  });

  const resetAutoSourceSwitchRef = useRef<(() => void) | null>(null);
  const handleRestoreEpisodeChange = useCallback(() => {
    setIsVideoLoading(true);
    resetAutoSourceSwitchRef.current?.();
  }, [setIsVideoLoading]);

  const {
    episodeEntries,
    getEpisodeEntry,
    mergeEpisodeProgress: mergeLocalEpisodeProgress,
    acceptPlayRecord: acceptEpisodeProgressRecord,
    ensureLoaded: ensureEpisodeProgressLoaded,
  } = useEpisodeProgress({ currentSource, currentId, videoTitle, detail });
  const episodeProgress = useMemo(
    () =>
      episodeEntries.map((entry) => getEpisodeProgressView(entry, skipConfig)),
    [episodeEntries, skipConfig],
  );

  const {
    startStateRef,
    resolveStartDuration,
    cancelPlaybackStart,
    saveCurrentPlayProgress: doSaveCurrentProgress,
    savePlaybackCheckpoint: doSaveCheckpoint,
    requestWakeLock,
    releaseWakeLock,
  } = usePlayProgress({
    artPlayerRef,
    currentSourceRef,
    currentIdRef,
    videoTitleRef,
    detailRef,
    currentEpisodeIndexRef,
    resumeTimeRef,
    resumeModeRef,
    allowAutoResumeRef,
    stableCurrentTimeRef,
    clearTargetEpisodeProgressRef,
    saveStateRef: playProgressSaveStateRef,
    lastSaveTimeRef,
    saveIntervalRef,
    wakeLockRef,
    historyRestoreGateRef,
    searchTitle,
    currentSource,
    currentId,
    currentEpisodeIndex,
    detail,
    setCurrentEpisodeIndex,
    onRestoreEpisodeChange: handleRestoreEpisodeChange,
    autoPlayNextEnabledRef,
    skipConfigRef,
    getEpisodeEntry,
    onPlayRecordLoaded: acceptEpisodeProgressRecord,
    resolveExternalStart: resolvePartyStart,
    isProgressHeld,
    cleanupPlayer,
  });

  const partyInvite = usePartyInvite({
    workKey: `${videoTitle}\n${videoYear}`,
    sampleOwnPosition,
    saveProgress: () => doSaveCurrentProgress(true),
    artPlayerRef,
  });
  const {
    viewerCount,
    updateViewerCount,
    startPlaybackStatsSession,
    reportPlaybackStats,
    handlePlaybackStatsEvent,
  } = usePlaybackStatsReporter({
    artPlayerRef,
    currentSourceRef,
    currentIdRef,
    videoTitleRef,
    detailRef,
    currentEpisodeIndexRef,
    stableCurrentTimeRef,
    partyRoomId: usePartyState((state) => state.roomId),
    acceptsPartyInvite: partyInvite.acceptsInvite,
    readMutedPartyHosts: partyInvite.readMutedHosts,
    onPartyInvite: partyInvite.receive,
  });
  useWatchingChannel({
    enabled: !loading && Boolean(detail),
    title: videoTitle || detail?.title || '',
    year: detail?.year || videoYear || '',
    source: detail?.source || currentSource,
    accept: partyInvite.inviteEnabled,
    mutedHosts: partyInvite.mutedHosts,
    onViewers: updateViewerCount,
    onInvite: partyInvite.receive,
  });

  const { handleEpisodeChange, handlePreviousEpisode, handleNextEpisode } =
    useEpisodeSwitch({
      artPlayerRef,
      detailRef,
      currentEpisodeIndexRef,
      resumeTimeRef,
      resumeModeRef,
      stableCurrentTimeRef,
      clearTargetEpisodeProgressRef,
      sourceSwitchEpisodeAnchorRef,
      playbackRequestModeRef,
      doSaveCurrentProgress,
      getEpisodeEntry,
      skipConfigRef,
      setError,
      setIsVideoLoading,
      setVideoLoadingStage,
      setVideoLoadingAttempt,
      setRealtimeLoadSpeed,
      setCurrentEpisodeIndex,
    });

  const displayEpisodeCount = detail
    ? getDisplayEpisodeCount(detail)
    : totalEpisodes;
  const currentEpisodeDisplayNumber = getEpisodeDisplayNumber(
    detail?.episode_groups,
    currentEpisodeIndex,
    totalEpisodes,
  );

  const download = useVodDownload({
    videoUrl,
    sourceKey: currentSource,
    fileBaseName:
      displayEpisodeCount > 1
        ? `${videoTitle} ${
            detail?.episodes_titles?.[currentEpisodeIndex] ||
            `第${currentEpisodeDisplayNumber}集`
          }`
        : videoTitle,
  });

  const { handleToggleFavorite, favoriteStatus } = usePlayFavorite({
    currentSource,
    currentId,
    searchTitle,
    videoTitleRef,
    detailRef,
    currentSourceRef,
    currentIdRef,
    favorited,
    setFavorited,
  });

  const [completionTarget, setCompletionTarget] =
    useState<CompletionTarget | null>(null);
  // 自动弹出在同源页面内只检查一次；主动打开也占用自动弹出的资格。
  const completionCheckedRef = useRef(new Set<string>());
  const completionPromptedRef = useRef(new Set<string>());
  const getPendingCompletionTarget = useCallback(
    (manual = false) => {
      const source = currentSourceRef.current;
      const id = currentIdRef.current;
      if (!source || !id) return;
      // 连载中看完最新一集只是追平，不算完结；与收藏库「看过」判定一致，状态未知时照常弹出
      if (detailRef.current?.series_status === 'ongoing') return;
      const key = `${source}+${id}`;
      if (!manual && completionCheckedRef.current.has(key)) return;
      return { source, id, doubanId: videoDoubanId, manual };
    },
    [currentIdRef, currentSourceRef, detailRef, videoDoubanId],
  );
  const handleLastEpisodeNearEnd = useCallback(() => {
    const target = getPendingCompletionTarget();
    if (!target) return false;
    const key = `${target.source}+${target.id}`;
    if (completionPromptedRef.current.has(key)) return false;
    completionPromptedRef.current.add(key);
    return true;
  }, [getPendingCompletionTarget]);
  const handleLastEpisodeEnded = useCallback(
    (manual = false) => {
      const target = getPendingCompletionTarget(manual);
      if (!target) return;
      completionCheckedRef.current.add(`${target.source}+${target.id}`);
      setCompletionTarget(target);
    },
    [getPendingCompletionTarget],
  );
  const prepareCompletionCard = useCallback(() => {
    const player = artPlayerRef.current;
    if (player) {
      // 卡片挂在 body 上，全屏时会被播放器盖住
      if (player.fullscreen) player.fullscreen = false;
      if (player.fullscreenWeb) player.fullscreenWeb = false;
    }
  }, [artPlayerRef]);
  const closeCompletion = useCallback(() => setCompletionTarget(null), []);

  const [openSourcesRequest, setOpenSourcesRequest] = useState(0);
  const openSourcesPanel = useCallback(() => {
    const player = artPlayerRef.current;
    if (player) {
      // 换源面板在播放器外，全屏时看不到
      if (player.fullscreen) player.fullscreen = false;
      if (player.fullscreenWeb) player.fullscreenWeb = false;
    }
    setIsEpisodeSelectorCollapsed(false);
    setOpenSourcesRequest((value) => value + 1);
  }, [artPlayerRef, setIsEpisodeSelectorCollapsed]);

  const {
    authRecoveryVisible,
    authRecoveryReasonMessage,
    dismissAuthRecovery,
    handleReloginAndRecover,
  } = useAuthRecovery({
    doSaveCheckpoint,
    setIsVideoLoading,
    setRealtimeLoadSpeed,
  });

  const { recordPlaybackStarted, recordPlaybackFailed } =
    useSourcePlaybackStatsRecorder({
      sourceKey: currentSource,
      videoId: currentId,
      episodeIndex: currentEpisodeIndex,
      videoUrl,
    });

  const handlePlaybackStartFailed = useCallback(() => {
    releaseBackgroundSourceProbes();
    recordPlaybackFailed();
  }, [recordPlaybackFailed]);

  const videoUrlRef = useRef(videoUrl);

  useEffect(() => {
    videoUrlRef.current = videoUrl;
  }, [videoUrl]);

  const episodeResolveControllerRef = useRef<AbortController | null>(null);
  const cancelEpisodeResolve = useCallback(() => {
    episodeResolveControllerRef.current?.abort();
  }, []);

  const {
    sourceSwitchTarget,
    clearSourceSwitchTarget,
    handleSourceChange: changeSource,
    handleLoadingTimeout,
    handlePlaybackRecoveryExhausted,
    handlePlaybackResourceDeferred,
    handleEpisodeUrlResolveFailed,
    resetAutoSourceSwitch: resetSourceSwitchIntent,
    playbackIntentRef,
    finalizePendingSourceSwitchCleanup,
    stopActiveHlsLoading,
    restartCurrentPlayback,
    showPendingPlaybackNotice,
  } = useSourceSwitch({
    cancelEpisodeResolve,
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
    playbackIntentRef: pagePlaybackIntentRef,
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
    onPlaybackStartFailed: handlePlaybackStartFailed,
    followerRef,
  });

  const handleSourceChange = useCallback<typeof changeSource>(
    async (...args) => {
      if (followerRef.current) {
        showToast('观影室内由房主换源');
        return;
      }
      await changeSource(...args);
    },
    [changeSource, followerRef],
  );

  const deduplicatedPlayRecordKeysRef = useRef(new Set<string>());
  useEffect(() => {
    const saveState = playProgressSaveStateRef.current;
    const onSaved = (source: string, id: string) => {
      const isCurrent = () =>
        saveState.onSaved === onSaved &&
        source === currentSourceRef.current &&
        id === currentIdRef.current;
      if (!isCurrent()) return;
      const task = pendingSourceSwitchCleanupRef.current;
      const switched = shouldFinalizeSourceSwitchCleanup(task, source, id);
      const keepKey = generateStorageKey(source, id);
      const deduplicatedKeys = deduplicatedPlayRecordKeysRef.current;
      if (switched || !deduplicatedKeys.has(keepKey)) {
        deduplicatedKeys.add(keepKey);
        const preserveKey =
          switched && task.keepPreviousPlayRecord
            ? generateStorageKey(task.previousSource, task.previousId)
            : undefined;
        // 旧源记录仅由服务端去重事务合并并删除，失败时保留原记录。
        void deduplicatePlayRecords(keepKey, preserveKey, isCurrent)
          .then((merged) => {
            if (merged && isCurrent()) mergeLocalEpisodeProgress(merged);
          })
          .catch((error) => {
            console.error('播放记录去重失败', error);
          });
      }
      return finalizePendingSourceSwitchCleanup(source, id);
    };
    saveState.onSaved = onSaved;
    saveState.onEpisodeProgress = (entry) => mergeLocalEpisodeProgress([entry]);
    return () => {
      saveState.onSaved = undefined;
      saveState.onEpisodeProgress = undefined;
    };
  }, [
    currentIdRef,
    currentSourceRef,
    finalizePendingSourceSwitchCleanup,
    mergeLocalEpisodeProgress,
    pendingSourceSwitchCleanupRef,
    playProgressSaveStateRef,
  ]);

  const resetAutoSourceSwitch = useCallback(() => {
    cancelPlaybackStart();
    holdBackgroundSourceProbes();
    resetSourceSwitchIntent();
  }, [cancelPlaybackStart, resetSourceSwitchIntent]);
  resetAutoSourceSwitchRef.current = resetAutoSourceSwitch;
  useEffect(() => {
    window.addEventListener(PLAYER_EXIT_EVENT, resetAutoSourceSwitch);
    return () => {
      window.removeEventListener(PLAYER_EXIT_EVENT, resetAutoSourceSwitch);
    };
  }, [resetAutoSourceSwitch]);

  // 选集中实际更新了集索引才开启新意图；同集和边界导航保留仍在运行的播放器。
  changePartyEpisodeRef.current = (index) => {
    handleEpisodeChange(index);
    resetAutoSourceSwitch();
  };
  const rejectFollowerEpisodeChange = useCallback(() => {
    if (!followerRef.current) return false;
    showToast('观影室内由房主选集');
    return true;
  }, [followerRef]);
  const handleEpisodeChangeRequest = useCallback(
    (episodeNumber: number) => {
      if (loading || rejectFollowerEpisodeChange()) return;
      const previousIndex = currentEpisodeIndexRef.current;
      if (episodeNumber === previousIndex && startStateRef.current.parked) {
        void artPlayerRef.current?.play();
        return;
      }
      handleEpisodeChange(episodeNumber);
      if (currentEpisodeIndexRef.current !== previousIndex)
        resetAutoSourceSwitch();
    },
    [
      loading,
      handleEpisodeChange,
      resetAutoSourceSwitch,
      currentEpisodeIndexRef,
      startStateRef,
      artPlayerRef,
      rejectFollowerEpisodeChange,
    ],
  );
  const handlePreviousEpisodeRequest = useCallback(() => {
    if (loading || rejectFollowerEpisodeChange()) return;
    const previousIndex = currentEpisodeIndexRef.current;
    handlePreviousEpisode();
    if (currentEpisodeIndexRef.current !== previousIndex)
      resetAutoSourceSwitch();
  }, [
    loading,
    handlePreviousEpisode,
    resetAutoSourceSwitch,
    currentEpisodeIndexRef,
    rejectFollowerEpisodeChange,
  ]);
  const handleNextEpisodeRequest = useCallback(() => {
    if (loading || rejectFollowerEpisodeChange()) return;
    const previousIndex = currentEpisodeIndexRef.current;
    handleNextEpisode();
    if (currentEpisodeIndexRef.current !== previousIndex)
      resetAutoSourceSwitch();
  }, [
    loading,
    handleNextEpisode,
    resetAutoSourceSwitch,
    currentEpisodeIndexRef,
    rejectFollowerEpisodeChange,
  ]);

  usePlayMediaSession({
    artPlayerRef,
    videoTitle,
    episodeLabel:
      !loading && displayEpisodeCount > 1
        ? detail?.episodes_titles?.[currentEpisodeIndex] ||
          `第 ${currentEpisodeDisplayNumber} 集`
        : null,
    videoCover: videoCover || detail?.poster || '',
    hasPreviousEpisode:
      !loading &&
      getPreviousPlaybackEpisode(detail, currentEpisodeIndex) !== null,
    hasNextEpisode:
      !loading && getNextPlaybackEpisode(detail, currentEpisodeIndex) !== null,
    onPreviousEpisode: handlePreviousEpisodeRequest,
    onNextEpisode: handleNextEpisodeRequest,
  });

  const inParty = usePartyState((state) => state.status === 'joined');
  const [partyChatOpen, setPartyChatOpen] = useState(false);
  const [openPartyChatRequest, setOpenPartyChatRequest] = useState(0);
  const [partyBubblesEnabled, setPartyBubblesEnabled] = useState(
    readPartyBubbleEnabled,
  );
  const handleTogglePartyBubbles = useCallback(() => {
    const next = !partyBubblesEnabled;
    writePartyBubbleEnabled(next);
    setPartyBubblesEnabled(next);
  }, [partyBubblesEnabled]);
  const openPartyChat = inParty
    ? () => {
        const player = artPlayerRef.current;
        const inOverlayMode = Boolean(
          player?.fullscreen ||
          player?.fullscreenWeb ||
          artRef.current?.closest('[data-immersive="true"]'),
        );
        if (inOverlayMode) {
          setPartyChatOpen(true);
          return;
        }
        setIsEpisodeSelectorCollapsed(false);
        setOpenPartyChatRequest((value) => value + 1);
      }
    : undefined;
  usePlayerKeyboard({
    artPlayerRef,
    episodeHandlers: {
      detailRef,
      currentEpisodeIndexRef,
      handlePreviousEpisode: handlePreviousEpisodeRequest,
      handleNextEpisode: handleNextEpisodeRequest,
    },
    onToggleFallbackFullscreen: toggleFullscreenIntent,
    onOpenPartyChat: openPartyChat,
  });

  const lastResolvedLazyEpisodeRef = useRef<{
    source: string;
    lazyUrl: string;
    url: string;
  } | null>(null);
  const lazyRefreshAttemptsRef = useRef(
    new WeakMap<VodPlaybackIntent, Set<string>>(),
  );

  useEffect(() => {
    // 起播放行前不派生地址：历史恢复可能还要改集，提前派生会让播放器和逐集解析先按当前集白跑一遍
    if (loading) return;

    const episodes = detail?.episodes || [];
    const targetUrl =
      currentEpisodeIndex < episodes.length
        ? episodes[currentEpisodeIndex] || ''
        : '';
    const currentVideoUrl = videoUrlRef.current;

    if (!targetUrl || !isLazyEpisodeUrl(targetUrl)) {
      updateVideoUrl(detail, currentEpisodeIndex, currentVideoUrl, setVideoUrl);
      return;
    }

    const source = detail?.source || '';

    const lastResolved = lastResolvedLazyEpisodeRef.current;
    if (
      currentVideoUrl &&
      lastResolved?.source === source &&
      lastResolved.lazyUrl === targetUrl &&
      lastResolved.url === currentVideoUrl
    ) {
      return;
    }

    const cachedUrl = peekResolvedLazyEpisodeUrl(source, targetUrl);
    if (cachedUrl) {
      lastResolvedLazyEpisodeRef.current = {
        source,
        lazyUrl: targetUrl,
        url: cachedUrl,
      };
      if (cachedUrl !== currentVideoUrl) {
        setVideoUrl(cachedUrl);
      }
      return;
    }

    let cancelled = false;
    const resolveController = new AbortController();
    episodeResolveControllerRef.current = resolveController;
    // 换源开始即作废本次解析，新源的地址由提交后的详情重新触发
    const intent = playbackIntentRef?.current;
    if (intent) {
      const attempt = getVodSourceAttempt(intent, source, detail?.id || '');
      attempt.startedAt ??= getVodStartupNow();
    }
    const sourceChangeRequestId = sourceChangeRequestIdRef.current;
    const isStale = () =>
      cancelled ||
      resolveController.signal.aborted ||
      sourceChangeRequestId !== sourceChangeRequestIdRef.current;
    // 清空地址前停掉上一集的运行时，否则等待解析期间它的超时回退和恢复逻辑仍会作用到新集
    stopActiveHlsLoading();
    setVideoUrl('');
    resolveLazyEpisodeUrl(source, targetUrl, {
      signal: resolveController.signal,
    })
      .then((resolvedUrl) => {
        if (isStale()) return;
        lastResolvedLazyEpisodeRef.current = {
          source,
          lazyUrl: targetUrl,
          url: resolvedUrl,
        };
        setVideoUrl(resolvedUrl);
      })
      .catch((error) => {
        if (
          isStale() ||
          error?.name === 'AbortError' ||
          navigator.onLine === false
        )
          return;
        handleEpisodeUrlResolveFailed(intent, error);
      });

    return () => {
      cancelled = true;
      resolveController.abort();
    };
  }, [
    currentEpisodeIndex,
    detail,
    handleEpisodeUrlResolveFailed,
    playbackIntentRef,
    loading,
    playbackRetryNonce,
    setVideoUrl,
    sourceChangeRequestIdRef,
    stopActiveHlsLoading,
  ]);

  const handlePlaybackUrlForbidden = useCallback(
    (url: string, runtimeSignal: AbortSignal) => {
      const resolved = lastResolvedLazyEpisodeRef.current;
      const currentDetail = detailRef.current;
      const intent = playbackIntentRef?.current;
      if (
        !resolved ||
        !intent ||
        resolved.url !== url ||
        videoUrlRef.current !== url ||
        currentDetail?.source !== resolved.source ||
        currentDetail.episodes[currentEpisodeIndexRef.current] !==
          resolved.lazyUrl
      )
        return;

      const attempts =
        lazyRefreshAttemptsRef.current.get(intent) ?? new Set<string>();
      const key = JSON.stringify([resolved.source, resolved.lazyUrl]);
      if (attempts.has(key)) return;
      attempts.add(key);
      lazyRefreshAttemptsRef.current.set(intent, attempts);

      const requestId = sourceChangeRequestIdRef.current;
      const controller = new AbortController();
      episodeResolveControllerRef.current = controller;
      const abort = () => controller.abort();
      runtimeSignal.addEventListener('abort', abort, { once: true });
      const isStale = () =>
        controller.signal.aborted ||
        playbackIntentRef.current !== intent ||
        sourceChangeRequestIdRef.current !== requestId ||
        videoUrlRef.current !== url ||
        detailRef.current?.source !== resolved.source ||
        detailRef.current?.id !== currentDetail.id ||
        detailRef.current?.episodes[currentEpisodeIndexRef.current] !==
          resolved.lazyUrl;

      return resolveLazyEpisodeUrl(resolved.source, resolved.lazyUrl, {
        forceRefresh: true,
        signal: controller.signal,
      })
        .then(
          (freshUrl) => {
            if (isStale()) return true;
            lastResolvedLazyEpisodeRef.current = { ...resolved, url: freshUrl };
            // 源站可能返回同一个地址；重试代次仍须推进，才能重新加载清单。
            setVideoUrl(freshUrl);
            restartCurrentPlayback();
            return true;
          },
          (error: unknown) => {
            if (isStale()) return true;
            if (
              (error as { resourceLimited?: boolean } | undefined)
                ?.resourceLimited
            )
              return 'deferred' as const;
            return false;
          },
        )
        .finally(() => {
          runtimeSignal.removeEventListener('abort', abort);
          if (episodeResolveControllerRef.current === controller)
            episodeResolveControllerRef.current = null;
        });
    },
    [
      currentEpisodeIndexRef,
      detailRef,
      playbackIntentRef,
      restartCurrentPlayback,
      setVideoUrl,
      sourceChangeRequestIdRef,
    ],
  );

  const handleSourceDetailFetched = useCallback(
    (updated: SearchResult) => {
      setAvailableSources((prev) => mergeSourceBundle(prev, updated));
    },
    [setAvailableSources],
  );

  const handleAddSources = useCallback(
    (newSources: SearchResult[]) => {
      setAvailableSources((prev) => {
        const existingKeys = new Set(prev.map((s) => `${s.source}-${s.id}`));
        const unique = newSources.filter((s) => {
          const key = `${s.source}-${s.id}`;
          if (existingKeys.has(key)) return false;
          existingKeys.add(key);
          return true;
        });
        return unique.length > 0 ? [...prev, ...unique] : prev;
      });
    },
    [setAvailableSources],
  );

  const getCurrentDanmakuContext = useCallback(() => {
    return buildDanmakuLoadContext({
      detail: detailRef.current,
      source: currentSourceRef.current,
      videoId: currentIdRef.current,
      episodeIndex: currentEpisodeIndexRef.current,
      fallbackTitle: videoTitleRef.current || '',
      year: videoYearRef.current || '',
    });
  }, [
    currentSourceRef,
    currentIdRef,
    currentEpisodeIndexRef,
    detailRef,
    videoTitleRef,
    videoYearRef,
  ]);

  const handleDanmakuEnable = useCallback(() => {
    void ensureDanmakuLoaded(
      artPlayerRef.current,
      getCurrentDanmakuContext(),
      danmakuEnabledRef,
    );
  }, [artPlayerRef, danmakuEnabledRef, getCurrentDanmakuContext]);

  const handleDanmakuReload = useCallback(
    (options?: { refreshData?: boolean }) => {
      return reloadDanmaku(
        artPlayerRef.current,
        getCurrentDanmakuContext(),
        danmakuEnabledRef,
        {
          forcePluginReload: true,
          refreshData: options?.refreshData !== false,
        },
      );
    },
    [artPlayerRef, danmakuEnabledRef, getCurrentDanmakuContext],
  );

  const handleDanmakuHeatmapChange = useCallback(
    (enabled: boolean) => {
      applyDanmakuHeatmapVisibility(
        artPlayerRef.current,
        danmakuEnabledRef.current,
        enabled,
      );
    },
    [artPlayerRef, danmakuEnabledRef],
  );

  useArtPlayer({
    startStateRef,
    resolveStartDuration,
    artRef,
    artPlayerRef,
    videoUrl,
    videoCover,
    videoTitle,
    loading,
    isVideoLoading,
    playbackRetryNonce,
    detail,
    currentEpisodeIndex,
    totalEpisodes,
    blockAdEnabled,
    blockAdEnabledRef,
    autoPlayNextEnabled,
    autoPlayNextEnabledRef,
    setAutoPlayNextEnabled,
    skipConfigRef,
    resumeTimeRef,
    resumeModeRef,
    allowAutoResumeRef,
    stableCurrentTimeRef,
    clearTargetEpisodeProgressRef,
    playbackRequestModeRef,
    lastVolumeRef,
    lastPlaybackRateRef,
    lastSkipCheckRef,
    lastSaveTimeRef,
    detailRef,
    currentEpisodeIndexRef,
    wakeLockRef,
    setError,
    setIsVideoLoading,
    setIsPlaying,
    setRealtimeLoadSpeed,
    setBlockAdEnabled,
    handleNextEpisode: handleNextEpisodeRequest,
    handleSkipConfigChange,
    saveCurrentPlayProgress: doSaveCurrentProgress,
    reportPlaybackStats,
    startPlaybackStatsSession,
    handlePlaybackStatsEvent,
    requestWakeLock,
    releaseWakeLock,
    cleanupPlayer,
    danmakuEnabledRef,
    onDanmakuEnabledChange,
    onDanmakuEnable: handleDanmakuEnable,
    playbackIntentRef,
    onSourceProxyFallbackStarted: useCallback(() => {
      setVideoLoadingAttempt((prev) => prev + 1);
    }, [setVideoLoadingAttempt]),
    onPlaybackRecoveryExhausted: handlePlaybackRecoveryExhausted,
    onPlaybackResourceDeferred: handlePlaybackResourceDeferred,
    onPlaybackUrlForbidden: handlePlaybackUrlForbidden,
    onLastEpisodeNearEnd: handleLastEpisodeNearEnd,
    onLastEpisodeEnded: handleLastEpisodeEnded,
    onToggleFallbackFullscreen: toggleFullscreenIntent,
    followerRef,
    onPlayerReady: setArtPlayer,
    onPlaybackStarted: useCallback(() => {
      ensureEpisodeProgressLoaded();
      const activeSource = currentSourceRef.current;
      const activeId = currentIdRef.current;
      if (!activeSource || !activeId) {
        return;
      }

      // 只把当前地址的起播记为该源成功并登记为已起播：运行时已释放或登记的是别的地址时，起播来自被放弃的旧地址
      const activeVideo = artPlayerRef.current?.video;
      const activeVideoUrl = videoUrlRef.current;
      if (
        activeVideoUrl &&
        activeVideo &&
        getVodRuntimeSourceUrl(activeVideo) === activeVideoUrl
      ) {
        playbackStartedSourceRef.current = {
          source: activeSource,
          id: activeId,
        };
        clearSourceSwitchTarget();
        releaseBackgroundSourceProbes();
        recordPlaybackStarted();
        // 跟随观影室时个人恢复点仍要留给退出后使用
        if (!isProgressHeld())
          clearMatchingPlaybackCheckpoint(currentSourceRef, currentIdRef);
        if (playbackIntentRef)
          reportVodPlaybackOutcome(
            playbackIntentRef.current,
            activeSource,
            true,
            activeId,
          );
      }
      sourceSwitchEpisodeAnchorRef.current = null;
      clearTargetEpisodeProgressRef.current = false;
      showPendingPlaybackNotice();
      const unavailableNotice = sourceUnavailableNoticeRef.current;
      sourceUnavailableNoticeRef.current = null;
      if (unavailableNotice && artPlayerRef.current) {
        artPlayerRef.current.notice.show = toDisplayText(unavailableNotice);
      }
    }, [
      ensureEpisodeProgressLoaded,
      clearSourceSwitchTarget,
      recordPlaybackStarted,
      playbackIntentRef,
      showPendingPlaybackNotice,
      artPlayerRef,
      currentSourceRef,
      currentIdRef,
      videoUrlRef,
      playbackStartedSourceRef,
      sourceSwitchEpisodeAnchorRef,
      clearTargetEpisodeProgressRef,
      isProgressHeld,
    ]),
    onCurrentSourceVideoInfo: useCallback(
      (
        info: CurrentSourceVideoInfo,
        context?: { source: string; id: string; videoUrl: string },
      ) => {
        const src = context?.source || currentSourceRef.current;
        const id = context?.id || currentIdRef.current;
        if (!src || !id) return;
        const key = `${src}-${id}`;
        const merged = writePlayerInfo(key, info);
        setPrecomputedVideoInfo((prev) => {
          const next = new Map(prev);
          next.set(key, merged);
          return next;
        });
      },
      [currentSourceRef, currentIdRef, setPrecomputedVideoInfo],
    ),
  });

  useEffect(() => {
    return () => {
      reportPlaybackStats(true);
      doSaveCheckpoint();
      void doSaveCurrentProgress();
    };
  }, [reportPlaybackStats, doSaveCheckpoint, doSaveCurrentProgress]);

  // 下一集预载和分片缓存是模块级单例，页面内换集、换源和播放器重建都要沿用，只在离开播放页时释放
  useEffect(() => {
    return () => {
      cancelNextEpisodePreload();
      fragmentMemoryCache.clear();
      clearPreloadedPlaylist();
    };
  }, []);

  const handleRetryPlayback = useCallback(() => {
    resetAutoSourceSwitch();
    playbackRequestModeRef.current = 'episode';
    setVideoLoadingStage('episodeChanging');
    setRealtimeLoadSpeed('正在切换剧集...');
    restartCurrentPlayback();
  }, [
    resetAutoSourceSwitch,
    playbackRequestModeRef,
    setVideoLoadingStage,
    setRealtimeLoadSpeed,
    restartCurrentPlayback,
  ]);

  const renderMainContent = (playbackError: string | null) => (
    <ExternalDanmakuContext.Provider value={!usesSiteDanmakuOnly(detail)}>
      <PlayMainContent
        videoTitle={videoTitle}
        totalEpisodes={totalEpisodes}
        detail={detail}
        portraitHint={state.portraitHint}
        detailLoading={loading && !detail}
        currentEpisodeIndex={loading ? -1 : currentEpisodeIndex}
        episodeProgress={episodeProgress}
        isEpisodeSelectorCollapsed={isEpisodeSelectorCollapsed}
        setIsEpisodeSelectorCollapsed={setIsEpisodeSelectorCollapsed}
        artRef={artRef}
        artPlayerRef={artPlayerRef}
        artPlayer={artPlayer}
        fullscreenIntent={fullscreenMode === 'manual'}
        rotationFullscreen={fullscreenMode === 'auto'}
        onClearFullscreenIntent={clearFullscreenIntent}
        danmakuEnabled={Boolean(danmakuEnabled)}
        onToggleDanmaku={handleToggleDanmaku}
        onSendDanmaku={handleSendDanmaku}
        isVideoLoading={loading || isVideoLoading}
        startupMessage={
          loading && !startupHasSource
            ? loadingStage === 'ready'
              ? '正在准备播放...'
              : loadingMessage
            : undefined
        }
        videoLoadingStage={videoLoadingStage}
        videoLoadingAttempt={videoLoadingAttempt}
        realtimeLoadSpeed={realtimeLoadSpeed}
        authRecoveryVisible={authRecoveryVisible}
        authRecoveryReasonMessage={authRecoveryReasonMessage}
        onReloginAndRecover={handleReloginAndRecover}
        onDismissAuthRecovery={dismissAuthRecovery}
        onEpisodeChange={handleEpisodeChangeRequest}
        onRetryPlayback={handleRetryPlayback}
        onOpenSources={openSourcesPanel}
        openSourcesRequest={openSourcesRequest}
        onSourceChange={handleSourceChange}
        currentSource={currentSource}
        currentId={currentId}
        sourceSwitchTarget={sourceSwitchTarget}
        searchTitle={searchTitle}
        availableSources={availableSources}
        sourceSearchLoading={sourceSearchLoading}
        sourceSearchError={sourceSearchError}
        precomputedVideoInfo={precomputedVideoInfo}
        sourceRecommendation={sourceRecommendation}
        onDismissSourceRecommendation={dismissSourceRecommendation}
        videoYear={videoYear}
        viewerCount={viewerCount}
        favorited={favorited}
        onToggleFavorite={handleToggleFavorite}
        download={download}
        favoriteStatus={favoriteStatus}
        videoCover={videoCover}
        videoDoubanId={videoDoubanId}
        onSourceDetailFetched={handleSourceDetailFetched}
        onAddSources={handleAddSources}
        onDanmakuReload={handleDanmakuReload}
        onDanmakuHeatmapChange={handleDanmakuHeatmapChange}
        onLoadingTimeout={handleLoadingTimeout}
        playbackIntentRef={playbackIntentRef}
        playbackError={playbackError}
        samplePlayback={samplePlayback}
        onTogglePartyChat={
          inParty ? () => setPartyChatOpen((open) => !open) : undefined
        }
        openPartyChatRequest={openPartyChatRequest}
        partyChatViewing={partyChatOpen || partyBubblesEnabled}
      />
      <PartyPlayerLayer
        artPlayer={artPlayer}
        chatOpen={partyChatOpen}
        onChatOpenChange={setPartyChatOpen}
        bubblesEnabled={partyBubblesEnabled}
        onToggleBubbles={handleTogglePartyBubbles}
      >
        {partyInvite.offer && (
          <PartyInviteCard
            offer={partyInvite.offer}
            showEpisode={displayEpisodeCount > 1}
            joining={partyInvite.joining}
            onAccept={partyInvite.accept}
            onDismiss={partyInvite.ignore}
            onOptOut={partyInvite.optOut}
          />
        )}
      </PartyPlayerLayer>
      <RotateFullscreenHint
        fullscreen={fullscreenMode !== 'none'}
        artPlayerRef={artPlayerRef}
      />
      <CompletionCard
        target={completionTarget}
        favorited={favorited}
        onAddFavorite={handleToggleFavorite}
        onBeforeOpen={prepareCompletionCard}
        onClose={closeCompletion}
      />
    </ExternalDanmakuContext.Provider>
  );

  if (loading) return renderMainContent(null);

  if (error) {
    if (detail?.episodes?.length) {
      return renderMainContent(error);
    }
    return (
      <PlayErrorView
        error={error}
        onBack={goBack}
        onRetry={() => window.location.reload()}
      />
    );
  }

  return renderMainContent(null);
}

export function PlayPageClient({
  initialDanmakuEnabled = null,
}: {
  initialDanmakuEnabled?: boolean | null;
} = {}) {
  return (
    <AuthenticatedRoute
      activePath='/play'
      contentMode='player'
      message='请先登录后再播放内容。'
    >
      <WatchPartyProvider
        renderJoining={() => <PlayPageLoading />}
        renderJoinError={(failure, actions) => (
          <PartyJoinErrorView failure={failure} {...actions} />
        )}
      >
        {(partyEntry) => (
          <AuthenticatedPlayPageClient
            initialDanmakuEnabled={initialDanmakuEnabled}
            partyEntry={partyEntry}
          />
        )}
      </WatchPartyProvider>
    </AuthenticatedRoute>
  );
}
