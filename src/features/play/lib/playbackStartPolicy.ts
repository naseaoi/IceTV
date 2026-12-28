import { hasUsableDuration } from '@/features/play/lib/resumePlayback';
import {
  getEpisodeGroupKind,
  resolveEpisodeGroupPosition,
} from '@/lib/episode-groups';
import type { EpisodeProgressEntry } from '@/lib/episode-progress';
import type { SearchResult, SkipConfig } from '@/lib/types';

import {
  isPlaybackFinished,
  resolveEpisodeProgressResumeTime,
} from './episodeProgress';

export function resolveEpisodeSwitchResumeTime({
  crossGroupResumeTime,
  entry,
  skipConfig,
}: {
  crossGroupResumeTime: number;
  entry: EpisodeProgressEntry | undefined;
  skipConfig: SkipConfig;
}): number {
  return crossGroupResumeTime > 1
    ? crossGroupResumeTime
    : resolveEpisodeProgressResumeTime(entry, skipConfig);
}

export const START_DETAIL_WAIT_MS = 5000;

export interface PlaybackStartTarget {
  episodeIndex: number;
  resumeTime: number;
  recordDuration?: number;
  knownEpisodeCount?: number;
}

export type PlaybackStartDecision =
  | {
      kind: 'play';
      episodeIndex: number;
      resumeTime: number;
      needsDuration: boolean;
    }
  | { kind: 'park'; episodeIndex: number; resumeTime: number }
  | { kind: 'wait' };

type EpisodeNavDetail = Pick<
  SearchResult,
  'episodes' | 'episode_groups' | 'episode_group_kind'
>;

export function getNextPlaybackEpisode(
  detail: EpisodeNavDetail | null,
  index: number,
  knownEpisodeCount = 0,
): number | null {
  if (!detail || index < 0 || index + 1 >= detail.episodes.length) return null;
  const group = resolveEpisodeGroupPosition(
    detail.episode_groups,
    index,
    detail.episodes.length,
  );
  if (
    group &&
    group.episodeOffset + 1 === group.groupCount &&
    (knownEpisodeCount > group.groupCount ||
      getEpisodeGroupKind(detail) !== 'seasons')
  ) {
    return null;
  }
  return index + 1;
}

export function getPreviousPlaybackEpisode(
  detail: EpisodeNavDetail | null,
  index: number,
): number | null {
  if (!detail || index <= 0 || index >= detail.episodes.length) return null;
  const group = resolveEpisodeGroupPosition(
    detail.episode_groups,
    index,
    detail.episodes.length,
  );
  if (
    group &&
    group.episodeOffset === 0 &&
    getEpisodeGroupKind(detail) !== 'seasons'
  ) {
    return null;
  }
  return index - 1;
}

/** 首次与晚到历史恢复共用；主动切集和换源使用独立的位置策略。 */
export function decidePlaybackStart({
  target,
  detail,
  autoPlayNext,
  refreshing = false,
  waitExpired = false,
  actualDuration,
  nextResumeTime = 0,
  skipConfig,
}: {
  target: PlaybackStartTarget;
  detail: SearchResult;
  autoPlayNext: boolean;
  refreshing?: boolean;
  waitExpired?: boolean;
  actualDuration?: number;
  nextResumeTime?: number;
  skipConfig?: Pick<SkipConfig, 'enable' | 'outro_time'> | null;
}): PlaybackStartDecision {
  const duration = hasUsableDuration(target.recordDuration)
    ? target.recordDuration
    : actualDuration;
  if (!isPlaybackFinished(target.resumeTime, duration, skipConfig)) {
    return {
      kind: 'play',
      episodeIndex: target.episodeIndex,
      resumeTime: target.resumeTime,
      needsDuration: target.resumeTime > 0 && !hasUsableDuration(duration),
    };
  }
  const next = getNextPlaybackEpisode(
    detail,
    target.episodeIndex,
    target.knownEpisodeCount,
  );
  if (autoPlayNext && next !== null) {
    return {
      kind: 'play',
      episodeIndex: next,
      resumeTime: nextResumeTime,
      needsDuration: false,
    };
  }
  // 当前详情没有下一集、但记录已知集数更多：本地详情过期，连播开启时等刷新再决定
  const group = resolveEpisodeGroupPosition(
    detail.episode_groups,
    target.episodeIndex,
    detail.episodes.length,
  );
  const stale =
    (target.knownEpisodeCount ?? 0) >
    (group?.groupCount ?? detail.episodes.length);
  if (autoPlayNext && stale && refreshing && !waitExpired) {
    return { kind: 'wait' };
  }
  return {
    kind: 'park',
    episodeIndex: target.episodeIndex,
    resumeTime: target.resumeTime,
  };
}
