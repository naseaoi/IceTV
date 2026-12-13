import { usesSiteDanmakuOnly } from '@/features/play/lib/danmaku/external-policy';
import type { SearchResult } from '@/lib/types';

function getEpisodeGroupsSignature(detail: SearchResult): string {
  return (detail.episode_groups || [])
    .map((group) => `${group.label}:${group.count}`)
    .join('|');
}

export function hasDetailContentChange(
  prev: SearchResult,
  next: SearchResult,
): boolean {
  return (
    next.episodes.length !== prev.episodes.length ||
    next.episode_group_kind !== prev.episode_group_kind ||
    getEpisodeGroupsSignature(next) !== getEpisodeGroupsSignature(prev) ||
    (!!next.title && next.title !== prev.title) ||
    usesSiteDanmakuOnly(next) !== usesSiteDanmakuOnly(prev)
  );
}
