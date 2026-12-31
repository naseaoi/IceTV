import type Artplayer from 'artplayer';
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
} from 'react';

import type {
  PlaybackRequestMode,
  VideoLoadingStage,
} from '@/features/play/hooks/usePlayPageState';
import { shouldInheritCrossGroupProgress } from '@/features/play/lib/episodeGroups';
import {
  type SourceSwitchEpisodeAnchor,
  resolveActivePlayTime,
} from '@/features/play/lib/episodeResumePolicy';
import {
  getNextPlaybackEpisode,
  getPreviousPlaybackEpisode,
  resolveEpisodeSwitchResumeTime,
} from '@/features/play/lib/playbackStartPolicy';
import type { ResumeMode } from '@/features/play/lib/resumePlayback';
import type { EpisodeProgressEntry } from '@/lib/episode-progress';
import type { SearchResult, SkipConfig } from '@/lib/types';

interface UseEpisodeSwitchOptions {
  artPlayerRef: RefObject<Artplayer | null>;
  detailRef: RefObject<SearchResult | null>;
  currentEpisodeIndexRef: RefObject<number>;
  resumeTimeRef: RefObject<number | null>;
  resumeModeRef: RefObject<ResumeMode>;
  stableCurrentTimeRef: RefObject<number>;
  clearTargetEpisodeProgressRef: RefObject<boolean>;
  sourceSwitchEpisodeAnchorRef: RefObject<SourceSwitchEpisodeAnchor | null>;
  playbackRequestModeRef: RefObject<PlaybackRequestMode>;
  doSaveCurrentProgress: (
    immediate?: boolean,
    leavingForNext?: boolean,
  ) => void | Promise<unknown>;
  getEpisodeEntry: (episodeIndex: number) => EpisodeProgressEntry | undefined;
  skipConfigRef: RefObject<SkipConfig>;
  setError: Dispatch<SetStateAction<string | null>>;
  setIsVideoLoading: Dispatch<SetStateAction<boolean>>;
  setVideoLoadingStage: Dispatch<SetStateAction<VideoLoadingStage>>;
  setVideoLoadingAttempt: Dispatch<SetStateAction<number>>;
  setRealtimeLoadSpeed: Dispatch<SetStateAction<string>>;
  setCurrentEpisodeIndex: Dispatch<SetStateAction<number>>;
}

interface EpisodeSwitchHandlers {
  switchEpisode: (targetEpisodeIndex: number) => void;
  handleEpisodeChange: (episodeNumber: number) => void;
  handlePreviousEpisode: () => void;
  handleNextEpisode: () => void;
}

export function useEpisodeSwitch({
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
}: UseEpisodeSwitchOptions): EpisodeSwitchHandlers {
  const switchEpisode = useCallback(
    (targetEpisodeIndex: number) => {
      const d = detailRef.current;
      if (!d?.episodes || targetEpisodeIndex < 0) {
        return;
      }

      if (targetEpisodeIndex >= d.episodes.length) {
        return;
      }

      if (targetEpisodeIndex === currentEpisodeIndexRef.current) {
        return;
      }

      // 同一集切换线路时继承实时位置，须在保存离开集、重置时间之前取
      const crossGroup = shouldInheritCrossGroupProgress(
        d,
        currentEpisodeIndexRef.current,
        targetEpisodeIndex,
      );
      const crossGroupResumeTime = crossGroup
        ? Math.floor(
            resolveActivePlayTime({
              targetEpisodePending: clearTargetEpisodeProgressRef.current,
              playerCurrentTime: artPlayerRef.current?.currentTime || 0,
              pendingResumeTime: resumeTimeRef.current,
              stableCurrentTime: stableCurrentTimeRef.current,
            }),
          )
        : 0;

      // 保存会同步更新本地每集进度表，之后再查目标集；跨分组的同一集仍以正在看的位置为准
      doSaveCurrentProgress(
        true,
        targetEpisodeIndex ===
          getNextPlaybackEpisode(d, currentEpisodeIndexRef.current),
      );
      const inheritedResumeTime = resolveEpisodeSwitchResumeTime({
        crossGroupResumeTime,
        entry: getEpisodeEntry(targetEpisodeIndex),
        skipConfig: skipConfigRef.current,
      });
      sourceSwitchEpisodeAnchorRef.current = null;
      playbackRequestModeRef.current = 'episode';
      clearTargetEpisodeProgressRef.current = true;
      stableCurrentTimeRef.current = 0;
      resumeTimeRef.current = inheritedResumeTime > 1 ? inheritedResumeTime : 0;
      resumeModeRef.current = inheritedResumeTime > 1 ? 'forced' : null;
      currentEpisodeIndexRef.current = targetEpisodeIndex;

      setError(null);
      setIsVideoLoading(true);
      setVideoLoadingStage('episodeChanging');
      setVideoLoadingAttempt((prev) => prev + 1);
      setRealtimeLoadSpeed('正在切换剧集...');
      setCurrentEpisodeIndex(targetEpisodeIndex);
    },
    [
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
    ],
  );

  const handleEpisodeChange = useCallback(
    (episodeNumber: number) => {
      switchEpisode(episodeNumber);
    },
    [switchEpisode],
  );

  const handlePreviousEpisode = useCallback(() => {
    const prev = getPreviousPlaybackEpisode(
      detailRef.current,
      currentEpisodeIndexRef.current,
    );
    if (prev !== null) switchEpisode(prev);
  }, [switchEpisode, detailRef, currentEpisodeIndexRef]);

  const handleNextEpisode = useCallback(() => {
    const next = getNextPlaybackEpisode(
      detailRef.current,
      currentEpisodeIndexRef.current,
    );
    if (next !== null) switchEpisode(next);
  }, [switchEpisode, detailRef, currentEpisodeIndexRef]);

  return {
    switchEpisode,
    handleEpisodeChange,
    handlePreviousEpisode,
    handleNextEpisode,
  };
}
