import type { TrackingCalendarItem } from '@/features/continue-watching/lib/tracking-calendar';
import { favoriteTrackingSql } from '@/features/favorites/lib/favorite-tracking';
import {
  getPlayRecordEpisodeDisplay,
  getPlayRecordResumeGroup,
} from '@/lib/play-records';
import {
  buildTrackingSql,
  MYSQL_TRACKING_DIALECT,
  SQLITE_TRACKING_DIALECT,
} from '@/lib/tracking-sql';
import type { Favorite, PlayRecord } from '@/lib/types';
import { parseStorageKey } from '@/lib/utils';

export interface TrackingCalendarRow {
  entry_key: string;
  entry_json: string;
  origin: 'record' | 'favorite';
  has_update: number;
}
export function trackingCalendarSql(dialect: 'sqlite' | 'mysql'): string {
  const primitives =
    dialect === 'sqlite' ? SQLITE_TRACKING_DIALECT : MYSQL_TRACKING_DIALECT;
  const tracking = buildTrackingSql(primitives);
  const favorite = favoriteTrackingSql(dialect);
  const text = (column: string, field: string) =>
    dialect === 'sqlite'
      ? `json_extract(${column}, '$.${field}')`
      : `NULLIF(JSON_UNQUOTE(JSON_EXTRACT(${column}, '$.${field}')), 'null')`;
  return `SELECT entry_key, entry_json, origin, has_update FROM (
    SELECT record_key AS entry_key, record_json AS entry_json, 'record' AS origin,
      CASE WHEN ${tracking.updatedWhere} THEN 1 ELSE 0 END AS has_update,
      COALESCE(${primitives.jsonTimestamp('save_time')}, 0) AS activity_at
    FROM play_records WHERE username = ? AND ${primitives.trackingEnabled()}
      AND COALESCE(${text('record_json', 'series_status')}, '') <> 'ended'
    UNION ALL
    SELECT f.favorite_key AS entry_key, f.favorite_json AS entry_json, 'favorite' AS origin,
      CASE WHEN ${favorite.updated} THEN 1 ELSE 0 END AS has_update,
      COALESCE(${primitives.jsonTimestamp('save_time').replaceAll('record_json', 'f.favorite_json')}, 0) AS activity_at
    FROM favorites f WHERE f.username = ? AND ${favorite.eligible}
  ) calendar_entries ORDER BY activity_at DESC, entry_key DESC LIMIT 200`;
}
function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function trackingCalendarItems(
  rows: TrackingCalendarRow[],
): TrackingCalendarItem[] {
  return rows.flatMap((row) => {
    const parsed = parseStorageKey(row.entry_key);
    if (!parsed) return [];
    const value = JSON.parse(row.entry_json) as PlayRecord | Favorite;
    const record = row.origin === 'record' ? (value as PlayRecord) : null;
    const progress = record ? getPlayRecordEpisodeDisplay(record) : null;
    const total = progress?.totalEpisodes ?? value.total_episodes;
    const detectedAt = value.update_detected_at;
    const resumeGroup = record ? getPlayRecordResumeGroup(record) : undefined;
    return [
      {
        key: row.entry_key,
        source: parsed.source,
        id: parsed.id,
        title: value.title,
        year: value.year,
        cover: value.cover,
        searchTitle: value.search_title ?? '',
        origin: row.origin,
        episodeIndex: progress?.currentEpisode ?? null,
        totalEpisodes: Number.isFinite(total) && total > 0 ? total : null,
        hasUpdate: Number(row.has_update) === 1,
        updateDetectedAt:
          typeof detectedAt === 'number' &&
          Number.isFinite(detectedAt) &&
          detectedAt > 0
            ? detectedAt
            : null,
        airWeekday: null,
        sourceName: value.source_name ?? '',
        ongoing: record?.series_status === 'ongoing',
        trackingPinned: value.tracking_enabled === true,
        activityAt: finiteNumber(value.save_time) ?? 0,
        resume: record
          ? {
              episodeIndex: Math.max(0, (finiteNumber(record.index) ?? 1) - 1),
              ...(resumeGroup ? { group: resumeGroup } : {}),
              playTime: Math.max(
                0,
                Math.floor(finiteNumber(record.play_time) ?? 0),
              ),
              totalTime: Math.max(0, finiteNumber(record.total_time) ?? 0),
            }
          : null,
      },
    ];
  });
}
