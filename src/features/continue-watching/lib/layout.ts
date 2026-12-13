import { POSTER_GRID_CLASS } from '@/components/poster-grid-layout';

export const CONTINUE_WATCHING_LIMIT = 10;
export const CONTINUE_WATCHING_PAGE_SIZE = 24;

// 卡片沿用海报卡，网格与收藏等海报列表一致
export const CONTINUE_WATCHING_GRID_CLASS = POSTER_GRID_CLASS;

// tracking 列出追更作品（含未看过的收藏），不走播放记录分页
export type ContinueWatchingFilter = 'all' | 'updated' | 'tracking' | 'shelved';

export type PlayRecordFilter = Exclude<ContinueWatchingFilter, 'tracking'>;

export function parseContinueWatchingFilter(
  value: string | string[] | null | undefined,
): ContinueWatchingFilter {
  return value === 'updated' || value === 'tracking' || value === 'shelved'
    ? value
    : 'all';
}
