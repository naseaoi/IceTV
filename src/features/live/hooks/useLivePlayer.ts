import type ArtplayerType from 'artplayer';
import {
  Dispatch,
  MutableRefObject,
  SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { useLiveInactivityStop } from '@/features/live/hooks/useLiveInactivityStop';
import {
  readBufferedRanges,
  resolveLiveRecoveryPosition,
  shouldTreatLivePauseAsUserPause,
} from '@/features/live/lib/livePlaybackRecovery';
import {
  type LivePlaybackRoute,
  buildLiveM3u8ProxyUrl,
  isDirectLiveRequestUrl,
  isLivePlaylistContextType,
  rememberLiveServerRoute,
  resolveInitialLiveRoute,
  rewriteLivePlaylistRequestUrl,
} from '@/features/live/lib/livePlaybackRoute';
import type { LiveChannel, LiveSource } from '@/features/live/types';
import { createArtPlayerContextmenus } from '@/features/play/lib/artPlayerSettings';
import { logHlsError } from '@/lib/hls-error-log';
import {
  assignManagedVideoCleanup,
  bindPlayerHoverControls,
  bindPlayerMobileControls,
  createHlsLoaderClass,
  destroyManagedHls,
  getManagedVideo,
  getPlayerModules,
  isManagedVideoExpectedAbort,
  markManagedVideoExpectedAbort,
  runManagedVideoCleanup,
} from '@/lib/player-runtime';
import {
  configureArtplayerStatics,
  createArtPlayerConfig,
  createHlsConfig,
  createHlsFatalRecoveryController,
  createPlayerFullscreenControls,
  destroyArtPlayer,
  ensureVideoSource,
} from '@/lib/player-utils';
import { isServerRelayPausedHlsError } from '@/lib/server-relay';

const LIVE_PRECHECK_CACHE_TTL_MS = 5 * 60 * 1000;
const LIVE_STALL_RECOVERY_DELAY_MS = 2500;
const livePrecheckCache = new Map<
  string,
  { type: string; expiresAt: number }
>();

function getLivePrecheckCacheKey(sourceKey: string, url: string): string {
  return `${sourceKey}::${url}`;
}

function isLikelyM3U8(url: string): boolean {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.m3u8');
  } catch {
    return /\.m3u8(?:$|[?#])/i.test(url);
  }
}

function setLivePrecheckCache(sourceKey: string, url: string, type: string) {
  livePrecheckCache.set(getLivePrecheckCacheKey(sourceKey, url), {
    type,
    expiresAt: Date.now() + LIVE_PRECHECK_CACHE_TTL_MS,
  });
}

async function resolveLiveStreamType(
  videoUrl: string,
  sourceKey: string,
): Promise<string> {
  const cacheKey = getLivePrecheckCacheKey(sourceKey, videoUrl);
  const cached = livePrecheckCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.type;
  }
  if (cached) {
    livePrecheckCache.delete(cacheKey);
  }

  if (isLikelyM3U8(videoUrl)) {
    setLivePrecheckCache(sourceKey, videoUrl, 'm3u8');
    return 'm3u8';
  }

  const precheckUrl = `/api/live/precheck?url=${encodeURIComponent(videoUrl)}&icetv-source=${sourceKey}`;
  const precheckResponse = await fetch(precheckUrl);
  if (!precheckResponse.ok) {
    console.error('Live precheck failed:', precheckResponse.statusText);
    return 'm3u8';
  }

  const precheckResult = await precheckResponse.json();
  const type = precheckResult.success ? precheckResult.type : 'm3u8';
  setLivePrecheckCache(sourceKey, videoUrl, type);
  return type;
}

function cleanupPlayer(
  artPlayerRef: MutableRefObject<ArtplayerType | null>,
  audioStateRef: MutableRefObject<{ muted: boolean; volume: number } | null>,
) {
  if (!artPlayerRef.current) return;

  try {
    const video = artPlayerRef.current.video;
    if (video) {
      audioStateRef.current = { muted: video.muted, volume: video.volume };
      runManagedVideoCleanup(video);
      video.pause();
      video.src = '';
      video.load();
    }
    destroyManagedHls(video);
    if (video?.flv) {
      try {
        video.flv.unload?.();
        video.flv.destroy();
        video.flv = null;
      } catch (flvError) {
        console.warn('FLV cleanup failed:', flvError);
        video.flv = null;
      }
    }

    const player = artPlayerRef.current as unknown as {
      off(event: string): void;
      destroy(): void;
      video: HTMLVideoElement;
    };
    player.off('ready');
    player.off('video:loadstart');
    player.off('video:loadeddata');
    player.off('video:canplay');
    player.off('video:waiting');
    player.off('video:error');
    player.off('pause');
    player.off('error');
    destroyArtPlayer(artPlayerRef.current);
    artPlayerRef.current = null;
  } catch (err) {
    console.warn('Live player cleanup failed:', err);
    artPlayerRef.current = null;
  }
}

function requestLiveAutoplay(
  video: HTMLVideoElement | null,
  options: { muted?: boolean; canRetryMuted?: () => boolean } = {},
) {
  if (!video) return;
  if (options.muted) {
    video.muted = true;
    video.defaultMuted = true;
  }
  video.autoplay = true;
  video.playsInline = true;
  if (!video.paused && !video.ended) return;
  const playResult = video.play();
  if (playResult && typeof playResult.catch === 'function') {
    playResult.catch((error: unknown) => {
      if (
        error instanceof DOMException &&
        error.name === 'NotAllowedError' &&
        !video.muted &&
        options.canRetryMuted?.()
      ) {
        requestLiveAutoplay(video, { muted: true });
      }
    });
  }
}

function seekVideoToLiveEdge(
  video: HTMLVideoElement,
  hls: { liveSyncPosition?: unknown },
) {
  const liveSyncPosition = Number(hls.liveSyncPosition);
  if (!Number.isFinite(liveSyncPosition) || liveSyncPosition <= 0) {
    return false;
  }
  // 已追上同步点也算完成对齐，避免后续清单更新再次定位。
  if (liveSyncPosition <= video.currentTime) return true;
  try {
    video.currentTime = liveSyncPosition;
    return true;
  } catch {
    return false;
  }
}

interface UseLivePlayerParams {
  onFirstFrame?: (channel: LiveChannel, sourceKey: string) => void;
  onPlaybackFailed?: (channel: LiveChannel, sourceKey: string) => void;
  videoUrl: string;
  currentChannel: LiveChannel | null;
  currentSourceRef: MutableRefObject<LiveSource | null>;
  loading: boolean;
  artRef: MutableRefObject<HTMLDivElement | null>;
  setIsVideoLoading: Dispatch<SetStateAction<boolean>>;
  setUnsupportedType: Dispatch<SetStateAction<string | null>>;
}

export function useLivePlayer({
  onFirstFrame,
  onPlaybackFailed,
  videoUrl,
  currentChannel,
  currentSourceRef,
  loading,
  artRef,
  setIsVideoLoading,
  setUnsupportedType,
}: UseLivePlayerParams) {
  const callbacks = useRef({ onFirstFrame, onPlaybackFailed });
  callbacks.current = { onFirstFrame, onPlaybackFailed };
  const artPlayerRef = useRef<ArtplayerType | null>(null);
  const loadedUrlRef = useRef('');
  const liveRouteRef = useRef<LivePlaybackRoute>('server');
  const liveSourceKeyRef = useRef('');
  const liveStreamUrlRef = useRef('');
  const mutedAutoplayRequestedRef = useRef(false);
  const audioStateRef = useRef<{ muted: boolean; volume: number } | null>(null);
  const userPausedRef = useRef(false);
  const livePlaybackRecoveryRef = useRef(false);
  const suppressPlayerPauseIntentRef = useRef(false);
  const [liveRouteVersion, setLiveRouteVersion] = useState(0);
  const [retryVersion, setRetryVersion] = useState(0);
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const [relayPaused, setRelayPaused] = useState(false);
  const [webFullscreen, setWebFullscreen] = useState(false);
  const loadingIndicatorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const clearLiveLoadingTimer = useCallback(() => {
    if (!loadingIndicatorTimerRef.current) return;
    clearTimeout(loadingIndicatorTimerRef.current);
    loadingIndicatorTimerRef.current = null;
  }, []);

  const setLiveVideoLoading = useCallback(
    (nextLoading: boolean, delayMs = 0) => {
      clearLiveLoadingTimer();
      if (!nextLoading || delayMs <= 0) {
        setIsVideoLoading(nextLoading);
        return;
      }
      loadingIndicatorTimerRef.current = setTimeout(() => {
        loadingIndicatorTimerRef.current = null;
        setIsVideoLoading(true);
      }, delayMs);
    },
    [clearLiveLoadingTimer, setIsVideoLoading],
  );

  const doCleanup = () => {
    setUnsupportedType(null);
    setPlaybackFailed(false);
    setRelayPaused(false);
    loadedUrlRef.current = '';
    liveRouteRef.current = 'server';
    liveSourceKeyRef.current = '';
    userPausedRef.current = false;
    livePlaybackRecoveryRef.current = false;
    suppressPlayerPauseIntentRef.current = false;
    setLiveVideoLoading(false);
    cleanupPlayer(artPlayerRef, audioStateRef);
  };

  const retryPlayback = () => {
    doCleanup();
    setRetryVersion((version) => version + 1);
  };

  const {
    stopped: inactivityStopped,
    resume: resumeAfterInactivity,
    warning: inactivityWarning,
    continueWatching,
  } = useLiveInactivityStop({
    streamKey: videoUrl,
    isStreaming: () => artPlayerRef.current !== null,
    onStop: doCleanup,
  });

  const requestInitialLiveAutoplay = (video: HTMLVideoElement | null) => {
    if (!video || userPausedRef.current) return;
    const shouldMute =
      !mutedAutoplayRequestedRef.current && !audioStateRef.current;
    mutedAutoplayRequestedRef.current = true;
    const runtime = video.hls;
    requestLiveAutoplay(video, {
      muted: shouldMute,
      canRetryMuted: () =>
        artPlayerRef.current?.video === video &&
        !artPlayerRef.current.isDestroy &&
        video.hls === runtime &&
        !userPausedRef.current,
    });
  };

  useEffect(() => {
    let cancelled = false;
    let firstFrameReported = false;

    const beginLivePlaybackRecovery = (video: HTMLVideoElement | null) => {
      livePlaybackRecoveryRef.current = true;
      if (!video || userPausedRef.current) return;
      video.autoplay = true;
      video.playsInline = true;
    };

    const applyUserPauseIntent = (video: HTMLVideoElement | null) => {
      userPausedRef.current = true;
      if (!video) return;
      video.autoplay = false;
      video.removeAttribute('autoplay');
    };

    const preload = async () => {
      if (
        inactivityStopped ||
        loading ||
        !videoUrl ||
        !artRef.current ||
        !currentChannel
      ) {
        return;
      }

      try {
        const { Artplayer, Hls } = await getPlayerModules();

        if (cancelled || !artRef.current) return;

        const sourceKey = currentSourceRef.current?.key || '';
        liveSourceKeyRef.current = sourceKey;
        const type = await resolveLiveStreamType(videoUrl, sourceKey);

        if (cancelled || !artRef.current) return;

        const initialRoute = resolveInitialLiveRoute(videoUrl);
        liveStreamUrlRef.current = videoUrl;
        liveRouteRef.current = initialRoute;
        const targetUrl = buildLiveM3u8ProxyUrl({
          rawUrl: videoUrl,
          sourceKey,
          route: initialRoute,
        });

        if (type !== 'm3u8') {
          loadedUrlRef.current = '';
          liveRouteRef.current = 'server';
          cleanupPlayer(artPlayerRef, audioStateRef);
          setUnsupportedType(type);
          setLiveVideoLoading(false);
          return;
        }

        setUnsupportedType(null);

        if (artPlayerRef.current && loadedUrlRef.current === targetUrl) {
          return;
        }
        setPlaybackFailed(false);
        setRelayPaused(false);
        userPausedRef.current = false;
        livePlaybackRecoveryRef.current = false;
        suppressPlayerPauseIntentRef.current = false;

        const LiveHlsLoader = createHlsLoaderClass(
          Hls.DefaultConfig.loader as unknown as new (config: unknown) => {
            load: (...args: unknown[]) => void;
          },
          {
            rewriteContext: (context) => {
              const currentUrl = context.url;
              if (!currentUrl || !isLivePlaylistContextType(context.type)) {
                return;
              }

              context.url = rewriteLivePlaylistRequestUrl(currentUrl, {
                sourceKey: liveSourceKeyRef.current,
                route: liveRouteRef.current,
              });
            },
          },
        );

        const m3u8Loader = (video: HTMLVideoElement, url: string) => {
          const player = artPlayerRef.current;
          if (!player || player.isDestroy || player.video !== video) return;
          const managedVideo = getManagedVideo(video);
          runManagedVideoCleanup(managedVideo);
          destroyManagedHls(managedVideo);

          const hls = new Hls({
            ...createHlsConfig({
              lowLatencyMode: false,
              maxBufferLength: 60,
              maxMaxBufferLength: 120,
              backBufferLength: 30,
              minBufferLength: 12,
              maxBufferHole: 0.8,
              nudgeOffset: 0.2,
              nudgeMaxRetry: 10,
              liveSyncDurationCount: 4,
              liveMaxLatencyDurationCount: 10,
              initialLiveManifestSize: 3,
              startPosition: -1,
            }),
            manifestLoadingTimeOut: 8000,
            manifestLoadingMaxRetry: 5,
            manifestLoadingRetryDelay: 500,
            manifestLoadingMaxRetryTimeout: 4000,
            levelLoadingTimeOut: 8000,
            levelLoadingMaxRetry: 5,
            levelLoadingRetryDelay: 500,
            levelLoadingMaxRetryTimeout: 4000,
            fragLoadingTimeOut: 15000,
            fragLoadingMaxRetry: 8,
            fragLoadingRetryDelay: 500,
            fragLoadingMaxRetryTimeout: 4000,
            loader: LiveHlsLoader as unknown as typeof Hls.DefaultConfig.loader,
          });
          hls.loadSource(url);
          hls.attachMedia(video);
          managedVideo.hls = hls;

          let videoRuntimeCleaned = false;
          const recoveryController = createHlsFatalRecoveryController();
          const directRoute = liveRouteRef.current === 'browser';
          let directVerified = false;
          let routeFallbackRequested = false;

          // 直连起播前任何直连请求失败都立即改走服务器；起播后只有致命错误才回落
          const tryFallbackToServer = (data: any) => {
            if (!directRoute || routeFallbackRequested) return false;
            if (data?.type !== Hls.ErrorTypes.NETWORK_ERROR) return false;
            // 清单成功返回但内容未更新属于直播停滞，不是直连请求失败。
            if (data.details === 'playlistUnchangedError') return false;
            if (directVerified && !data.fatal) return false;
            const requestUrl = data.frag?.url ?? data.context?.url ?? data.url;
            if (!isDirectLiveRequestUrl(requestUrl)) return false;
            routeFallbackRequested = true;
            rememberLiveServerRoute(liveStreamUrlRef.current);
            setLiveRouteVersion((version) => version + 1);
            return true;
          };

          let alignedToLiveEdge = false;
          let stallRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
          const alignToLiveEdge = (force = false) => {
            if (alignedToLiveEdge && !force) return;
            const aligned = seekVideoToLiveEdge(video, hls);
            if (!aligned) return;
            alignedToLiveEdge = true;
          };

          const clearStallRecoveryTimer = () => {
            if (!stallRecoveryTimer) return;
            clearTimeout(stallRecoveryTimer);
            stallRecoveryTimer = null;
          };

          const handleVideoPause = () => {
            const userPause = shouldTreatLivePauseAsUserPause({
              explicitUserPause: userPausedRef.current,
              hasMediaError: Boolean(video.error),
              expectedAbort: isManagedVideoExpectedAbort(video),
              recoveryInProgress: livePlaybackRecoveryRef.current,
              runtimeCleaned: videoRuntimeCleaned,
            });
            if (!userPause) {
              if (!userPausedRef.current) {
                video.autoplay = true;
                video.playsInline = true;
              }
              return;
            }

            applyUserPauseIntent(video);
          };

          const handleVideoPlay = () => {
            if (!userPausedRef.current) return;
            userPausedRef.current = false;
            alignToLiveEdge(true);
          };

          const recoverLiveStall = () => {
            if (video.paused || video.ended) return;
            requestLiveAutoplay(video);
            if (stallRecoveryTimer) return;

            stallRecoveryTimer = setTimeout(() => {
              stallRecoveryTimer = null;
              if (
                video.paused ||
                video.ended ||
                video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
              ) {
                return;
              }

              const recoveryPosition = resolveLiveRecoveryPosition(
                video.currentTime,
                Number(hls.liveSyncPosition),
                readBufferedRanges(video.buffered),
              );
              if (recoveryPosition !== null) {
                video.currentTime = recoveryPosition;
              }
              if (!hls.loadingEnabled) {
                hls.startLoad(-1);
              }
              requestLiveAutoplay(video);
            }, LIVE_STALL_RECOVERY_DELAY_MS);
          };

          const handleLivePlaybackResumed = () => {
            if (videoRuntimeCleaned || artPlayerRef.current?.video !== video)
              return;
            if (!firstFrameReported) {
              firstFrameReported = true;
              callbacks.current.onFirstFrame?.(currentChannel, sourceKey);
            }
            setLiveVideoLoading(false);
            clearStallRecoveryTimer();
            livePlaybackRecoveryRef.current = false;
          };

          const handleLivePlaybackSeeked = () => {
            clearStallRecoveryTimer();
          };

          const handleLivePlaybackProgress = () => {
            recoveryController.handlePlaybackProgress(video.currentTime);
          };

          video.addEventListener('pause', handleVideoPause);
          video.addEventListener('play', handleVideoPlay);
          video.addEventListener('waiting', recoverLiveStall);
          video.addEventListener('stalled', recoverLiveStall);
          video.addEventListener('playing', handleLivePlaybackResumed);
          video.addEventListener('canplay', handleLivePlaybackResumed);
          video.addEventListener('seeked', handleLivePlaybackSeeked);
          video.addEventListener('timeupdate', handleLivePlaybackProgress);
          assignManagedVideoCleanup(video, () => {
            videoRuntimeCleaned = true;
            clearStallRecoveryTimer();
            recoveryController.dispose();
            video.removeEventListener('pause', handleVideoPause);
            video.removeEventListener('play', handleVideoPlay);
            video.removeEventListener('waiting', recoverLiveStall);
            video.removeEventListener('stalled', recoverLiveStall);
            video.removeEventListener('playing', handleLivePlaybackResumed);
            video.removeEventListener('canplay', handleLivePlaybackResumed);
            video.removeEventListener('seeked', handleLivePlaybackSeeked);
            video.removeEventListener('timeupdate', handleLivePlaybackProgress);
          });

          hls.on(Hls.Events.MANIFEST_PARSED, function () {
            if (!hls.loadingEnabled) {
              hls.startLoad(-1);
            }
            alignToLiveEdge();
            requestInitialLiveAutoplay(video);
          });

          hls.on(Hls.Events.LEVEL_UPDATED, function () {
            alignToLiveEdge();
            requestInitialLiveAutoplay(video);
          });

          hls.on(Hls.Events.FRAG_LOADED, function (_event: any, data: any) {
            directVerified = true;
            recoveryController.handleFragmentLoaded(data?.frag);
          });

          hls.on(Hls.Events.ERROR, function (_event: any, data: any) {
            if (videoRuntimeCleaned || artPlayerRef.current?.video !== video)
              return;
            const logResult = logHlsError(_event, data, {
              scope: 'live',
              sourceKey: liveSourceKeyRef.current,
              phase: 'live',
              expectedAbort:
                videoRuntimeCleaned || isManagedVideoExpectedAbort(video),
            });
            if (logResult.expectedAbort || tryFallbackToServer(data)) {
              return;
            }
            // 中转暂停期间重试无意义，首个被拒请求即停止并提示
            const relayRejected = isServerRelayPausedHlsError(data);
            if (relayRejected) {
              loadedUrlRef.current = '';
              cleanupPlayer(artPlayerRef, audioStateRef);
              setLiveVideoLoading(false);
              setRelayPaused(true);
              setPlaybackFailed(true);
              return;
            }

            if (!data.fatal) {
              return;
            }
            const recovery = recoveryController.recover(
              {
                startLoad: () => hls.startLoad(),
                recoverMediaError: () => {
                  beginLivePlaybackRecovery(video);
                  markManagedVideoExpectedAbort(video);
                  hls.recoverMediaError();
                },
                swapAudioCodec: () => hls.swapAudioCodec(),
              },
              data.type,
              Hls.ErrorTypes,
              data.frag,
            );
            if (recovery === 'recovering') {
              return;
            }
            // 整体销毁而非只停 hls：卡顿恢复会重新 startLoad，残留缓冲会在遮罩下继续出声，全屏时遮罩也看不到
            loadedUrlRef.current = '';
            cleanupPlayer(artPlayerRef, audioStateRef);
            setLiveVideoLoading(false);
            setPlaybackFailed(true);
            callbacks.current.onPlaybackFailed?.(currentChannel, sourceKey);
          });
        };

        if (artPlayerRef.current) {
          setLiveVideoLoading(true);
          const activeVideo = artPlayerRef.current.video;
          beginLivePlaybackRecovery(activeVideo);
          markManagedVideoExpectedAbort(activeVideo);
          suppressPlayerPauseIntentRef.current = true;
          try {
            artPlayerRef.current.switch = targetUrl;
          } finally {
            suppressPlayerPauseIntentRef.current = false;
          }
          if (activeVideo) {
            ensureVideoSource(activeVideo, targetUrl);
          }
          loadedUrlRef.current = targetUrl;
          return;
        }

        const customType = { m3u8: m3u8Loader };
        configureArtplayerStatics(Artplayer);

        artPlayerRef.current = new Artplayer({
          container: artRef.current,
          url: targetUrl,
          ...createArtPlayerConfig({
            isLive: true,
            muted: audioStateRef.current?.muted ?? true,
            setting: true,
            aspectRatio: true,
            screenshot: true,
            moreVideoAttr: {
              preload: 'metadata',
              autoplay: true,
              muted: audioStateRef.current?.muted ?? true,
            },
          }),
          type,
          customType,
          controls: createPlayerFullscreenControls(),
          contextmenu: createArtPlayerContextmenus(),
        });
        const player = artPlayerRef.current;
        if (!player) return;
        // Artplayer 会优先读取自身存储的音量，且忽略配置中的 0；以本次会话选择为准。
        if (audioStateRef.current) {
          const { muted, volume } = audioStateRef.current;
          player.video.muted = muted;
          player.video.defaultMuted = muted;
          player.video.volume = volume;
        }
        // 内建重连会延迟重设 URL，绕过受管恢复的次数上限。
        player.off('video:error');
        bindPlayerHoverControls(artPlayerRef.current);
        bindPlayerMobileControls(artPlayerRef.current, {
          enableLongPressFastForward: false,
        });
        loadedUrlRef.current = targetUrl;

        const ap = artPlayerRef.current as unknown as {
          on(event: string, callback: (...args: unknown[]) => void): void;
          video: HTMLVideoElement;
        };
        ap.on('fullscreenWeb', (active) => setWebFullscreen(Boolean(active)));
        ap.on('ready', () => {
          livePlaybackRecoveryRef.current = false;
          requestInitialLiveAutoplay(ap.video);
        });
        ap.on('video:loadstart', () => {
          setLiveVideoLoading(true);
        });
        ap.on('video:loadeddata', () => {
          setLiveVideoLoading(false);
        });
        ap.on('video:canplay', () => {
          setLiveVideoLoading(false);
          livePlaybackRecoveryRef.current = false;
          requestInitialLiveAutoplay(ap.video);
        });
        ap.on('video:waiting', () => {
          setLiveVideoLoading(true, 700);
        });
        ap.on('video:error', () => {
          const activeVideo = ap.video;
          beginLivePlaybackRecovery(activeVideo);
          markManagedVideoExpectedAbort(activeVideo);
        });
        ap.on('pause', () => {
          if (suppressPlayerPauseIntentRef.current) return;
          applyUserPauseIntent(ap.video);
        });
        ap.on('error', (err: unknown) => {
          console.error('Live player error:', err);
        });

        if (artPlayerRef.current?.video) {
          ensureVideoSource(
            artPlayerRef.current.video as HTMLVideoElement,
            targetUrl,
          );
        }
      } catch (err) {
        if (cancelled) return;
        console.error('Live player init failed:', err);
        setLiveVideoLoading(false);
        setPlaybackFailed(true);
        callbacks.current.onPlaybackFailed?.(
          currentChannel,
          currentSourceRef.current?.key || '',
        );
      }
    };
    preload();

    return () => {
      cancelled = true;
    };
  }, [
    artRef,
    currentChannel,
    currentSourceRef,
    inactivityStopped,
    liveRouteVersion,
    loading,
    retryVersion,
    setLiveVideoLoading,
    setUnsupportedType,
    videoUrl,
  ]);

  useEffect(() => {
    return () => {
      clearLiveLoadingTimer();
      loadedUrlRef.current = '';
      liveRouteRef.current = 'server';
      liveSourceKeyRef.current = '';
      mutedAutoplayRequestedRef.current = false;
      userPausedRef.current = false;
      livePlaybackRecoveryRef.current = false;
      suppressPlayerPauseIntentRef.current = false;
      cleanupPlayer(artPlayerRef, audioStateRef);
    };
  }, [clearLiveLoadingTimer]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      clearLiveLoadingTimer();
      loadedUrlRef.current = '';
      liveRouteRef.current = 'server';
      liveSourceKeyRef.current = '';
      userPausedRef.current = false;
      livePlaybackRecoveryRef.current = false;
      suppressPlayerPauseIntentRef.current = false;
      cleanupPlayer(artPlayerRef, audioStateRef);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      clearLiveLoadingTimer();
      loadedUrlRef.current = '';
      liveRouteRef.current = 'server';
      liveSourceKeyRef.current = '';
      mutedAutoplayRequestedRef.current = false;
      userPausedRef.current = false;
      livePlaybackRecoveryRef.current = false;
      suppressPlayerPauseIntentRef.current = false;
      cleanupPlayer(artPlayerRef, audioStateRef);
    };
  }, [clearLiveLoadingTimer]);

  return {
    artPlayerRef,
    cleanupPlayer: doCleanup,
    playbackFailed,
    relayPaused,
    webFullscreen,
    retryPlayback,
    inactivityStopped,
    resumeAfterInactivity,
    inactivityWarning,
    continueWatching,
  };
}
