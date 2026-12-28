import { usesSiteDanmakuOnly } from '@/features/play/lib/danmaku/external-policy';
import { getContentEpisodeIndex } from '@/lib/episode-groups';
import type { SearchResult } from '@/lib/types';

export interface DanmakuLoadContext {
  source: string;
  videoId: string;
  /** 全局 0-based 集索引，用于本地映射存储、作用域键与用户弹幕归属 */
  episodeIndex: number;
  /** 外部弹幕自动匹配用的内容集 0-based 索引（仅 lines 分组取组内偏移） */
  matchEpisodeIndex: number;
  searchTitle: string;
  searchYear: string;
  externalDanmakuEnabled?: boolean;
}

export type DanmakuNavigationWarmupContext = Omit<
  DanmakuLoadContext,
  'matchEpisodeIndex'
>;

export function buildDanmakuLoadContext({
  detail,
  source = '',
  videoId = '',
  episodeIndex,
  fallbackTitle = '',
  year = '',
}: {
  detail: SearchResult | null | undefined;
  source?: string;
  videoId?: string;
  episodeIndex: number;
  fallbackTitle?: string;
  year?: string;
}): DanmakuLoadContext {
  return {
    source: source || detail?.source || '',
    videoId: videoId || detail?.id || '',
    episodeIndex,
    matchEpisodeIndex: getContentEpisodeIndex(detail, episodeIndex),
    searchTitle: detail?.title || fallbackTitle,
    searchYear: year || detail?.year || '',
    externalDanmakuEnabled: !usesSiteDanmakuOnly(detail),
  };
}
