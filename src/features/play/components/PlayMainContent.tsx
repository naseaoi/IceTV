import type Artplayer from 'artplayer';
import {
  AlertTriangle,
  ArrowLeftRight,
  LockKeyhole,
  RefreshCw,
} from 'lucide-react';
import { RefObject, useCallback, useEffect, useRef, useState } from 'react';

import { PlayerPageLayout } from '@/components/PlayerPageLayout';
import PlayerStateOverlay, {
  PLAYER_OVERLAY_PRIMARY_BUTTON_CLASS,
  PLAYER_OVERLAY_SECONDARY_BUTTON_CLASS,
} from '@/components/PlayerStateOverlay';
import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import EpisodeSelector from '@/features/play/components/EpisodeSelector';
import { EnterVerticalButton } from '@/features/play/components/vertical/EnterVerticalButton';
import { VerticalImmersiveOverlay } from '@/features/play/components/vertical/VerticalImmersiveOverlay';
import { WatchingCountBadge } from '@/features/play/components/WatchingCountBadge';
import type {
  SourceRecommendation,
  VideoLoadingStage,
} from '@/features/play/hooks/usePlayPageState';
import { useVerticalImmersive } from '@/features/play/hooks/useVerticalImmersive';
import type { VodDownloadControl } from '@/features/play/hooks/useVodDownload';
import type { DanmakuReloadHandler } from '@/features/play/lib/danmaku/types';
import type { EpisodeProgressView } from '@/features/play/lib/episodeProgress';
import {
  getNextPlaybackEpisode,
  getPreviousPlaybackEpisode,
} from '@/features/play/lib/playbackStartPolicy';
import {
  type VodStartupProgress,
  describeVodStartupState,
  getVodStartupNow,
  getVodStartupProgress,
} from '@/features/play/lib/playerLoading';
import type { SourcePlaybackDisplay } from '@/features/play/lib/playTypes';
import { VIDEO_LOADING_STAGE_CONFIG } from '@/features/play/lib/videoLoadingStage';
import { isVodRuntimeWaitingForResource } from '@/features/play/lib/vodHlsRuntime';
import type { VodPlaybackIntent } from '@/features/play/lib/vodPlaybackIntent';
import {
  resolveVodStartupTimeouts,
  VOD_STARTUP_PROGRESS_POLL_MS,
} from '@/features/play/lib/vodSourcePlaybackPolicy';
import { PartyInviteViewersDialog } from '@/features/watch-party/components/PartyInviteViewersDialog';
import { usePlayWatchPartyActions } from '@/features/watch-party/hooks/usePlayWatchPartyActions';
import type { PartyPlaybackInput } from '@/features/watch-party/types';
import { useBackNavigation } from '@/hooks/useBackNavigation';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import {
  getDisplayEpisodeCount,
  getEpisodeDisplayNumber,
} from '@/lib/episode-groups';
import { SearchResult } from '@/lib/types';

