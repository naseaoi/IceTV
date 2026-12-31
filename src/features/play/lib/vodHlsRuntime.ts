import type Artplayer from 'artplayer';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type {
  CurrentSourceVideoInfo,
  CurrentSourceVideoInfoContext,
  UseArtPlayerParams,
} from '@/features/play/hooks/artPlayerTypes';
import type { PlaybackRequestMode } from '@/features/play/hooks/usePlayPageState';
import { filterM3U8AdsForSource } from '@/features/play/lib/ad-segment-detector';
import { resolveSourceSwitchCurrentPlayTime } from '@/features/play/lib/episodeResumePolicy';
import { FragmentMemoryCacheLoader } from '@/features/play/lib/fragmentMemoryCache';
import {
  getHlsErrorStatus,
  getHlsPlaybackFailureKind,
  getHlsResourceRetryDelay,
} from '@/features/play/lib/hlsSourceFailure';
import {
  PLAYBACK_STALL_CONFIRMATION_DELAY_MS,
  resolvePlaybackStallDecision,
} from '@/features/play/lib/playbackStallRecovery';
import {
  type PlayerLoadingSessionState,
  beginVodStartupProgress,
  clearVodStartupProgress,
  getVodStartupNow,
  registerStartupStateDescriber,
} from '@/features/play/lib/playerLoading';
import { takePreloadedPlaylist } from '@/features/play/lib/preloadedPlaylist';
import {
  isSourceServerUnavailable,
  rememberRelayFailure,
} from '@/features/play/lib/relayFailureMemory';
import {
  type ResumeMode,
  resolvePendingResumeTime,
} from '@/features/play/lib/resumePlayback';
import { writeSourcePlaybackFailure } from '@/features/play/lib/sourceProbeStore';
import { INITIAL_LOAD_SPEED_TEXT } from '@/features/play/lib/videoLoadingStage';
import {
  BROWSER_ROUTE_FAILURE_THRESHOLD,
  buildVodFragLoadPolicy,
  ConsecutiveRouteFailureTracker,
  resolveAutoRouteFailureWindowMs,
  resolveVodFragmentTimeoutMs,
  SERVER_ROUTE_FAILURE_THRESHOLD,
} from '@/features/play/lib/vodAutoRoutePolicy';
import { createVodBufferBudgetController } from '@/features/play/lib/vodBufferBudgetController';
import { createVodForwardPrefetchController } from '@/features/play/lib/vodForwardPrefetch';
import {
  createVodFragmentCacheRecoveryLoader,
  shouldRecoverVodFragmentHttpCache,
} from '@/features/play/lib/vodFragmentCacheRecovery';
import {
  type HlsLevelFailure,
  createVodHlsQualityController,
} from '@/features/play/lib/vodHlsQualityController';
import { createVodHlsRateLimitLoader } from '@/features/play/lib/vodHlsRateLimitLoader';
import {
  type VodPlaybackIntent,
  createVodPlaybackIntent,
  getVodSourceAttempt,
  isVodRouteNetworkError,
} from '@/features/play/lib/vodPlaybackIntent';
import {
  computeProbeBytesPerSecond,
  HLS_PROBE_SPEED_MIN_BYTES,
  mapDimensionsToQuality,
} from '@/features/play/lib/vodProbeMetrics';
import { buildVodProxyUrl } from '@/features/play/lib/vodProxyUrl';
import {
  buildVodHlsLoadPolicies,
  getVodForwardPrefetchCount,
  getVodHlsBufferOverrides,
  resolveVodSourceFragmentTimeoutMs,
  resolveVodStartupTimeouts,
} from '@/features/play/lib/vodSourcePlaybackPolicy';
import { logHlsError } from '@/lib/hls-error-log';
import {
  assignManagedVideoCleanup,
  createHlsLoaderClass,
  destroyManagedHls,
  getManagedVideo,
  isManagedVideoExpectedAbort,
  markManagedVideoExpectedAbort,
  runManagedVideoCleanup,
} from '@/lib/player-runtime';
import {
  createHlsConfig,
  createHlsFatalRecoveryController,
  ensureVideoSource,
  formatBytesPerSecond,
} from '@/lib/player-utils';
import {
  type SourcePlaybackRoute,
  clearSourceProxyOverride,
  getSourcePlaybackRoute,
  rememberSourceServerProxy,
} from '@/lib/proxy-modes';
import { getRuntimeConfig } from '@/lib/runtime-config';
import { reportSourceRouteStat } from '@/lib/source-route-stats.client';
import type { SearchResult, SourcePlayFailureKind } from '@/lib/types';

type HlsLoaderConstructor = new (config: unknown) => {
  load: (...args: unknown[]) => void;
};

type CreateVodM3u8LoaderOptions = {
  Hls: any;
  artPlayerRef: MutableRefObject<Artplayer | null>;
  blockAdEnabledRef: MutableRefObject<boolean>;
  detailRef: MutableRefObject<SearchResult | null>;
  playbackInfoContext: CurrentSourceVideoInfoContext;
  playbackIntentRef?: MutableRefObject<VodPlaybackIntent>;
  playbackRouteRef?: MutableRefObject<SourcePlaybackRoute | null>;
  playbackRequestModeRef: MutableRefObject<PlaybackRequestMode>;
  resumeTimeRef: MutableRefObject<number | null>;
  resumeModeRef: MutableRefObject<ResumeMode>;
  allowAutoResumeRef: MutableRefObject<boolean>;
  stableCurrentTimeRef: MutableRefObject<number>;
  loadingSessionRef: MutableRefObject<PlayerLoadingSessionState>;
  setError: Dispatch<SetStateAction<string | null>>;
  setIsVideoLoading: Dispatch<SetStateAction<boolean>>;
  setRealtimeLoadSpeed: Dispatch<SetStateAction<string>>;
  onSourceProxyFallbackStarted?: () => void;
  // 返回 true 表示外层已接手（如自动换源），不再展示当前源失败
  onPlaybackRecoveryExhausted?: (
    reason: string,
    failureKind: SourcePlayFailureKind,
  ) => boolean;
  onPlaybackResourceDeferred?: UseArtPlayerParams['onPlaybackResourceDeferred'];
  onPlaybackUrlForbidden?: UseArtPlayerParams['onPlaybackUrlForbidden'];
  onCurrentSourceVideoInfo?: (
    info: CurrentSourceVideoInfo,
    context: CurrentSourceVideoInfoContext,
  ) => void;
};

// hls.js 流控制器处于这些状态时分片或清单的请求、重试、解析仍在进行，超时与重试由其加载策略负责；此时 startLoad 会中止在途分片并从头重下
const HLS_LOAD_IN_PROGRESS_STATES: ReadonlySet<string | undefined> = new Set([
  'KEY_LOADING',
  'FRAG_LOADING',
  'FRAG_LOADING_WAITING_RETRY',
  'PARSING',
  'PARSED',
  'WAITING_LEVEL',
]);

