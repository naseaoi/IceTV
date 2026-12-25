import type Artplayer from 'artplayer';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type { PlaybackRequestMode } from '@/features/play/hooks/usePlayPageState';
import type { WakeLockSentinel } from '@/features/play/lib/playTypes';
import type { ResumeMode } from '@/features/play/lib/resumePlayback';
import type { VodPlaybackIntent } from '@/features/play/lib/vodPlaybackIntent';
import type { PlaybackStatsEvent } from '@/features/playback-stats/hooks/usePlaybackStatsReporter';
import type {
  SearchResult,
  SkipConfig,
  SourcePlayFailureKind,
} from '@/lib/types';

export type CurrentSourceVideoInfo = {
  quality: string;
  loadSpeed?: string;
  pingTime?: number;
};

export type CurrentSourceVideoInfoContext = {
  source: string;
  id: string;
  videoUrl: string;
};

export interface UseArtPlayerParams {
  artRef: MutableRefObject<HTMLDivElement | null>;
  artPlayerRef: MutableRefObject<Artplayer | null>;
  videoUrl: string;
  videoCover: string;
  videoTitle: string;
  loading: boolean;
  isVideoLoading: boolean;
  playbackRetryNonce: number;
  detail: SearchResult | null;
  currentEpisodeIndex: number;
  totalEpisodes: number;
  blockAdEnabled: boolean;
  blockAdEnabledRef: MutableRefObject<boolean>;
  autoPlayNextEnabled: boolean;
  autoPlayNextEnabledRef: MutableRefObject<boolean>;
  setAutoPlayNextEnabled: Dispatch<SetStateAction<boolean>>;
  skipConfigRef: MutableRefObject<SkipConfig>;
  resumeTimeRef: MutableRefObject<number | null>;
  resumeModeRef: MutableRefObject<ResumeMode>;
  allowAutoResumeRef: MutableRefObject<boolean>;
  stableCurrentTimeRef: MutableRefObject<number>;
  clearTargetEpisodeProgressRef: MutableRefObject<boolean>;
  playbackRequestModeRef: MutableRefObject<PlaybackRequestMode>;
  lastVolumeRef: MutableRefObject<number>;
  lastPlaybackRateRef: MutableRefObject<number>;
  lastSkipCheckRef: MutableRefObject<number>;
  lastSaveTimeRef: MutableRefObject<number>;
  detailRef: MutableRefObject<SearchResult | null>;
  currentEpisodeIndexRef: MutableRefObject<number>;
  wakeLockRef: MutableRefObject<WakeLockSentinel | null>;
  setError: Dispatch<SetStateAction<string | null>>;
  setIsVideoLoading: Dispatch<SetStateAction<boolean>>;
  setIsPlaying: Dispatch<SetStateAction<boolean>>;
  setRealtimeLoadSpeed: Dispatch<SetStateAction<string>>;
  setBlockAdEnabled: Dispatch<SetStateAction<boolean>>;
  handleNextEpisode: () => void;
  handleSkipConfigChange: (newConfig: SkipConfig) => Promise<void>;
  saveCurrentPlayProgress: () => void;
  reportPlaybackStats?: (force?: boolean) => void;
  startPlaybackStatsSession?: () => void;
  handlePlaybackStatsEvent?: (event: PlaybackStatsEvent) => void;
  requestWakeLock: () => Promise<void>;
  releaseWakeLock: () => Promise<void>;
  cleanupPlayer: () => void;
  danmakuEnabledRef: MutableRefObject<boolean>;
  onDanmakuEnabledChange?: (enabled: boolean) => void;
  onPlaybackStarted?: () => void;
  startStateRef?: MutableRefObject<
    import('@/features/play/lib/playbackStartState').PlaybackStartState
  >;
  resolveStartDuration?: (duration: number) => boolean;
  onDanmakuEnable?: () => void;
  playbackIntentRef?: MutableRefObject<VodPlaybackIntent>;
  onSourceProxyFallbackStarted?: () => void;
  // 返回 true 表示已自动换源接手，播放器不再展示当前源失败
  onPlaybackRecoveryExhausted?: (
    reason: string,
    failureKind: SourcePlayFailureKind,
  ) => boolean;
  // 返回 true 表示页面已接管资源暂缓终态，运行时沿用该展示与重试入口。
  onPlaybackResourceDeferred?: () => boolean;
  onPlaybackUrlForbidden?: (
    url: string,
    signal: AbortSignal,
  ) => Promise<boolean | 'deferred'> | undefined;
  onCurrentSourceVideoInfo?: (
    info: CurrentSourceVideoInfo,
    context: CurrentSourceVideoInfoContext,
  ) => void;
  // 接近末集结尾时申请轻提示；页面负责连载判断与一次性展示资格。
  onLastEpisodeNearEnd?: () => boolean;
  // 最后一集真正播完（含跳片尾停在结尾）或用户主动打开观影小结时调用
  onLastEpisodeEnded?: (manual?: boolean) => void;
  onToggleFallbackFullscreen?: () => void;
  // 跟随观影室房主：换集、片头片尾、倍速与完结提示都由房主决定
  followerRef?: MutableRefObject<boolean>;
  onPlayerReady?: (player: Artplayer) => void;
}