interface PlayMainContentProps {
  videoTitle: string;
  totalEpisodes: number;
  detail: SearchResult | null;
  portraitHint: boolean;
  detailLoading: boolean;
  currentEpisodeIndex: number;
  episodeProgress?: (EpisodeProgressView | null)[];
  isEpisodeSelectorCollapsed: boolean;
  setIsEpisodeSelectorCollapsed: (collapsed: boolean) => void;
  artRef: RefObject<HTMLDivElement | null>;
  artPlayerRef?: RefObject<Artplayer | null>;
  artPlayer?: Artplayer | null;
  fullscreenIntent?: boolean;
  rotationFullscreen?: boolean;
  onClearFullscreenIntent?: () => void;
  danmakuEnabled?: boolean;
  onToggleDanmaku?: () => void;
  onSendDanmaku?: (text: string) => Promise<boolean>;
  isVideoLoading: boolean;
  startupMessage?: string;
  videoLoadingStage: VideoLoadingStage;
  videoLoadingAttempt: number;
  realtimeLoadSpeed: string;
  authRecoveryVisible: boolean;
  authRecoveryReasonMessage: string;
  onReloginAndRecover: () => void;
  onDismissAuthRecovery: () => void;
  onEpisodeChange: (episodeNumber: number) => void;
  onRetryPlayback: () => void;
  onOpenSources: () => void;
  openSourcesRequest: number;
  onSourceChange: (newSource: string, newId: string, newTitle: string) => void;
  currentSource: string;
  currentId: string;
  sourceSwitchTarget?: SourcePlaybackDisplay | null;
  searchTitle: string;
  availableSources: SearchResult[];
  sourceSearchLoading: boolean;
  sourceSearchError: string | null;
  precomputedVideoInfo: Map<
    string,
    { quality: string; loadSpeed: string; pingTime: number }
  >;
  sourceRecommendation?: SourceRecommendation | null;
  onDismissSourceRecommendation?: () => void;
  videoYear: string;
  viewerCount: number;
  favorited: boolean;
  favoriteStatus?: 'loading' | 'error';
  onToggleFavorite: () => void;
  download?: VodDownloadControl | null;
  videoCover: string;
  videoDoubanId: number;
  onSourceDetailFetched?: (updated: SearchResult) => void;
  onAddSources?: (newSources: SearchResult[]) => void;
  onDanmakuReload?: DanmakuReloadHandler;
  onDanmakuHeatmapChange?: (enabled: boolean) => void;
  // 返回 true 表示已切换线路或自动换源，继续显示加载而不进入超时状态
  onLoadingTimeout?: () => boolean | void;
  playbackError?: string | null;
  playbackIntentRef?: RefObject<VodPlaybackIntent>;
  samplePlayback?: () => Omit<PartyPlaybackInput, 'seq'> | null;
  onTogglePartyChat?: () => void;
  openPartyChatRequest?: number;
  // 聊天已打开或已开启消息飘屏时为 true，不记未读
  partyChatViewing?: boolean;
}

const SOURCE_RECOMMENDATION_AUTO_DISMISS_MS = 5000;

export function buildLoadingTimeoutMessage(
  timeoutSeconds: number,
  totalLimit = false,
): string {
  return totalLimit
    ? `媒体加载已达 ${timeoutSeconds} 秒，仍未能起播`
    : `媒体加载已连续 ${timeoutSeconds} 秒无进展，源站响应超时`;
}

function RetryPlaybackButton({ onRetry }: { onRetry: () => void }) {
  return (
    <button
      type='button'
      onClick={onRetry}
      className={PLAYER_OVERLAY_PRIMARY_BUTTON_CLASS}
    >
      <RefreshCw className='h-3.5 w-3.5 sm:h-4 sm:w-4' />
      <span>继续尝试</span>
    </button>
  );
}

function OpenSourcesButton({ onOpenSources }: { onOpenSources: () => void }) {
  return (
    <button
      type='button'
      onClick={onOpenSources}
      className={PLAYER_OVERLAY_SECONDARY_BUTTON_CLASS}
    >
      <ArrowLeftRight className='h-3.5 w-3.5 sm:h-4 sm:w-4' />
      <span>选择其他源</span>
    </button>
  );
}

function PlayLoadingOverlay({
  visible,
  loadingTimedOut,
  startupMessage,
  videoLoadingStage,
  realtimeLoadSpeed,
  timeoutSeconds,
  totalLimit,
  onRetry,
  onOpenSources,
}: {
  visible: boolean;
  loadingTimedOut: boolean;
  startupMessage?: string;
  videoLoadingStage: VideoLoadingStage;
  realtimeLoadSpeed: string;
  timeoutSeconds: number;
  totalLimit: boolean;
  onRetry: () => void;
  onOpenSources: () => void;
}) {
  const stageConfig = VIDEO_LOADING_STAGE_CONFIG[videoLoadingStage];

  if (loadingTimedOut) {
    return (
      <PlayerStateOverlay
        visible={visible}
        zClassName='z-[500]'
        icon={<AlertTriangle />}
        title={stageConfig.timeoutTitle}
        message={buildLoadingTimeoutMessage(timeoutSeconds, totalLimit)}
      >
        <RetryPlaybackButton onRetry={onRetry} />
        <OpenSourcesButton onOpenSources={onOpenSources} />
      </PlayerStateOverlay>
    );
  }

  // 状态文案与标题重复时（如「正在切换剧集...」）不再显示第二行
  const detail =
    realtimeLoadSpeed &&
    realtimeLoadSpeed.replace(/[.…]+$/, '') !== stageConfig.title
      ? realtimeLoadSpeed
      : undefined;

  return (
    <PlayerStateOverlay
      visible={visible}
      zClassName='z-[500]'
      loading
      animateEnter={false}
      title={startupMessage || stageConfig.title}
      message={startupMessage ? undefined : detail}
    />
  );
}

