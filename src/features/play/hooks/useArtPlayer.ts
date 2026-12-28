import { useEffect, useRef } from 'react';

import type { UseArtPlayerParams } from '@/features/play/hooks/artPlayerTypes';
import { initializeArtPlayer } from '@/features/play/hooks/useArtPlayer.init';
import { syncNextEpisodeControl } from '@/features/play/lib/artPlayerSettings';
import { reloadDanmaku } from '@/features/play/lib/danmaku/attach';
import { buildDanmakuLoadContext } from '@/features/play/lib/danmaku/context';
import { usesSiteDanmakuOnly } from '@/features/play/lib/danmaku/external-policy';
import { setDanmakuLoadNoticeVisibility } from '@/features/play/lib/danmaku/load-notice';
import { getNextPlaybackEpisode } from '@/features/play/lib/playbackStartPolicy';
import { PlayerLoadingSessionState } from '@/features/play/lib/playerLoading';
import type { PlayerPrompt } from '@/features/play/lib/playerPrompt';
import { getVodRuntimeSourceUrl } from '@/features/play/lib/vodHlsRuntime';
import type { SourcePlaybackRoute } from '@/lib/proxy-modes';

export type { UseArtPlayerParams } from '@/features/play/hooks/artPlayerTypes';

export function useArtPlayer(params: UseArtPlayerParams) {
  const {
    artRef,
    videoUrl,
    loading,
    playbackRetryNonce,
    detail,
    currentEpisodeIndex,
    blockAdEnabled,
  } = params;
  const source = detail?.source;
  const id = detail?.id;
  const validEpisode = !!detail?.episodes?.[currentEpisodeIndex];

  const loadingSessionRef = useRef<PlayerLoadingSessionState>({
    pendingInitialResumeTarget: null,
    playbackStartNotified: false,
  });
  const recoveryWaitingRef = useRef(false);
  const autoAdvanceArmedRef = useRef(false);
  const autoAdvancedRef = useRef(false);
  const playerMediaKindRef = useRef<'hls' | 'native' | null>(null);
  const sessionEpisodeIndexRef = useRef<number | null>(null);
  const sessionMatchEpisodeIndexRef = useRef<number | null>(null);
  const playbackRouteRef = useRef<SourcePlaybackRoute | null>(null);
  const resumePromptHandledRef = useRef(false);
  const endPromptsRef = useRef<Pick<PlayerPrompt, 'hide'> | null>(null);
  const externalDanmakuRef = useRef<boolean | null>(null);
  const paramsRef = useRef(params);
  paramsRef.current = params;

  useEffect(() => {
    const latest = paramsRef.current;
    // 换源、切集与重试由页面直接打开加载层，同样要等恢复播放才能收起
    if (latest.isVideoLoading) recoveryWaitingRef.current = true;
    const player = latest.artPlayerRef.current;
    const externalDanmakuEnabled = !usesSiteDanmakuOnly(latest.detail);
    const previousExternal = externalDanmakuRef.current;
    externalDanmakuRef.current = externalDanmakuEnabled;
    setDanmakuLoadNoticeVisibility(player, !latest.isVideoLoading);
    if (!player) return;
    syncNextEpisodeControl(
      player,
      getNextPlaybackEpisode(latest.detail, latest.currentEpisodeIndex) !==
        null,
    );
    if (getVodRuntimeSourceUrl(player.video) !== latest.videoUrl) return;
    // 分组刷新可能移动绝对索引或补齐分组改变匹配索引；详情晚到也可能改变站内弹幕判定。均只更新弹幕身份，保留相同地址的播放。
    const latestContext = buildDanmakuLoadContext({
      detail: latest.detail,
      episodeIndex: latest.currentEpisodeIndex,
      fallbackTitle: latest.videoTitle,
    });
    const episodeMoved =
      sessionEpisodeIndexRef.current !== null &&
      sessionEpisodeIndexRef.current !== latestContext.episodeIndex;
    const matchIndexChanged =
      sessionMatchEpisodeIndexRef.current !== null &&
      sessionMatchEpisodeIndexRef.current !== latestContext.matchEpisodeIndex;
    const policyChanged =
      previousExternal !== null && previousExternal !== externalDanmakuEnabled;
    if (!episodeMoved && !matchIndexChanged && !policyChanged) return;
    sessionEpisodeIndexRef.current = latestContext.episodeIndex;
    sessionMatchEpisodeIndexRef.current = latestContext.matchEpisodeIndex;
    void reloadDanmaku(player, latestContext, latest.danmakuEnabledRef);
  });

  useEffect(() => {
    if (!videoUrl || loading || !artRef.current) return;
    const latest = paramsRef.current;
    if (!validEpisode) {
      latest.setError(`选集索引无效，当前共 ${latest.totalEpisodes} 集`);
      return;
    }

    let cancelled = false;
    autoAdvanceArmedRef.current = false;
    autoAdvancedRef.current = false;

    // 复用实例上的事件监听保留这些转发函数，详情刷新后仍消费最新回调。
    void initializeArtPlayer(
      {
        ...latest,
        handleNextEpisode: () => paramsRef.current.handleNextEpisode(),
        handleSkipConfigChange: (config) =>
          paramsRef.current.handleSkipConfigChange(config),
        saveCurrentPlayProgress: () =>
          paramsRef.current.saveCurrentPlayProgress(),
        reportPlaybackStats: (force) =>
          paramsRef.current.reportPlaybackStats?.(force),
        startPlaybackStatsSession: () =>
          paramsRef.current.startPlaybackStatsSession?.(),
        handlePlaybackStatsEvent: (event) =>
          paramsRef.current.handlePlaybackStatsEvent?.(event),
        onPlaybackStarted: () => paramsRef.current.onPlaybackStarted?.(),
        resolveStartDuration: (duration) =>
          paramsRef.current.resolveStartDuration?.(duration) ?? false,
        onSourceProxyFallbackStarted: () =>
          paramsRef.current.onSourceProxyFallbackStarted?.(),
        onPlaybackRecoveryExhausted: (reason, failureKind) =>
          paramsRef.current.onPlaybackRecoveryExhausted?.(
            reason,
            failureKind,
          ) ?? false,
        onPlaybackResourceDeferred: () =>
          paramsRef.current.onPlaybackResourceDeferred?.() ?? false,
        onPlaybackUrlForbidden: (url, signal) =>
          paramsRef.current.onPlaybackUrlForbidden?.(url, signal),
        onCurrentSourceVideoInfo: (info, context) =>
          paramsRef.current.onCurrentSourceVideoInfo?.(info, context),
        onDanmakuEnable: () => paramsRef.current.onDanmakuEnable?.(),
        onDanmakuEnabledChange: (enabled) =>
          paramsRef.current.onDanmakuEnabledChange?.(enabled),
        onLastEpisodeNearEnd: () =>
          paramsRef.current.onLastEpisodeNearEnd?.() ?? false,
        onLastEpisodeEnded: (manual) =>
          paramsRef.current.onLastEpisodeEnded?.(manual),
        onToggleFallbackFullscreen: latest.onToggleFallbackFullscreen
          ? () => paramsRef.current.onToggleFallbackFullscreen?.()
          : undefined,
        onPlayerReady: (player) => paramsRef.current.onPlayerReady?.(player),
      },
      {
        loadingSessionRef,
        recoveryWaitingRef,
        autoAdvanceArmedRef,
        autoAdvancedRef,
        playerMediaKindRef,
        sessionEpisodeIndexRef,
        sessionMatchEpisodeIndexRef,
        playbackRouteRef,
        resumePromptHandledRef,
        endPromptsRef,
        isCancelled: () =>
          cancelled ||
          paramsRef.current.loading ||
          paramsRef.current.videoUrl !== videoUrl ||
          paramsRef.current.detail?.source !== source ||
          paramsRef.current.detail?.id !== id ||
          paramsRef.current.playbackRetryNonce !== playbackRetryNonce ||
          paramsRef.current.blockAdEnabled !== blockAdEnabled,
      },
    );

    // 提示实例由异步初始化创建，清理时读取当前实例，也覆盖播放器复用。
    const hideCompletionPrompt = () => endPromptsRef.current?.hide();
    return () => {
      cancelled = true;
      hideCompletionPrompt();
      paramsRef.current.handlePlaybackStatsEvent?.('stop');
    };
  }, [
    videoUrl,
    artRef,
    blockAdEnabled,
    source,
    id,
    validEpisode,
    loading,
    playbackRetryNonce,
  ]);
}