// 列表只采集起播阶段的有限样本，避免持续测速回写触发整表更新。
const PLAYER_SPEED_SAMPLE_LIMIT = 3;

export const VOD_ROUTE_CHANGING_EVENT = 'icetv:vod-route-changing';
export const VOD_ROUTE_STARTED_EVENT = 'icetv:vod-route-started';
export const VOD_BUFFER_UPDATED_EVENT = 'icetv:vod-buffer-updated';

const vodRuntimeSourceUrls = new WeakMap<HTMLVideoElement, string>();

export function getVodRuntimeSourceUrl(video: HTMLVideoElement): string | null {
  return vodRuntimeSourceUrls.get(video) ?? null;
}

// 资源限流退避期间由运行时按 Retry-After 补拉，播放器的 play 等入口不得提前 startLoad
const vodRuntimeResourceWaits = new WeakSet<HTMLVideoElement>();

export function isVodRuntimeWaitingForResource(
  video: HTMLVideoElement,
): boolean {
  return vodRuntimeResourceWaits.has(video);
}

// 原生播放没有 hls 运行时，同样登记本次加载的地址并挂上释放入口，换源和逐集解析停旧集时随之释放
export function registerVodNativeRuntime(
  video: HTMLVideoElement,
  url: string,
  intent?: VodPlaybackIntent,
) {
  runManagedVideoCleanup(video);
  getManagedVideo(video).__icetvSwitchToServerProxy = null;
  vodRuntimeSourceUrls.set(video, url);
  const attempt = intent?.activeSource;
  let playbackStarted = false;
  const beginProgress = () => {
    const next = beginVodStartupProgress(video, '');
    next.playbackStarted = playbackStarted;
    if (attempt && !playbackStarted) {
      attempt.startedAt ??= next.startedAt;
      next.startedAt = attempt.startedAt;
    }
    return next;
  };
  let progress = beginProgress();
  let bufferedEnd = 0;
  const onLoadStart = () => {
    bufferedEnd = 0;
    progress = beginProgress();
  };
  const onProgress = () => {
    const end = video.buffered.length
      ? video.buffered.end(video.buffered.length - 1)
      : 0;
    if (end > bufferedEnd) {
      bufferedEnd = end;
      progress.lastProgressAt = getVodStartupNow();
    }
  };
  const onLoadedMetadata = () => {
    progress.lastProgressAt = getVodStartupNow();
  };
  const onPlaying = () => {
    playbackStarted = true;
    progress.playbackStarted = true;
    if (attempt) attempt.startedAt = null;
  };
  video.addEventListener('playing', onPlaying);
  video.addEventListener('loadstart', onLoadStart);
  video.addEventListener('progress', onProgress);
  video.addEventListener('loadedmetadata', onLoadedMetadata);
  assignManagedVideoCleanup(video, () => {
    getManagedVideo(video).__icetvSwitchToServerProxy = null;
    vodRuntimeSourceUrls.delete(video);
    clearVodStartupProgress(video);
    video.removeEventListener('playing', onPlaying);
    video.removeEventListener('loadstart', onLoadStart);
    video.removeEventListener('progress', onProgress);
    video.removeEventListener('loadedmetadata', onLoadedMetadata);
  });
}

// 已释放时视频上仍是被放弃的旧地址：保持暂停，调用方不再拉流、上报或切换线路
export function pauseIfVodRuntimeReleased(video: HTMLVideoElement): boolean {
  if (vodRuntimeSourceUrls.has(video)) return false;
  video.pause();
  return true;
}