function PlaybackErrorOverlay({
  message,
  onRetry,
  onOpenSources,
}: {
  message: string;
  onRetry: () => void;
  onOpenSources: () => void;
}) {
  return (
    <PlayerStateOverlay
      zClassName='z-[510]'
      icon={<AlertTriangle />}
      title={message}
    >
      <RetryPlaybackButton onRetry={onRetry} />
      <OpenSourcesButton onOpenSources={onOpenSources} />
    </PlayerStateOverlay>
  );
}

function AuthRecoveryOverlay({
  message,
  onReloginAndRecover,
  onDismissAuthRecovery,
}: {
  message: string;
  onReloginAndRecover: () => void;
  onDismissAuthRecovery: () => void;
}) {
  return (
    <PlayerStateOverlay
      zClassName='z-[520]'
      icon={<LockKeyhole />}
      tone='neutral'
      title='登录状态异常'
      message={message}
    >
      <button
        type='button'
        onClick={onReloginAndRecover}
        className={PLAYER_OVERLAY_PRIMARY_BUTTON_CLASS}
      >
        去登录并恢复播放
      </button>
      <button
        type='button'
        onClick={onDismissAuthRecovery}
        className={PLAYER_OVERLAY_SECONDARY_BUTTON_CLASS}
      >
        稍后处理
      </button>
    </PlayerStateOverlay>
  );
}

