import { getEpisodeDisplayNumber } from '@/lib/episode-groups';
import type { EpisodeGroup } from '@/lib/types';

export interface EpisodeDisplayLabel {
  /** 按钮内展示的精简集名 */
  label: string;
  /** tooltip 与读屏使用的完整集名 */
  fullTitle: string;
}

export function getEpisodeButtonLabel(
  rawTitle: string | undefined,
  episodeIndex: number,
  totalEpisodes: number,
  episodeGroups?: EpisodeGroup[],
): EpisodeDisplayLabel {
  const trimmedTitle = rawTitle?.trim() || '';
  const groupEpisodeNumber = getEpisodeDisplayNumber(
    episodeGroups,
    episodeIndex,
    totalEpisodes,
  );
  const match = trimmedTitle.match(/(?:第)?(\d+)(?:集|话)/);
  const label =
    totalEpisodes === 1
      ? '正片'
      : trimmedTitle
        ? match
          ? match[1]
          : trimmedTitle
        : `${groupEpisodeNumber}`;
  const fullTitle =
    trimmedTitle ||
    (totalEpisodes === 1 ? '正片' : `第 ${groupEpisodeNumber} 集`);
  return { label, fullTitle };
}