export function createVodM3u8Loader({
  Hls,
  artPlayerRef,
  blockAdEnabledRef,
  detailRef,
  playbackInfoContext,
  playbackRouteRef,
  playbackIntentRef,
  playbackRequestModeRef,
  resumeTimeRef,
  resumeModeRef,
  allowAutoResumeRef,
  stableCurrentTimeRef,
  loadingSessionRef,
  setError,
  setIsVideoLoading,
  setRealtimeLoadSpeed,
  onSourceProxyFallbackStarted,
  onPlaybackRecoveryExhausted,
  onPlaybackResourceDeferred,
  onPlaybackUrlForbidden,
  onCurrentSourceVideoInfo,
}: CreateVodM3u8LoaderOptions) {
  return function loadVodM3u8(
    video: HTMLVideoElement,
    url: string,
    art = artPlayerRef.current,
  ) {
    if (
      !art ||
      art.isDestroy ||
      art !== artPlayerRef.current ||
      art.video !== video
    ) {
      return;
    }
    if (!Hls) {
      console.error('HLS.js 未加载');
      return;
    }

    const intent = playbackIntentRef?.current ?? createVodPlaybackIntent();
    const managedVideo = getManagedVideo(video);

    runManagedVideoCleanup(managedVideo);

    const sourceKey = detailRef.current?.source || '';
    const attempt = getVodSourceAttempt(
      intent,
      sourceKey,
      detailRef.current?.id || '',
    );
    const playbackRoute =
      playbackRouteRef?.current ?? getSourcePlaybackRoute(sourceKey, url);
    const buildTargetUrl = (rawUrl: string, useServerProxy: boolean) =>
      buildVodProxyUrl({
        rawUrl,
        useServerProxy,
        directManifest: playbackRoute.allowAutoFallback
          ? !useServerProxy
          : playbackRoute.directManifest,
        sourceKey,
        playbackRequestMode: playbackRequestModeRef.current || 'initial',
      });
    const routeKey = (server: boolean) => (server ? 'server' : 'browser');
    const allowAutoFallback = playbackRoute.allowAutoFallback;
    attempt.allowAutoFallback = allowAutoFallback;
    const previousRoute = [...attempt.triedRoutes].at(-1);
    let currentUseServerProxy = previousRoute
      ? previousRoute === 'server'
      : playbackRoute.useServerProxy;
    if (
      !previousRoute &&
      allowAutoFallback &&
      isSourceServerUnavailable(sourceKey, url)
    )
      currentUseServerProxy = false;
    let targetUrl = buildTargetUrl(url, currentUseServerProxy);
    managedVideo.__icetvUsingServerProxy = currentUseServerProxy;
    attempt.triedRoutes.add(routeKey(currentUseServerProxy));
    const hasUntriedRoute = () =>
      allowAutoFallback &&
      !!sourceKey &&
      !attempt.routeSwitched &&
      (currentUseServerProxy || !isSourceServerUnavailable(sourceKey, url)) &&
      !attempt.triedRoutes.has(routeKey(!currentUseServerProxy));

    const runtimeConfig = getRuntimeConfig();
    const fragmentTimeoutMs = resolveVodSourceFragmentTimeoutMs(
      sourceKey,
      resolveVodFragmentTimeoutMs(runtimeConfig?.VOD_FRAGMENT_TIMEOUT_SECONDS),
    );
    const fragLoadPolicy = buildVodFragLoadPolicy(fragmentTimeoutMs);
    const controlLoadPolicies = buildVodHlsLoadPolicies(
      sourceKey,
      hasUntriedRoute(),
    );
    const sharedHlsConfig = createHlsConfig({
      preserveManualLevelOnError: true,
    });
    const sourceBufferOverrides = getVodHlsBufferOverrides(
      sourceKey,
      sharedHlsConfig,
    );
    const hlsConfig = {
      ...sharedHlsConfig,
      ...sourceBufferOverrides,
    };
    const useClientAdFilter = blockAdEnabledRef.current;
    const fragmentHttpCacheRecovery =
      shouldRecoverVodFragmentHttpCache(sourceKey);
    const networkLoader = Hls.DefaultConfig.loader as HlsLoaderConstructor;
    const takePlaylist = takePreloadedPlaylist(sourceKey, targetUrl);
    const baseLoader =
      useClientAdFilter || takePlaylist
        ? createHlsLoaderClass(networkLoader, {
            takePlaylist,
            skipPausedRelayRetry: useClientAdFilter,
            transformManifestText: useClientAdFilter
              ? (content, _context, manifestUrl) =>
                  filterM3U8AdsForSource(
                    content,
                    manifestUrl,
                    detailRef.current?.source,
                  )
              : undefined,
          })
        : networkLoader;
    const rateLimitLoader = createVodHlsRateLimitLoader(
      createVodFragmentCacheRecoveryLoader(baseLoader, sourceKey),
      { sourceKey, onWaitingChange: onRateLimitWaitingChange },
    );
    const sourceLoader = rateLimitLoader.Loader;
    const existingHls = managedVideo.hls;
    const canReuseHls =
      !!existingHls &&
      managedVideo.__icetvClientAdFilter === useClientAdFilter &&
      managedVideo.__icetvFragmentHttpCacheRecovery ===
        fragmentHttpCacheRecovery;

    let hls: any;
    if (canReuseHls) {
      hls = existingHls;
      hls.config.maxBufferLength = hlsConfig.maxBufferLength;
      hls.config.maxMaxBufferLength = hlsConfig.maxMaxBufferLength;
      hls.config.maxBufferSize = hlsConfig.maxBufferSize;
      hls.config.loader = sourceLoader;
      Object.assign(hls.config, controlLoadPolicies);
      hls.config.fragLoadPolicy = fragLoadPolicy;
      const oldHandlers = managedVideo.__icetvHlsHandlers;
      if (oldHandlers) {
        hls.off(Hls.Events.ERROR, oldHandlers.onError);
        hls.off(Hls.Events.FRAG_LOADED, oldHandlers.onFragLoaded);
        if (oldHandlers.onFragLoading) {
          hls.off(Hls.Events.FRAG_LOADING, oldHandlers.onFragLoading);
        }
        if (oldHandlers.onFragBuffered) {
          hls.off(Hls.Events.FRAG_BUFFERED, oldHandlers.onFragBuffered);
        }
        if (oldHandlers.onLevelLoaded) {
          hls.off(Hls.Events.LEVEL_LOADED, oldHandlers.onLevelLoaded);
        }
        if (oldHandlers.onManifestParsed) {
          hls.off(Hls.Events.MANIFEST_PARSED, oldHandlers.onManifestParsed);
        }
      }
    } else {
      destroyManagedHls(managedVideo);
      hls = new Hls({
        ...hlsConfig,
        ...controlLoadPolicies,
        fragLoadPolicy,
        loader: sourceLoader as typeof Hls.DefaultConfig.loader,
        // 该类在实例化时才包裹 config.loader，复用实例改写 loader 后仍生效；下一集预载按引用识别它，不要另行包裹
        fLoader: FragmentMemoryCacheLoader,
      });
    }
    managedVideo.__icetvClientAdFilter = useClientAdFilter;
    managedVideo.__icetvFragmentHttpCacheRecovery = fragmentHttpCacheRecovery;

    let resourceWaitAt: number | null = null;
    let rateLimitWaitAt: number | null = null;
    const accountRateLimitWait = () => {
      if (rateLimitWaitAt === null) return;
      const now = getVodStartupNow();
      const elapsed = now - rateLimitWaitAt;
      rateLimitWaitAt = now;
      if (attempt.startedAt !== null) attempt.startedAt += elapsed;
      if (startupProgress) {
        startupProgress.startedAt += elapsed;
        startupProgress.lastProgressAt += elapsed;
      }
    };
    function onRateLimitWaitingChange(waiting: boolean) {
      if (videoRuntimeCleaned) return;
      if (waiting) {
        if (
          attempt.startedAt === null &&
          !loadingSessionRef.current.playbackStartNotified
        )
          startupProgress = beginMediaLoad();
        rateLimitWaitAt = getVodStartupNow();
        vodRuntimeResourceWaits.add(video);
        clearStallConfirmation();
        showRateLimitIfBlocked();
      } else {
        accountRateLimitWait();
        rateLimitWaitAt = null;
        if (resourceWaitAt === null) vodRuntimeResourceWaits.delete(video);
        // 退避期间的 waiting 不走卡顿恢复，浏览器未必再派发，结束时补一次确认。
        if (loadingSessionRef.current.playbackStartNotified)
          tryRecoverPlaybackStall('waiting');
      }
    }
    let cancelForbiddenRefresh: (() => void) | null = null;
    const accountResourceWait = () => {
      if (resourceWaitAt === null) return;
      const now = getVodStartupNow();
      const elapsed = now - resourceWaitAt;
      resourceWaitAt = now;
      if (attempt.startedAt !== null) attempt.startedAt += elapsed;
      if (startupProgress) {
        startupProgress.startedAt += elapsed;
        startupProgress.lastProgressAt += elapsed;
      }
    };
    const beginMediaLoad = () => {
      const resumeTarget =
        loadingSessionRef.current.pendingInitialResumeTarget ??
        resolvePendingResumeTime({
          resumeTime: resumeTimeRef.current,
          resumeMode: resumeModeRef.current,
          allowAutoResume: allowAutoResumeRef.current,
        });
      // 每次 loadSource（含实例复用和线路回落）都显式设置，避免带入上一集的位置。
      hls.config.startPosition = resumeTarget ?? 0;
      const observedBytes = new WeakMap<object, number>();
      const progress = beginVodStartupProgress(video, sourceKey, () => {
        if (videoRuntimeCleaned || managedVideo.hls !== hls) return;
        progress.playbackStarted =
          loadingSessionRef.current.playbackStartNotified;
        if (isVodRuntimeWaitingForResource(video)) {
          accountRateLimitWait();
          accountResourceWait();
          return;
        }
        for (const entry of Object.values<{
          frag?: { stats?: { loaded?: number } };
          part?: { stats?: { loaded?: number } };
        }>(hls.inFlightFragments ?? {})) {
          const stats = entry?.part?.stats ?? entry?.frag?.stats;
          if (!stats) continue;
          const loaded = stats.loaded ?? 0;
          if (loaded > (observedBytes.get(stats) ?? 0)) {
            observedBytes.set(stats, loaded);
            progress.lastProgressAt = getVodStartupNow();
          }
        }
      });
      progress.playbackStarted =
        loadingSessionRef.current.playbackStartNotified;
      if (!progress.playbackStarted) {
        attempt.startedAt ??= progress.startedAt;
        progress.startedAt = attempt.startedAt;
      }
      return progress;
    };
    let startupProgress: ReturnType<typeof beginMediaLoad> | null = null;
    const markStartupProgress = () => {
      if (startupProgress) startupProgress.lastProgressAt = getVodStartupNow();
    };

    const failureWindowMs = resolveAutoRouteFailureWindowMs(fragmentTimeoutMs);
    const browserFailureTracker = new ConsecutiveRouteFailureTracker(
      BROWSER_ROUTE_FAILURE_THRESHOLD,
      failureWindowMs,
    );
    const serverFailureTracker = new ConsecutiveRouteFailureTracker(
      SERVER_ROUTE_FAILURE_THRESHOLD,
      failureWindowMs,
    );
    const recoveryController = createHlsFatalRecoveryController();
    let videoRuntimeCleaned = false;
    let recoveryLoadingVisible = false;
    const isLoadingOverlayVisible = () =>
      !loadingSessionRef.current.playbackStartNotified ||
      recoveryLoadingVisible;
    const setVideoLoading = (visible: boolean) => {
      recoveryLoadingVisible =
        visible && loadingSessionRef.current.playbackStartNotified;
      setIsVideoLoading(visible);
    };
    const updateLoadSpeedText = (text: SetStateAction<string>) => {
      if (!isLoadingOverlayVisible()) return;
      setRealtimeLoadSpeed(text);
    };
    let fallbackAwaitingProgress = attempt.routeSwitched;
    const routeStatReported = {
      browser: { success: false, failure: false },
      server: { success: false, failure: false },
    };
    const reportRouteStat = (success: boolean) => {
      if (!sourceKey) return;
      const mode = currentUseServerProxy ? 'server' : 'browser';
      const state = routeStatReported[mode];
      if (success) {
        if (state.success) return;
        state.success = true;
      } else {
        if (state.failure) return;
        state.failure = true;
      }
      const firstRoute = attempt.triedRoutes.values().next().value;
      reportSourceRouteStat(
        sourceKey,
        mode,
        success,
        firstRoute === mode ? 'primary' : 'fallback',
      );
    };

    updateLoadSpeedText(INITIAL_LOAD_SPEED_TEXT);

    const speedSamples: number[] = [];
    let sampledSpeed: string | undefined;
    let firstFragPing: number | undefined;
    let reportedQuality = '';
    let reportedSpeed: string | undefined;
    let skippedFirstFrag = false;
    let fragLoadStart = performance.now();

    let speedFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const resetSpeedFallbackTimer = () => {
      if (speedFallbackTimer) {
        clearTimeout(speedFallbackTimer);
      }
      speedFallbackTimer = setTimeout(() => {
        updateLoadSpeedText((prev) =>
          prev === INITIAL_LOAD_SPEED_TEXT ? '0 KB/s' : prev,
        );
      }, 5000);
    };
    resetSpeedFallbackTimer();

    let lastStallRecoveryAt = 0;
    let stallConfirmationTimer: ReturnType<typeof setTimeout> | null = null;
    const qualityController = createVodHlsQualityController({
      sourceKey,
      hls,
      video,
      artPlayerRef,
      setRealtimeLoadSpeed: updateLoadSpeedText,
    });
    const bufferBudgetController = createVodBufferBudgetController({
      hls,
      video,
      bufferFullErrorDetail: Hls.ErrorDetails?.BUFFER_FULL_ERROR,
    });
    const forwardPrefetchCount = getVodForwardPrefetchCount(sourceKey);
    const forwardPrefetchController =
      forwardPrefetchCount > 0
        ? createVodForwardPrefetchController({
            hls,
            lookahead: forwardPrefetchCount,
          })
        : null;
    const failCurrentSource = (reason: string, error?: unknown) => {
      const failureKind = getHlsPlaybackFailureKind(error);
      writeSourcePlaybackFailure(
        playbackInfoContext.source,
        playbackInfoContext.id,
        failureKind,
      );
      if (onPlaybackRecoveryExhausted?.(reason, failureKind)) {
        return;
      }
      // 自动换源接手时由换源流程释放；否则先取消恢复，再停止加载，保留实例供手动重试。
      runManagedVideoCleanup(video);
      if (typeof hls.stopLoad === 'function') {
        hls.stopLoad();
      }
      video.pause();
      setVideoLoading(false);
      setRealtimeLoadSpeed('');
      setError('当前源加载失败');
    };
    const failureKey =
      playbackInfoContext.source && playbackInfoContext.id
        ? `${playbackInfoContext.source}-${playbackInfoContext.id}`
        : '';

    const preservePlaybackPositionBeforeReload = () => {
      const resumeTime = resolveSourceSwitchCurrentPlayTime({
        playerCurrentTime: video.currentTime || 0,
        pendingResumeTime: resumeTimeRef.current,
        stableCurrentTime: stableCurrentTimeRef.current,
      });
      if (resumeTime <= 1) {
        return;
      }
      // resumeTimeRef 只在首次起播时清空；已起播后写入它会让此后每次 canplay / progress 都跳回回落点，只登记本会话落地一次的目标
      if (loadingSessionRef.current.playbackStartNotified) {
        loadingSessionRef.current.pendingInitialResumeTarget = resumeTime;
        return;
      }
      resumeTimeRef.current = resumeTime;
      resumeModeRef.current = 'forced';
      loadingSessionRef.current.pendingInitialResumeTarget = null;
    };

    // hls.js 换地址会重新挂载媒体，浏览器随之重置自动播放资格，autoplay 属性会让用户已暂停的视频自行播放
    let autoplaySuppressed = false;
    const restoreAutoplay = () => {
      if (!autoplaySuppressed) return;
      autoplaySuppressed = false;
      // 复用换集先重置起播会话；旧线路清理不能重新开启新一集的 autoplay。
      video.autoplay = loadingSessionRef.current.playbackStartNotified;
      video.removeEventListener('play', restoreAutoplay);
    };
    const suppressAutoplayUntilPlay = () => {
      if (autoplaySuppressed || !video.autoplay) return;
      autoplaySuppressed = true;
      video.autoplay = false;
      video.addEventListener('play', restoreAutoplay);
    };

    const switchRoute = (_reason: string) => {
      const nextServer = !currentUseServerProxy;
      if (
        videoRuntimeCleaned ||
        (playbackIntentRef && playbackIntentRef.current !== intent) ||
        managedVideo.hls !== hls ||
        navigator.onLine === false ||
        !hasUntriedRoute()
      )
        return false;
      attempt.routeSwitched = true;
      attempt.triedRoutes.add(routeKey(nextServer));
      reportRouteStat(false);
      video.dispatchEvent(new Event(VOD_ROUTE_CHANGING_EVENT));
      currentUseServerProxy = nextServer;
      fallbackAwaitingProgress = true;
      targetUrl = buildTargetUrl(url, nextServer);
      managedVideo.__icetvUsingServerProxy = nextServer;
      Object.assign(
        hls.config,
        buildVodHlsLoadPolicies(sourceKey, hasUntriedRoute()),
      );
      forwardPrefetchController?.reset();
      recoveryController.cancelPendingRetry();
      speedSamples.length = 0;
      sampledSpeed = undefined;
      firstFragPing = undefined;
      reportedQuality = '';
      reportedSpeed = undefined;
      skippedFirstFrag = false;
      const userPaused =
        video.paused && loadingSessionRef.current.playbackStartNotified;
      preservePlaybackPositionBeforeReload();
      if (userPaused) {
        // 暂停中不会触发 playing 收起加载层，不开页面加载等待，线路在后台切换
        suppressAutoplayUntilPlay();
      } else {
        setVideoLoading(true);
        setRealtimeLoadSpeed(
          nextServer ? '直连失败，切换代理...' : '代理失败，切换直连...',
        );
        resetSpeedFallbackTimer();
        onSourceProxyFallbackStarted?.();
      }
      markManagedVideoExpectedAbort(video);
      hls.stopLoad?.();
      startupProgress = beginMediaLoad();
      fragLoadStart = performance.now();
      hls.loadSource(targetUrl);
      ensureVideoSource(video, targetUrl);
      return true;
    };

    // 还有未试线路时，只有本线路已有其他档位加载成功（坏的是单个档位）才先降档；线路用尽时降档是判源失败前的兜底。每条线路最多降档一次
    const tryQualityDowngrade = (data: HlsLevelFailure) => {
      const route = routeKey(currentUseServerProxy);
      if (attempt.qualityDowngradedRoutes.has(route)) return false;
      const requireOtherLevelLoaded = hasUntriedRoute();
      if (
        !qualityController.tryDowngradeFailedLevel(data, {
          requireOtherLevelLoaded,
        })
      )
        return false;
      attempt.qualityDowngradedRoutes.add(route);
      recoveryController.cancelPendingRetry();
      // 兜底降档说明失败可能只在高画质档，本线路随后成功不能证明另一条线路不可用
      if (!requireOtherLevelLoaded) fallbackAwaitingProgress = false;
      return true;
    };

    // 清单从未加载成功时 hls 没有 level，startLoad 不会重新请求清单，只能按当前线路重新 loadSource
    const resumeLoading = () => {
      if (isVodRuntimeWaitingForResource(video)) return;
      if (hls.levels?.length) {
        hls.startLoad();
        return;
      }
      hls.loadSource(targetUrl);
    };

    managedVideo.__icetvSwitchToServerProxy = switchRoute;
    registerStartupStateDescriber(video, 'route', () => ({
      allowAutoFallback,
      currentUseServerProxy,
      triedRoutes: [...attempt.triedRoutes],
      routeSwitched: attempt.routeSwitched,
      fragmentTimeoutMs,
    }));
    vodRuntimeSourceUrls.set(video, url);

    const getBufferedRanges = () => {
      const ranges: Array<[number, number]> = [];
      for (let i = 0; i < video.buffered.length; i += 1) {
        ranges.push([video.buffered.start(i), video.buffered.end(i)]);
      }
      return ranges;
    };

    const getBufferedEnd = (time: number) => {
      const range = getBufferedRanges().find(
        ([start, end]) => time >= start && time < end,
      );
      return range ? range[1] : time;
    };

    const isHlsLoadInProgress = () =>
      Object.values<{ state?: string } | null | undefined>(
        hls.inFlightFragments ?? {},
      ).some((inFlight) => HLS_LOAD_IN_PROGRESS_STATES.has(inFlight?.state));

    const clearStallConfirmation = () => {
      if (!stallConfirmationTimer) return;
      clearTimeout(stallConfirmationTimer);
      stallConfirmationTimer = null;
    };

    const tryRecoverPlaybackStall = (reason: 'waiting' | 'stalled') => {
      if (
        isVodRuntimeWaitingForResource(video) ||
        video.paused ||
        video.ended ||
        stallConfirmationTimer
      ) {
        return;
      }

      const observedTime = video.currentTime || 0;
      const observedBufferedEnd = getBufferedEnd(observedTime);
      stallConfirmationTimer = setTimeout(() => {
        stallConfirmationTimer = null;
        if (
          video.paused ||
          video.ended ||
          isVodRuntimeWaitingForResource(video)
        )
          return;

        const currentTime = video.currentTime || 0;
        if (currentTime - observedTime >= 0.05) return;

        const ranges = getBufferedRanges();
        const decision = resolvePlaybackStallDecision(currentTime, ranges);
        if (decision.action === 'none') return;

        const now = Date.now();
        if (now - lastStallRecoveryAt < 1500) return;
        lastStallRecoveryAt = now;

        console.warn('检测到点播播放卡顿', {
          reason,
          currentTime: Number(currentTime.toFixed(2)),
          readyState: video.readyState,
          networkState: video.networkState,
          bufferedAhead: Number(decision.bufferedAhead.toFixed(2)),
          gapToNext:
            decision.gapToNext === null
              ? null
              : Number(decision.gapToNext.toFixed(2)),
          bufferedRanges: ranges.map(([start, end]) => [
            Number(start.toFixed(2)),
            Number(end.toFixed(2)),
          ]),
        });

        if (decision.action === 'seek' && decision.targetTime !== null) {
          video.currentTime = decision.targetTime;
          return;
        }

        // 加载已停止时由停止方负责重新拉流：致命错误走恢复控制器，失败源不再拉流
        if (!hls.loadingEnabled) return;
        updateLoadSpeedText('源站响应较慢，正在继续加载');
        if (
          isHlsLoadInProgress() ||
          getBufferedEnd(currentTime) > observedBufferedEnd
        ) {
          return;
        }
        hls.startLoad();
      }, PLAYBACK_STALL_CONFIRMATION_DELAY_MS);
    };

    // 分片退避可能早于缓冲耗尽，也可能始终只影响后台补缓冲。
    function showRateLimitIfBlocked() {
      if (
        loadingSessionRef.current.playbackStartNotified &&
        (video.paused ||
          video.ended ||
          video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA ||
          resolvePlaybackStallDecision(video.currentTime, getBufferedRanges())
            .action !== 'load')
      ) {
        return;
      }
      setVideoLoading(true);
      setRealtimeLoadSpeed('源站限流，稍后自动重试');
    }

    const onWaiting = () => {
      if (rateLimitWaitAt !== null) {
        showRateLimitIfBlocked();
        return;
      }
      tryRecoverPlaybackStall('waiting');
    };
    const onStalled = () => {
      tryRecoverPlaybackStall('stalled');
    };
    const onPlaying = () => {
      if (
        isVodRuntimeWaitingForResource(video) ||
        videoRuntimeCleaned ||
        (playbackIntentRef && playbackIntentRef.current !== intent)
      )
        return;
      // 起播完成关闭本轮预算；后续故障只计停滞窗口，线路与换源尝试仍属于同一意图。
      attempt.startedAt = null;
      clearStallConfirmation();
    };
    const onRouteStarted = () => {
      if (
        isVodRuntimeWaitingForResource(video) ||
        videoRuntimeCleaned ||
        (playbackIntentRef && playbackIntentRef.current !== intent)
      )
        return;
      recoveryLoadingVisible = false;
      reportRouteStat(true);
    };
    const onTimeUpdate = () => {
      if (isVodRuntimeWaitingForResource(video)) return;
      recoveryController.handlePlaybackProgress(video.currentTime);
    };
    const reportVideoInfo = (quality: string) => {
      if (!quality || quality === '未知') return;
      if (reportedQuality === quality && reportedSpeed === sampledSpeed) return;
      reportedQuality = quality;
      reportedSpeed = sampledSpeed;
      onCurrentSourceVideoInfo?.(
        {
          quality,
          loadSpeed: sampledSpeed,
          pingTime: firstFragPing,
        },
        playbackInfoContext,
      );
    };
    const reportVideoElementQuality = () => {
      if (video.videoWidth <= 0 && video.videoHeight <= 0) return;
      reportVideoInfo(
        mapDimensionsToQuality(video.videoWidth, video.videoHeight),
      );
    };

    let offlineFatalPending = false;
    const onOnline = () => {
      if (
        !offlineFatalPending ||
        isVodRuntimeWaitingForResource(video) ||
        navigator.onLine === false ||
        videoRuntimeCleaned ||
        managedVideo.hls !== hls ||
        artPlayerRef.current !== art ||
        art.isDestroy ||
        art.video !== video ||
        getVodRuntimeSourceUrl(video) !== url ||
        (playbackIntentRef && playbackIntentRef.current !== intent) ||
        (video.paused && loadingSessionRef.current.playbackStartNotified) ||
        video.ended ||
        hls.loadingEnabled
      )
        return;
      offlineFatalPending = false;
      hls.startLoad(video.currentTime || 0);
    };

    let onLevelSwitched: ((...args: unknown[]) => void) | null = null;
    const cleanupVideoRuntime = () => {
      if (videoRuntimeCleaned) return;
      videoRuntimeCleaned = true;
      managedVideo.__icetvSwitchToServerProxy = null;
      vodRuntimeSourceUrls.delete(video);
      vodRuntimeResourceWaits.delete(video);
      clearVodStartupProgress(video);
      rateLimitLoader.dispose();
      forwardPrefetchController?.dispose();
      qualityController.dispose();
      recoveryController.dispose();
      cancelForbiddenRefresh?.();
      clearStallConfirmation();
      restoreAutoplay();
      if (speedFallbackTimer) {
        clearTimeout(speedFallbackTimer);
      }
      window.removeEventListener('online', onOnline);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('stalled', onStalled);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener(VOD_ROUTE_STARTED_EVENT, onRouteStarted);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('loadeddata', reportVideoElementQuality);
      video.removeEventListener('resize', reportVideoElementQuality);
      if (Hls.Events.LEVEL_SWITCHED && onLevelSwitched) {
        hls.off(Hls.Events.LEVEL_SWITCHED, onLevelSwitched);
      }
    };

    assignManagedVideoCleanup(video, cleanupVideoRuntime);
    window.addEventListener('online', onOnline);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('stalled', onStalled);
    video.addEventListener('playing', onPlaying);
    video.addEventListener(VOD_ROUTE_STARTED_EVENT, onRouteStarted);
    video.addEventListener('timeupdate', onTimeUpdate);

    const deferCurrentSource = () => {
      if (onPlaybackResourceDeferred?.()) return;
      runManagedVideoCleanup(video);
      video.pause();
      setVideoLoading(false);
      setRealtimeLoadSpeed('');
      setError('服务器繁忙，请稍后重试');
    };

    const tryRefreshForbiddenUrl = (
      reason: string,
      rememberHostFailure: () => boolean,
    ) => {
      if (!onPlaybackUrlForbidden) return false;
      const controller = new AbortController();
      const pending = onPlaybackUrlForbidden(url, controller.signal);
      if (!pending) return false;

      if (
        attempt.startedAt === null &&
        !loadingSessionRef.current.playbackStartNotified
      )
        startupProgress = beginMediaLoad();
      resourceWaitAt = getVodStartupNow();
      vodRuntimeResourceWaits.add(video);
      recoveryController.cancelPendingRetry();
      clearStallConfirmation();
      setVideoLoading(true);
      setRealtimeLoadSpeed('正在重新解析播放地址...');
      hls.stopLoad?.();

      const finish = (handled: boolean | 'deferred') => {
        if (!cancelForbiddenRefresh) return;
        cancelForbiddenRefresh();
        cancelForbiddenRefresh = null;
        if (
          videoRuntimeCleaned ||
          managedVideo.hls !== hls ||
          (playbackIntentRef && playbackIntentRef.current !== intent)
        )
          return;

        accountResourceWait();
        resourceWaitAt = null;
        vodRuntimeResourceWaits.delete(video);
        if (handled === 'deferred') {
          deferCurrentSource();
        } else if (handled) {
          runManagedVideoCleanup(video);
        } else {
          if (rememberHostFailure()) reportRouteStat(false);
          if (!switchRoute(reason)) {
            reportRouteStat(false);
            failCurrentSource(reason, { response: { code: 403 } });
          }
        }
      };
      const { idleMs } = resolveVodStartupTimeouts(
        sourceKey,
        runtimeConfig?.VOD_PAGE_TIMEOUT_SECONDS,
        runtimeConfig?.VOD_FRAGMENT_TIMEOUT_SECONDS,
      );
      const timer = setTimeout(() => finish(false), idleMs);
      cancelForbiddenRefresh = () => {
        clearTimeout(timer);
        controller.abort();
      };
      void pending.then(finish, () => finish(false));
      return true;
    };

    const onHlsError = function (_event: unknown, data: any) {
      if (
        managedVideo.hls !== hls ||
        (playbackIntentRef && playbackIntentRef.current !== intent)
      )
        return;
      const errorDetails = String(data?.details || '');
      const errorReason = `${String(data?.type || 'unknown')}:${errorDetails || 'fatal'}`;
      const logResult = logHlsError(_event, data, {
        scope: 'vod',
        sourceKey: failureKey || sourceKey,
        phase: currentUseServerProxy ? 'server-proxy' : 'browser-direct',
        expectedAbort:
          videoRuntimeCleaned || isManagedVideoExpectedAbort(video),
      });
      // 已释放的运行时在复用实例上仍挂着监听，直到下一次加载解绑；此时的失败属于被放弃的地址，不能再回退路线或上报失败
      if (logResult.expectedAbort || videoRuntimeCleaned) {
        return;
      }
      // bufferFullError 非致命，hls.js 已自行降低上限并安排重下失败分片；这里只把上限压到当前前向缓冲以内，不计失败也不拉流
      bufferBudgetController.handleError(data);

      if (navigator.onLine === false) {
        offlineFatalPending ||=
          data.fatal === true && data.type === Hls.ErrorTypes.NETWORK_ERROR;
        return;
      }
      if (/abort/i.test(errorDetails)) return;
      const resourceDelay = getHlsResourceRetryDelay(data);
      if (resourceDelay !== null || resourceWaitAt !== null) {
        if (resourceWaitAt !== null) return;
        resourceWaitAt = getVodStartupNow();
        vodRuntimeResourceWaits.add(video);
        setVideoLoading(true);
        setRealtimeLoadSpeed('服务器繁忙，稍后自动重试');
        clearStallConfirmation();
        hls.stopLoad?.();
        if (
          attempt.startedAt === null &&
          !loadingSessionRef.current.playbackStartNotified
        )
          startupProgress = beginMediaLoad();
        const result = recoveryController.recover(
          {
            startLoad: () => {
              accountResourceWait();
              resourceWaitAt = null;
              vodRuntimeResourceWaits.delete(video);
              resumeLoading();
            },
            recoverMediaError: () => hls.recoverMediaError(),
          },
          Hls.ErrorTypes.NETWORK_ERROR,
          Hls.ErrorTypes,
          data.frag,
          resourceDelay ?? 1000,
        );
        if (result === 'exhausted') {
          deferCurrentSource();
        }
        return;
      }
      const isRouteNetworkError = isVodRouteNetworkError(data);
      // loader 内的 429 重试不会发出 ERROR；到这里已耗尽，整轮仅记一次失败并结束当前线路。
      if (isRouteNetworkError && getHlsErrorStatus(data) === 429) {
        recoveryController.recordNetworkFailure(data.frag);
        (currentUseServerProxy
          ? serverFailureTracker
          : browserFailureTracker
        ).record();
        reportRouteStat(false);
        if (!switchRoute(errorReason)) failCurrentSource(errorReason, data);
        return;
      }
      const rememberHostFailure = () =>
        currentUseServerProxy &&
        isRouteNetworkError &&
        rememberRelayFailure(sourceKey, url, (name) => {
          try {
            return (
              data?.networkDetails?.getResponseHeader?.(name) ??
              data?.networkDetails?.headers?.get?.(name) ??
              null
            );
          } catch {
            return null;
          }
        });
      // 明确 403 先给当前集一次强刷机会，失败后才写会话冷却并回落。
      if (
        isRouteNetworkError &&
        getHlsErrorStatus(data) === 403 &&
        tryRefreshForbiddenUrl(errorReason, rememberHostFailure)
      )
        return;
      if (rememberHostFailure()) {
        reportRouteStat(false);
        if (switchRoute(errorReason)) return;
        failCurrentSource(errorReason, data);
        return;
      }
      const isFragNetworkError =
        isRouteNetworkError && /frag|segment/i.test(errorDetails);
      const isFragOrLevelNetworkError =
        isRouteNetworkError && /frag|segment|level/i.test(errorDetails);
      const errorStatus = getHlsErrorStatus(data);
      // 自动模式下分片明确返回 404/410 视为确定性死链，立即走坏档降档/换路/源失败，不等连续三次
      const isDefiniteDeadFrag =
        allowAutoFallback &&
        isFragNetworkError &&
        (errorStatus === 404 || errorStatus === 410);
      if (isRouteNetworkError) {
        recoveryController.recordNetworkFailure(data.frag);
        const thresholdReached = (
          currentUseServerProxy ? serverFailureTracker : browserFailureTracker
        ).record();
        if (!isFragNetworkError || thresholdReached || isDefiniteDeadFrag) {
          if (
            allowAutoFallback &&
            isFragOrLevelNetworkError &&
            tryQualityDowngrade(data)
          )
            return;
          reportRouteStat(false);
          if (switchRoute(errorReason)) return;
          // 起播前两路失败直接判源失败；已起播时前向缓冲通常还能播，交给 hls.js 自身重试与致命错误恢复，耗尽再判失败
          if (
            allowAutoFallback &&
            !loadingSessionRef.current.playbackStartNotified
          ) {
            failCurrentSource(errorReason, data);
            return;
          }
        }
      }
      if (
        qualityController.tryRecoverManualSelectionFailure(
          isFragOrLevelNetworkError,
        )
      )
        return;

      if (data.fatal) {
        if (isFragOrLevelNetworkError && tryQualityDowngrade(data)) return;

        if (
          isRouteNetworkError &&
          currentUseServerProxy &&
          !allowAutoFallback
        ) {
          failCurrentSource(errorReason, data);
          return;
        }

        if (
          qualityController.tryRecoverFatalNetworkFailure(
            isFragOrLevelNetworkError,
          )
        ) {
          return;
        }

        const recovery = recoveryController.recover(
          {
            startLoad: resumeLoading,
            recoverMediaError: () => hls.recoverMediaError(),
            swapAudioCodec: () => hls.swapAudioCodec(),
          },
          data.type,
          Hls.ErrorTypes,
          data.frag,
        );
        if (recovery === 'recovering') {
          return;
        }
        if (recovery === 'exhausted') {
          if (!(isRouteNetworkError && switchRoute(errorReason))) {
            if (isRouteNetworkError) reportRouteStat(false);
            failCurrentSource(errorReason, data);
          }
          return;
        }

        writeSourcePlaybackFailure(
          playbackInfoContext.source,
          playbackInfoContext.id,
          getHlsPlaybackFailureKind(data),
        );
        cleanupVideoRuntime();
        hls.destroy();
        if (managedVideo.hls === hls) {
          managedVideo.hls = null;
          managedVideo.__icetvHlsHandlers = null;
        }
        return;
      }

      if (
        data.type === Hls.ErrorTypes.NETWORK_ERROR &&
        /frag|segment|level|manifest/i.test(errorDetails)
      ) {
        updateLoadSpeedText('源站响应较慢，正在继续加载');
      }
    };

    const onHlsFragLoaded = function (_: unknown, data: any) {
      markStartupProgress();
      bufferBudgetController.handleFragmentLoaded(data?.frag);
      qualityController.handleFragmentLoaded(data?.frag);
      forwardPrefetchController?.handleFragmentLoaded(data);
      // 恢复时重下的失败位置之前的分片可能命中浏览器缓存，不能当作线路恢复，否则直连失败永远凑不满回退阈值
      if (
        !isVodRuntimeWaitingForResource(video) &&
        recoveryController.handleFragmentLoaded(data?.frag)
      ) {
        // 下载完成只确认网络恢复；线路成功由播放器共用的起播门禁确认。
        if (currentUseServerProxy) {
          serverFailureTracker.reset();
          if (fallbackAwaitingProgress)
            rememberSourceServerProxy(sourceKey, url);
        } else {
          browserFailureTracker.reset();
          if (allowAutoFallback) clearSourceProxyOverride(sourceKey, url);
        }
        fallbackAwaitingProgress = false;
      }
      if (speedFallbackTimer) {
        clearTimeout(speedFallbackTimer);
        speedFallbackTimer = null;
      }
      const stats = data.frag.stats;
      const requestStart = stats.loading.start ?? 0;
      const startTime = stats.loading.first ?? 0;
      const bytesPerSecond = stats.fragmentMemoryCacheHit
        ? undefined
        : computeProbeBytesPerSecond({
            bytes: stats.loaded ?? 0,
            elapsedMs: (stats.loading.end ?? 0) - startTime,
            minBytes: HLS_PROBE_SPEED_MIN_BYTES,
          });
      if (bytesPerSecond === undefined) {
        if (speedSamples.length === 0) {
          skippedFirstFrag = true;
          updateLoadSpeedText('未知');
        }
      } else {
        updateLoadSpeedText(formatBytesPerSecond(bytesPerSecond));
        if (speedSamples.length < PLAYER_SPEED_SAMPLE_LIMIT) {
          if (speedSamples.length === 0) {
            // 首个有效样本沿用加载起点；跳过早期样本后只取当前请求的首字节耗时。
            if (
              !skippedFirstFrag &&
              startTime > 0 &&
              startTime >= fragLoadStart
            ) {
              firstFragPing = Math.round(startTime - fragLoadStart);
            } else if (
              startTime > 0 &&
              requestStart > 0 &&
              startTime >= requestStart
            ) {
              firstFragPing = Math.round(startTime - requestStart);
            }
          }
          speedSamples.push(bytesPerSecond);
          const sorted = [...speedSamples].sort((a, b) => a - b);
          const middle = Math.floor(sorted.length / 2);
          const median =
            sorted.length % 2
              ? sorted[middle]
              : (sorted[middle - 1] + sorted[middle]) / 2;
          sampledSpeed = formatBytesPerSecond(median);
        }
      }
      // 画质独立于测速；档位已知而 video 元数据未到时也可补报速度。
      if (video.videoWidth > 0 || video.videoHeight > 0) {
        reportVideoElementQuality();
      } else {
        reportVideoInfo(reportedQuality);
      }
    };

    const onHlsFragLoading = function (_: unknown, data: any) {
      const levelIndex = Number.isInteger(data?.frag?.level)
        ? Number(data.frag.level)
        : null;
      bufferBudgetController.handleFragmentLoading(data?.frag);
      qualityController.handleFragmentLoading(levelIndex);
      forwardPrefetchController?.handleFragmentLoading(data);
    };

    const onHlsFragBuffered = function () {
      qualityController.handleBufferUpdated();
      video.dispatchEvent(new Event(VOD_BUFFER_UPDATED_EVENT));
    };

    const onHlsLevelLoaded = function () {
      markStartupProgress();
    };

    const onHlsLevelSwitched = function (_: unknown, data: any) {
      const levelIndex = Number.isInteger(data?.level)
        ? Number(data.level)
        : hls.currentLevel;
      const level = hls.levels?.[levelIndex];
      const levelWidth = Number(level?.width) || 0;
      const levelHeight = Number(level?.height) || 0;
      if (levelWidth > 0 || levelHeight > 0) {
        reportVideoInfo(mapDimensionsToQuality(levelWidth, levelHeight));
        return;
      }
      reportVideoElementQuality();
    };

    // 与 onHlsError 同理，其余监听在释放后也不能再刷新速度文案、驱动画质和预缓冲或上报线路成功
    const whileRuntimeActive =
      <Args extends unknown[]>(handler: (...args: Args) => void) =>
      (...args: Args) => {
        if (
          !videoRuntimeCleaned &&
          managedVideo.hls === hls &&
          (!playbackIntentRef || playbackIntentRef.current === intent)
        )
          handler(...args);
      };
    onLevelSwitched = whileRuntimeActive(onHlsLevelSwitched);
    const hlsHandlers = {
      onError: onHlsError,
      onFragLoaded: whileRuntimeActive(onHlsFragLoaded),
      onFragLoading: whileRuntimeActive(onHlsFragLoading),
      onFragBuffered: whileRuntimeActive(onHlsFragBuffered),
      onLevelLoaded: whileRuntimeActive(onHlsLevelLoaded),
      onManifestParsed: whileRuntimeActive(() => {
        markStartupProgress();
        qualityController.handleManifestParsed();
      }),
    };
    hls.on(Hls.Events.ERROR, hlsHandlers.onError);
    hls.on(Hls.Events.FRAG_LOADED, hlsHandlers.onFragLoaded);
    hls.on(Hls.Events.FRAG_LOADING, hlsHandlers.onFragLoading);
    hls.on(Hls.Events.FRAG_BUFFERED, hlsHandlers.onFragBuffered);
    hls.on(Hls.Events.LEVEL_LOADED, hlsHandlers.onLevelLoaded);
    hls.on(Hls.Events.MANIFEST_PARSED, hlsHandlers.onManifestParsed);
    if (Hls.Events.LEVEL_SWITCHED) {
      hls.on(Hls.Events.LEVEL_SWITCHED, onLevelSwitched);
    }
    managedVideo.__icetvHlsHandlers = hlsHandlers;

    video.addEventListener('loadeddata', reportVideoElementQuality);
    video.addEventListener('resize', reportVideoElementQuality);

    managedVideo.hls = hls;
    if (currentUseServerProxy && isSourceServerUnavailable(sourceKey, url)) {
      failCurrentSource('server-relay-unavailable');
      return;
    }
    startupProgress = beginMediaLoad();
    fragLoadStart = performance.now();
    hls.loadSource(targetUrl);
    if (!canReuseHls) {
      hls.attachMedia(video);
    }
    ensureVideoSource(video, targetUrl);
  };
}
