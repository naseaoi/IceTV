import type {
  FavoriteFilter,
  FavoriteReviewFilter,
  FavoriteSort,
} from '@/features/favorites/lib/favorite-library';
import type { FavoriteLibraryPage } from '@/features/favorites/lib/library-query';
import type { FavoriteItem } from '@/features/favorites/types';
import { isCatalogFavoriteSource } from '@/lib/catalog-favorites';
import { fetchWithAuth } from '@/lib/db.client.internal';
import {
  getPlayRecordEpisodeDisplay,
  isTrackingEnabled,
} from '@/lib/play-records';
import type { FavoritePageItem } from '@/lib/types';
import { parseStorageKey } from '@/lib/utils';

export interface FavoriteLibraryRequest {
  query: string;
  filter: FavoriteFilter;
  review?: FavoriteReviewFilter;
  sort: FavoriteSort;
  cursor?: string;
  limit?: number;
}

export async function fetchFavoriteLibraryPage(
  request: FavoriteLibraryRequest,
  signal?: AbortSignal,
): Promise<FavoriteLibraryPage> {
  const params = new URLSearchParams({
    format: 'library',
    q: request.query,
    filter: request.filter,
    review: request.review ?? 'all',
    sort: request.sort,
  });
  if (request.cursor) params.set('cursor', request.cursor);
  if (request.limit !== undefined) params.set('limit', String(request.limit));
  const response = await fetchWithAuth(`/api/favorites?${params}`, {
    signal,
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('收藏加载失败，请重试');
  return response.json();
}

export function toFavoriteItem({
  key,
  favorite,
  playRecord,
}: FavoritePageItem): FavoriteItem | null {
  const parsed = parseStorageKey(key);
  if (!parsed) return null;
  const display =
    playRecord && favorite.origin !== 'live'
      ? getPlayRecordEpisodeDisplay(playRecord)
      : undefined;
  return {
    id: parsed.id,
    source: parsed.source,
    title: favorite.title,
    year: favorite.year,
    poster: favorite.cover,
    episodes: display?.totalEpisodes ?? favorite.total_episodes,
    source_name: favorite.source_name,
    currentEpisode: display?.currentEpisode ?? playRecord?.index,
    progress:
      playRecord && playRecord.total_time > 0
        ? (playRecord.play_time / playRecord.total_time) * 100
        : 0,
    search_title: favorite.search_title,
    origin: favorite.origin,
    ...(playRecord
      ? {
          trackingTarget: 'record',
          trackingEnabled: isTrackingEnabled(playRecord),
        }
      : (favorite.origin ?? 'vod') === 'vod' &&
          !isCatalogFavoriteSource(parsed.source)
        ? {
            trackingTarget: 'favorite',
            trackingEnabled: favorite.tracking_enabled !== false,
          }
        : {}),
  };
}
