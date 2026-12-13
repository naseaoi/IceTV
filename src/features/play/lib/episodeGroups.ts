import {
  type EpisodeGroupPosition,
  getEpisodeGroupKind,
  resolveEpisodeGroupPosition,
} from '@/lib/episode-groups';
import type { SearchResult } from '@/lib/types';

import { parseStrictEpisodeNumber } from './episodeProgress';

export type { EpisodeGroupPosition } from '@/lib/episode-groups';
export { resolveEpisodeGroupPosition } from '@/lib/episode-groups';

function isUniqueInGroup(
  detail: SearchResult,
  index: number,
  position: EpisodeGroupPosition,
  number: string,
): boolean {
  const start = index - position.episodeOffset;
  for (let i = start; i < start + position.groupCount; i++) {
    if (
      i !== index &&
      parseStrictEpisodeNumber(detail.episodes_titles?.[i]) === number
    ) {
      return false;
    }
  }
  return true;
}

export function shouldInheritCrossGroupProgress(
  detail: SearchResult | null,
  fromEpisodeIndex: number,
  toEpisodeIndex: number,
): boolean {
  if (!detail) return false;

  const totalEpisodes = detail.episodes?.length || 0;
  const from = resolveEpisodeGroupPosition(
    detail.episode_groups,
    fromEpisodeIndex,
    totalEpisodes,
  );
  const to = resolveEpisodeGroupPosition(
    detail.episode_groups,
    toEpisodeIndex,
    totalEpisodes,
  );
  if (
    !from ||
    !to ||
    from.groupIndex === to.groupIndex ||
    getEpisodeGroupKind(detail) !== 'lines'
  ) {
    return false;
  }

  // 线路可能缺集或倒序，即使两组都是单集也优先核对明确集号。
  const fromNumber = parseStrictEpisodeNumber(
    detail.episodes_titles?.[fromEpisodeIndex],
  );
  const toNumber = parseStrictEpisodeNumber(
    detail.episodes_titles?.[toEpisodeIndex],
  );
  if (fromNumber && toNumber) {
    return (
      fromNumber === toNumber &&
      isUniqueInGroup(detail, fromEpisodeIndex, from, fromNumber) &&
      isUniqueInGroup(detail, toEpisodeIndex, to, toNumber)
    );
  }
  if (fromNumber || toNumber) {
    return from.groupCount === 1 && to.groupCount === 1;
  }
  return (
    from.groupCount === to.groupCount && from.episodeOffset === to.episodeOffset
  );
}