export function PlayMainContent(props: PlayMainContentProps) {
  const {
    videoTitle,
    totalEpisodes,
    detail,
    portraitHint,
    detailLoading,
    currentEpisodeIndex,
    episodeProgress,
    isEpisodeSelectorCollapsed,
    setIsEpisodeSelectorCollapsed,
    artRef,
    artPlayerRef,
    artPlayer,
    fullscreenIntent,
    rotationFullscreen,
    onClearFullscreenIntent,
    danmakuEnabled = false,
    onToggleDanmaku,
    onSendDanmaku,
    isVideoLoading,
    startupMessage,
    videoLoadingStage,
    videoLoadingAttempt,
    authRecoveryVisible,
    authRecoveryReasonMessage,
    onReloginAndRecover,
    onDismissAuthRecovery,
    onEpisodeChange,
    onRetryPlayback,
    onOpenSources,
    openSourcesRequest,
    onSourceChange,
    currentSource,
    currentId,
    sourceSwitchTarget,
    searchTitle,
    availableSources,
    sourceSearchLoading,
    sourceSearchError,
    precomputedVideoInfo,
    sourceRecommendation,
    onDismissSourceRecommendation,
    videoYear,
    viewerCount,
    favorited,
    favoriteStatus,
    onToggleFavorite,
    download,
    videoCover,
    videoDoubanId,
    onSourceDetailFetched,
    onAddSources,
    onDanmakuReload,
    onDanmakuHeatmapChange,
    onLoadingTimeout,
    realtimeLoadSpeed,
    playbackError,
    playbackIntentRef,
    samplePlayback,
    onTogglePartyChat,
    openPartyChatRequest,
    partyChatViewing,
  } = props;

  const loadingAttemptKey = JSON.stringify([
    currentSource,
    currentId,
    videoLoadingAttempt,
  ]);
  const [timedOutAttempt, setTimedOutAttempt] = useState<string | null>(null);
  const loadingTimedOut = timedOutAttempt === loadingAttemptKey;
  const [totalLimitReached, setTotalLimitReached] = useState(false);
  const runtimeConfig = useRuntimeConfig();
  const { idleMs: loadingTimeoutMs, totalMs: totalLoadingTimeoutMs } =
    resolveVodStartupTimeouts(
      currentSource,
      runtimeConfig.VOD_PAGE_TIMEOUT_SECONDS,
      runtimeConfig.VOD_FRAGMENT_TIMEOUT_SECONDS,
    );
  const settledStartupProgressRef = useRef<VodStartupProgress | null>(null);
  const onLoadingTimeoutRef = useRef(onLoadingTimeout);
  const onDismissSourceRecommendationRef = useRef(
    onDismissSourceRecommendation,
  );
  const loadingStatusText = realtimeLoadSpeed;

  useEffect(() => {
    onLoadingTimeoutRef.current = onLoadingTimeout;
  }, [onLoadingTimeout]);

  useEffect(() => {
    onDismissSourceRecommendationRef.current = onDismissSourceRecommendation;
  }, [onDismissSourceRecommendation]);

  // 普通首次加载的详情、历史恢复由 loading 门禁隔离，不计入媒体起播无进展超时
  const startupLocked = detailLoading || currentEpisodeIndex < 0;
  const watchParty = usePlayWatchPartyActions({
    ready: !detailLoading && Boolean(detail),
    viewerCount,
    samplePlayback,
  });

  useEffect(() => {
    // 网页全屏会把播放器节点移到 body，优先从实例读取 video，避免监控失盲
    const resolveActiveVideo = () =>
      (artPlayerRef?.current?.video as HTMLVideoElement | undefined) ??
      artRef.current?.querySelector('video') ??
      null;
    if (!isVideoLoading || playbackError || startupLocked) {
      // 换集、重试后到新运行时登记进度前，video 上仍挂着上一轮的进度，按它计时会把已播时长算成起播耗时
      const video = resolveActiveVideo();
      settledStartupProgressRef.current = video
        ? getVodStartupProgress(video)
        : null;
      setTimedOutAttempt(null);
      return;
    }
    setTimedOutAttempt(null);
    setTotalLimitReached(false);
    // 无运行时的准备阶段用一个无进展窗口兜底；已登记的源尝试同时受总预算约束。
    const effectStartedAt = getVodStartupNow();
    const fallbackProgress = {
      sourceKey: '',
      startedAt: effectStartedAt,
      lastProgressAt: effectStartedAt,
    };
    let lastCheckAt = effectStartedAt;
    let wasWaiting = false;
    let wasRecovering: boolean | null = null;
    let lastMediaTime = resolveActiveVideo()?.currentTime ?? 0;
    let lastRuntimeProgressAt: number | null = null;
    let expiredProgress: ReturnType<typeof getVodStartupProgress> = null;
    const intent = playbackIntentRef?.current;
    const timer = setInterval(() => {
      if (intent !== playbackIntentRef?.current || document.hidden) return;
      const video = resolveActiveVideo();
      const runtimeProgress = video ? getVodStartupProgress(video) : null;
      const attempt = playbackIntentRef?.current.activeSource;
      const now = getVodStartupNow();
      const validRuntime =
        runtimeProgress &&
        (!runtimeProgress.sourceKey ||
          runtimeProgress.sourceKey === currentSource);
      const waiting = !!(
        video &&
        validRuntime &&
        isVodRuntimeWaitingForResource(video)
      );
      const recovering = !!(
        validRuntime &&
        (runtimeProgress.playbackStarted ||
          runtimeProgress === settledStartupProgressRef.current)
      );
      if (recovering && wasRecovering === false) {
        fallbackProgress.startedAt = now;
        fallbackProgress.lastProgressAt = now;
        lastCheckAt = now;
      }
      wasRecovering = recovering;
      if (waiting || wasWaiting) {
        const elapsed = now - lastCheckAt;
        fallbackProgress.startedAt += elapsed;
        fallbackProgress.lastProgressAt += elapsed;
        lastRuntimeProgressAt = runtimeProgress?.lastProgressAt ?? null;
      }
      lastCheckAt = now;
      wasWaiting = waiting;
      if (waiting) return;
      // 起播后的加载态只观察停滞，播放推进和真实下载进展续期；不再读取起播总预算。
      if (recovering && video) {
        if (
          video.currentTime > lastMediaTime ||
          (lastRuntimeProgressAt !== null &&
            runtimeProgress.lastProgressAt > lastRuntimeProgressAt)
        ) {
          fallbackProgress.lastProgressAt = now;
        }
        lastMediaTime = video.currentTime;
        lastRuntimeProgressAt = runtimeProgress.lastProgressAt;
      }
      const attemptTimeouts = resolveVodStartupTimeouts(
        attempt?.source || currentSource,
        runtimeConfig.VOD_PAGE_TIMEOUT_SECONDS,
        runtimeConfig.VOD_FRAGMENT_TIMEOUT_SECONDS,
      );
      const progress =
        !recovering &&
        runtimeProgress &&
        runtimeProgress !== settledStartupProgressRef.current &&
        (!runtimeProgress.sourceKey ||
          runtimeProgress.sourceKey === currentSource)
          ? runtimeProgress
          : fallbackProgress;
      if (progress === expiredProgress) return;
      const startedAt = recovering
        ? progress.startedAt
        : (attempt?.startedAt ?? progress.startedAt);
      // 首条线路最多占用总预算减去一个窗口，保证回落仍有完整的无进展窗口。
      const totalBudget =
        attemptTimeouts.totalMs -
        (attempt?.allowAutoFallback && !attempt.routeSwitched
          ? attemptTimeouts.idleMs
          : 0);
      const totalLimit = !recovering && now - startedAt >= totalBudget;
      if (!totalLimit && now - progress.lastProgressAt < attemptTimeouts.idleMs)
        return;
      expiredProgress = progress;
      console.warn('点播起播超时', {
        totalLimit,
        progressSource:
          progress === fallbackProgress ? 'fallback' : 'media-runtime',
        elapsedMs: Math.round(now - progress.startedAt),
        idleMs: Math.round(now - progress.lastProgressAt),
        videoLoadingStage,
        ...describeVodStartupState(video),
      });
      if (onLoadingTimeoutRef.current?.() === true) {
        return;
      }
      setTotalLimitReached(totalLimit);
      setTimedOutAttempt(loadingAttemptKey);
    }, VOD_STARTUP_PROGRESS_POLL_MS);
    return () => clearInterval(timer);
  }, [
    artPlayerRef,
    artRef,
    currentSource,
    loadingAttemptKey,
    isVideoLoading,
    startupLocked,
    videoLoadingStage,
    videoLoadingAttempt,
    playbackError,
    loadingTimeoutMs,
    totalLoadingTimeoutMs,
    playbackIntentRef,
    runtimeConfig.VOD_PAGE_TIMEOUT_SECONDS,
    runtimeConfig.VOD_FRAGMENT_TIMEOUT_SECONDS,
  ]);

  useEffect(() => {
    if (!sourceRecommendation || playbackError) return;
    const timer = window.setTimeout(() => {
      onDismissSourceRecommendationRef.current?.();
    }, SOURCE_RECOMMENDATION_AUTO_DISMISS_MS);

    return () => window.clearTimeout(timer);
  }, [sourceRecommendation, playbackError]);

  const { immersive, canReenter, switchToNormal, reenter } =
    useVerticalImmersive({
      artRef,
      artPlayerRef,
      artPlayer,
      source: currentSource,
      id: currentId,
      title: videoTitle,
      detail,
      portraitHint,
      fullscreenIntent,
      rotationFullscreen,
      onClearFullscreenIntent,
    });
  const goBack = useBackNavigation('/');
  const isMobileViewport = useIsMobileViewport();

  const [openEpisodesRequest, setOpenEpisodesRequest] = useState(0);
  const handleOpenEpisodes = useCallback(() => {
    setOpenEpisodesRequest((value) => value + 1);
  }, []);
  const [openReviewsRequest, setOpenReviewsRequest] = useState(0);
  const handleOpenReviews = useCallback(() => {
    setOpenReviewsRequest((value) => value + 1);
  }, []);
  const [openDanmakuRequest, setOpenDanmakuRequest] = useState(0);
  const handleOpenDanmakuSettings = useCallback(() => {
    setOpenDanmakuRequest((value) => value + 1);
  }, []);

  const sourcePlaybackDisplay: SourcePlaybackDisplay = sourceSwitchTarget ?? {
    source: currentSource,
    id: currentId,
    status: playbackError
      ? 'failed'
      : loadingTimedOut
        ? 'timeout'
        : isVideoLoading || detailLoading
          ? 'loading'
          : 'playing',
  };

  const displayEpisodeCount = detail
    ? getDisplayEpisodeCount(detail)
    : totalEpisodes;

  return (
    <>
      <PlayerPageLayout
        activePath='/play'
        title={videoTitle}
        titleFallback='影片标题'
        isPanelCollapsed={isEpisodeSelectorCollapsed}
        onTogglePanel={() =>
          setIsEpisodeSelectorCollapsed(!isEpisodeSelectorCollapsed)
        }
        artRef={artRef}
        titleSuffix={
          currentEpisodeIndex >= 0 && displayEpisodeCount > 1
            ? detail?.episodes_titles?.[currentEpisodeIndex] ||
              `第 ${getEpisodeDisplayNumber(detail?.episode_groups, currentEpisodeIndex, totalEpisodes)} 集`
            : null
        }
        titleActions={
          // 窄屏的入口在侧栏操作行，这里只服务平板竖持的宽屏标题栏
          canReenter && isMobileViewport === false ? (
            <EnterVerticalButton onClick={reenter} />
          ) : undefined
        }
        titleAside={
          viewerCount >= 2 ? (
            <WatchingCountBadge
              viewerCount={viewerCount}
              onInviteViewers={watchParty.inviteViewers}
              disabled={startupLocked || watchParty.creatingParty}
            />
          ) : undefined
        }
        immersive={immersive}
        onSwitchToNormal={switchToNormal}
        immersiveOverlay={
          <VerticalImmersiveOverlay
            artRef={artRef}
            artPlayerRef={artPlayerRef}
            videoTitle={videoTitle}
            totalEpisodes={totalEpisodes}
            displayEpisodeCount={displayEpisodeCount}
            episodesTitles={detail?.episodes_titles || []}
            episodeGroups={detail?.episode_groups}
            currentEpisodeIndex={currentEpisodeIndex}
            previousEpisodeIndex={getPreviousPlaybackEpisode(
              detail,
              currentEpisodeIndex,
            )}
            nextEpisodeIndex={getNextPlaybackEpisode(
              detail,
              currentEpisodeIndex,
            )}
            favorited={favorited}
            favoriteStatus={favoriteStatus}
            onToggleFavorite={onToggleFavorite}
            danmakuEnabled={danmakuEnabled}
            onToggleDanmaku={onToggleDanmaku}
            onSendDanmaku={onSendDanmaku}
            isVideoLoading={isVideoLoading}
            hasBlockingOverlay={Boolean(
              playbackError || authRecoveryVisible || loadingTimedOut,
            )}
            startupLocked={startupLocked}
            onEpisodeChange={onEpisodeChange}
            onOpenEpisodes={handleOpenEpisodes}
            onOpenSources={onOpenSources}
            onOpenReviews={handleOpenReviews}
            onTogglePartyChat={onTogglePartyChat}
            partyChatViewing={partyChatViewing}
            onOpenDanmakuSettings={handleOpenDanmakuSettings}
            onBack={goBack}
            onSwitchToNormal={switchToNormal}
          />
        }
        mobilePanelAlwaysVisible
        playerOverlay={
          <>
            <PlayLoadingOverlay
              visible={isVideoLoading && !playbackError}
              loadingTimedOut={loadingTimedOut}
              startupMessage={startupMessage}
              videoLoadingStage={videoLoadingStage}
              realtimeLoadSpeed={loadingStatusText}
              timeoutSeconds={
                (totalLimitReached ? totalLoadingTimeoutMs : loadingTimeoutMs) /
                1000
              }
              totalLimit={totalLimitReached}
              onRetry={onRetryPlayback}
              onOpenSources={onOpenSources}
            />
            {playbackError && (
              <PlaybackErrorOverlay
                message={playbackError}
                onRetry={onRetryPlayback}
                onOpenSources={onOpenSources}
              />
            )}
            {authRecoveryVisible && (
              <AuthRecoveryOverlay
                message={authRecoveryReasonMessage}
                onReloginAndRecover={onReloginAndRecover}
                onDismissAuthRecovery={onDismissAuthRecovery}
              />
            )}
            {/* 起播慢时最需要换源，提示须浮在加载遮罩（z-500）之上才能点击 */}
            {sourceRecommendation && !playbackError && (
              <div
                className='absolute right-3 top-3 z-[505] max-w-[min(22rem,calc(100%-1.5rem))] animate-menu-in-down rounded-xl bg-black/80 px-3 py-2 text-xs text-white shadow-lg ring-1 ring-white/10 sm:right-4 sm:top-4'
                // 竖屏时顶栏两侧有按钮且需避开刘海，提示放到顶栏下方
                style={
                  immersive
                    ? {
                        top: 'calc(max(0.75rem, env(safe-area-inset-top)) + 3rem)',
                      }
                    : undefined
                }
              >
                <div className='font-medium'>
                  发现更优源：{sourceRecommendation.sourceName}
                </div>
                <div className='mt-0.5 text-white/75'>
                  {sourceRecommendation.quality} ·{' '}
                  {sourceRecommendation.loadSpeed}
                </div>
                <div className='mt-1.5 flex items-center gap-3'>
                  <button
                    type='button'
                    disabled={startupLocked}
                    className='inline-flex items-center gap-1 font-medium text-brand-300 hover:text-brand-200 disabled:cursor-not-allowed disabled:opacity-50'
                    onClick={() => {
                      const { source, id, title } = sourceRecommendation;
                      onDismissSourceRecommendationRef.current?.();
                      onSourceChange(source, id, title);
                    }}
                  >
                    <ArrowLeftRight className='h-3.5 w-3.5' />
                    切换
                  </button>
                  <button
                    type='button'
                    className='text-white/60 hover:text-white/85'
                    onClick={() => onDismissSourceRecommendationRef.current?.()}
                  >
                    忽略
                  </button>
                </div>
              </div>
            )}
          </>
        }
        rightPanel={
          // 外壳提前挂载仅用于展示；首次决策仍拥有播放目标，完成前冻结面板操作。
          <fieldset
            disabled={startupLocked}
            className='contents [&_button:disabled]:cursor-not-allowed [&_button:disabled]:opacity-50'
          >
            <EpisodeSelector
              isEpisodeSelectorCollapsed={isEpisodeSelectorCollapsed}
              totalEpisodes={totalEpisodes}
              episodes_titles={detail?.episodes_titles || []}
              value={currentEpisodeIndex + 1}
              episodeProgress={episodeProgress}
              onChange={onEpisodeChange}
              onSourceChange={onSourceChange}
              currentSource={currentSource}
              currentId={currentId}
              sourcePlaybackDisplay={sourcePlaybackDisplay}
              videoTitle={videoTitle}
              searchKeyword={searchTitle}
              availableSources={availableSources}
              sourceSearchLoading={sourceSearchLoading}
              sourceSearchError={sourceSearchError}
              precomputedVideoInfo={precomputedVideoInfo}
              detail={detail}
              detailLoading={detailLoading}
              videoYear={videoYear}
              favorited={favorited}
              favoriteStatus={favoriteStatus}
              onToggleFavorite={onToggleFavorite}
              download={download}
              videoCover={videoCover}
              videoDoubanId={videoDoubanId}
              onSourceDetailFetched={onSourceDetailFetched}
              onAddSources={onAddSources}
              onDanmakuReload={onDanmakuReload}
              onDanmakuHeatmapChange={onDanmakuHeatmapChange}
              artPlayer={artPlayer}
              openSourcesRequest={openSourcesRequest}
              openEpisodesRequest={openEpisodesRequest}
              openReviewsRequest={openReviewsRequest}
              openDanmakuRequest={openDanmakuRequest}
              openPartyChatRequest={openPartyChatRequest}
              immersive={immersive}
              onEnterVertical={canReenter ? reenter : undefined}
              canCreateParty={watchParty.canCreateParty}
              creatingParty={watchParty.creatingParty}
              onCreateParty={watchParty.createParty}
              onInviteViewers={watchParty.inviteViewers}
            />
          </fieldset>
        }
      />
      <PartyInviteViewersDialog
        target={watchParty.inviteTarget}
        onCreate={watchParty.createParty}
        onClose={watchParty.closeInviteDialog}
      />
    </>
  );
}
