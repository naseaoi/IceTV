import {
  type ResumeGroupIdentity,
  areEpisodeGroupLabelsEquivalent,
  isSameEpisodeGroupIdentity,
  normalizeGroupLabel,
} from '@/lib/episode-groups';
import type { PlayRecord, PlayRecordPage } from '@/lib/types';

export const DEFAULT_RECENT_PLAY_RECORD_LIMIT = 10;
export const MAX_RECENT_PLAY_RECORD_LIMIT = 100;
export const MAX_DELETE_PLAY_RECORD_KEYS = 200;
export const MAX_READ_PLAY_RECORD_KEYS = 50;
export const MAX_PLAY_RECORD_KEY_LENGTH = 512;

export type { PlayRecordPage } from '@/lib/types';

export interface PlayRecordCursor {
  time: number;
  key: string;
}

export function normalizePlayRecordLimit(
  value: unknown,
  fallback = DEFAULT_RECENT_PLAY_RECORD_LIMIT,
): number {
  const parsed =
    typeof value === 'number'
      ? value
      : Number.parseInt(String(value ?? ''), 10);
  const normalizedFallback = Math.min(
    MAX_RECENT_PLAY_RECORD_LIMIT,
    Math.max(1, Math.floor(fallback)),
  );

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return normalizedFallback;
  }

  return Math.min(MAX_RECENT_PLAY_RECORD_LIMIT, Math.floor(parsed));
}

export function selectRecentPlayRecords(
  records: Record<string, PlayRecord>,
  limit = DEFAULT_RECENT_PLAY_RECORD_LIMIT,
): Record<string, PlayRecord> {
  const normalizedLimit = normalizePlayRecordLimit(limit);

  return Object.fromEntries(
    Object.entries(records)
      .sort(([, left], [, right]) => right.save_time - left.save_time)
      .slice(0, normalizedLimit),
  );
}

export function toPlayRecordList(
  records: Record<string, PlayRecord>,
): Record<string, PlayRecord> {
  return Object.fromEntries(
    Object.entries(records).map(([key, record]) => {
      const { episode_progress: _progress, ...summary } = record;
      return [key, summary];
    }),
  );
}

function sortPlayRecordEntries(
  records: Record<string, PlayRecord>,
): Array<[string, PlayRecord]> {
  return Object.entries(records).sort(([leftKey, left], [rightKey, right]) => {
    const timeDifference = right.save_time - left.save_time;
    return timeDifference || rightKey.localeCompare(leftKey);
  });
}

export function selectPlayRecordPage(
  records: Record<string, PlayRecord>,
  limit = DEFAULT_RECENT_PLAY_RECORD_LIMIT,
  cursor?: string | null,
  options?: { filter?: 'updated' | 'shelved' },
): PlayRecordPage {
  const normalizedLimit = normalizePlayRecordLimit(limit);
  const entries = sortPlayRecordEntries(records).filter(([, record]) =>
    options?.filter === 'shelved'
      ? isPlayRecordShelved(record)
      : options?.filter !== 'updated' || hasPlayRecordUpdate(record),
  );
  let startIndex = 0;

  if (cursor) {
    const separatorIndex = cursor.indexOf('|');
    const cursorTime = Number.parseInt(cursor.slice(0, separatorIndex), 10);
    const cursorKey =
      separatorIndex >= 0 ? cursor.slice(separatorIndex + 1) : '';
    const cursorIndex = entries.findIndex(
      ([key, record]) =>
        key === cursorKey &&
        Number.isFinite(cursorTime) &&
        record.save_time === cursorTime,
    );
    if (Number.isFinite(cursorTime) && cursorKey) {
      startIndex =
        cursorIndex >= 0
          ? cursorIndex + 1
          : entries.findIndex(
              ([key, record]) =>
                record.save_time < cursorTime ||
                (record.save_time === cursorTime &&
                  key.localeCompare(cursorKey) < 0),
            );
      if (startIndex < 0) startIndex = entries.length;
    }
  }

  const pageEntries = entries.slice(startIndex, startIndex + normalizedLimit);
  const lastEntry = pageEntries.at(-1);
  const nextCursor =
    lastEntry && startIndex + pageEntries.length < entries.length
      ? `${lastEntry[1].save_time}|${lastEntry[0]}`
      : null;

  return {
    items: Object.fromEntries(pageEntries),
    total: entries.length,
    nextCursor,
  };
}

export function parsePlayRecordCursor(
  cursor?: string | null,
): PlayRecordCursor | null {
  if (!cursor) return null;

  const separatorIndex = cursor.indexOf('|');
  const time = Number.parseInt(cursor.slice(0, separatorIndex), 10);
  const key = separatorIndex >= 0 ? cursor.slice(separatorIndex + 1) : '';
  return Number.isFinite(time) && key ? { time, key } : null;
}

export function getPlayRecordResumeGroup(
  record: PlayRecord,
): ResumeGroupIdentity | undefined {
  if (!record.group_index || !record.group_total) return undefined;

  return {
    label: record.group_label,
    index: record.group_index,
    total: record.group_total,
  };
}

// group_index 与 group_total 同时可用才算分组刻度
export function isGroupedPlayRecordScale(record: {
  group_index?: number;
  group_total?: number;
}): boolean {
  return !!record.group_index && !!record.group_total;
}

export function getPlayRecordEpisodeDisplay(record: PlayRecord): {
  currentEpisode: number;
  totalEpisodes: number;
} {
  if (isGroupedPlayRecordScale(record)) {
    return {
      currentEpisode: record.group_index as number,
      totalEpisodes: record.group_total as number,
    };
  }

  return {
    currentEpisode: record.index,
    totalEpisodes: record.total_episodes,
  };
}

export function getPlayRecordUpdateBaseline(record: PlayRecord): number {
  const { totalEpisodes } = getPlayRecordEpisodeDisplay(record);
  const baselineValue = isGroupedPlayRecordScale(record)
    ? record.update_baseline_group_total
    : record.update_baseline_episodes;
  return Number.isFinite(baselineValue) ? Number(baselineValue) : totalEpisodes;
}

// 两侧标签都存在且不同才算换组
export function hasPlayRecordGroupChanged(
  previous: Pick<PlayRecord, 'group_index' | 'group_total' | 'group_label'>,
  next: Pick<PlayRecord, 'group_index' | 'group_total' | 'group_label'>,
): boolean {
  if (!isGroupedPlayRecordScale(previous) || !isGroupedPlayRecordScale(next)) {
    return false;
  }

  const previousLabel = normalizeGroupLabel(previous.group_label);
  const nextLabel = normalizeGroupLabel(next.group_label);
  return (
    !!previousLabel &&
    !!nextLabel &&
    !areEpisodeGroupLabelsEquivalent(
      { label: previous.group_label, count: previous.group_total },
      { label: next.group_label, count: next.group_total },
    )
  );
}

export function isTrackingEnabled(
  record: Pick<PlayRecord, 'tracking_enabled' | 'series_status'>,
): boolean {
  return record.tracking_enabled ?? record.series_status !== 'ended';
}

function hasUnseenEpisodes(record: PlayRecord): boolean {
  const { currentEpisode, totalEpisodes } = getPlayRecordEpisodeDisplay(record);
  const baseline = getPlayRecordUpdateBaseline(record);
  return totalEpisodes > baseline && currentEpisode < totalEpisodes;
}

export function hasPlayRecordUpdate(record: PlayRecord): boolean {
  return (
    (isTrackingEnabled(record) ||
      (record.tracking_enabled === undefined &&
        record.ended_update_pending === true)) &&
    hasUnseenEpisodes(record)
  );
}

// 缺省追更随完结关闭，只延续转为完结时尚未看完的更新。
export function deriveEndedUpdatePending(
  record: PlayRecord,
  previous: PlayRecord | null | undefined,
): PlayRecord {
  const pending =
    record.series_status === 'ended' &&
    record.tracking_enabled === undefined &&
    previous &&
    (previous.series_status !== 'ended' ||
      previous.ended_update_pending === true) &&
    hasUnseenEpisodes(record);
  return { ...record, ended_update_pending: pending ? true : undefined };
}

export function getPlayRecordMessageReadThrough(record: PlayRecord): number {
  const value = isGroupedPlayRecordScale(record)
    ? record.update_message_read_group_total
    : record.update_message_read_episodes;
  const baseline = getPlayRecordUpdateBaseline(record);
  return Math.max(baseline, Number.isFinite(value) ? Number(value) : baseline);
}

export function hasUnreadPlayRecordMessage(record: PlayRecord): boolean {
  return (
    hasPlayRecordUpdate(record) &&
    getPlayRecordEpisodeDisplay(record).totalEpisodes >
      getPlayRecordMessageReadThrough(record)
  );
}

export function markPlayRecordMessageRead(
  record: PlayRecord,
  readThroughEpisodes?: number,
): PlayRecord {
  const { totalEpisodes } = getPlayRecordEpisodeDisplay(record);
  const requested = Number.isFinite(readThroughEpisodes)
    ? Number(readThroughEpisodes)
    : totalEpisodes;
  const readThrough = Math.min(
    totalEpisodes,
    Math.max(0, getPlayRecordMessageReadThrough(record), requested),
  );
  return {
    ...record,
    ...(isGroupedPlayRecordScale(record)
      ? { update_message_read_group_total: readThrough }
      : { update_message_read_episodes: readThrough }),
  };
}

export function markPlayRecordUpdateRead(
  record: PlayRecord,
  readThroughEpisodes?: number,
): PlayRecord {
  const { totalEpisodes } = getPlayRecordEpisodeDisplay(record);
  const baseline = getPlayRecordUpdateBaseline(record);
  const requestedEpisodes = Number.isFinite(readThroughEpisodes)
    ? Number(readThroughEpisodes)
    : totalEpisodes;
  const nextBaseline = Math.max(
    baseline,
    Math.min(totalEpisodes, requestedEpisodes),
  );
  return {
    ...record,
    ended_update_pending:
      nextBaseline >= totalEpisodes ? undefined : record.ended_update_pending,
    ...(isGroupedPlayRecordScale(record)
      ? { update_baseline_group_total: nextBaseline }
      : { update_baseline_episodes: nextBaseline }),
  };
}

/**
 * 两条记录的有效总集数能否直接比较。组内与整部计集互转时，单组本就等价；
 * 有效总数未变则视为同一批剧集，基线与水位可以原样迁移，未读更新不会丢失。
 * 不可比时须按新总数重建基线，停用刻度的旧基线会让已读更新重新提醒。
 */
export function arePlayRecordTotalsComparable(
  previous: PlayRecord,
  next: PlayRecord,
): boolean {
  if (hasPlayRecordGroupChanged(previous, next)) return false;
  const previousGrouped = isGroupedPlayRecordScale(previous);
  if (previousGrouped === isGroupedPlayRecordScale(next)) return true;
  const grouped = previousGrouped ? previous : next;
  return (
    grouped.group_total === grouped.total_episodes ||
    getPlayRecordEpisodeDisplay(previous).totalEpisodes ===
      getPlayRecordEpisodeDisplay(next).totalEpisodes
  );
}

/**
 * 停留在旧页面的设备会带着过期详情保存进度，总集数因此只增不减，缩集由定时刷新确认。
 * 否则已读基线随总数回退，刷新查到原总数时会把已读更新当作新增。
 * 绝对集号依赖各线路长度，保留时整套沿用已有布局，只换算播放位置。
 */
export function retainPlayRecordTotals(
  current: PlayRecord,
  next: PlayRecord,
): PlayRecord {
  const { totalEpisodes } = getPlayRecordEpisodeDisplay(current);
  if (
    !(getPlayRecordEpisodeDisplay(next).totalEpisodes < totalEpisodes) ||
    !arePlayRecordTotalsComparable(current, next)
  ) {
    return next;
  }
  if (!isGroupedPlayRecordScale(current)) {
    return {
      ...next,
      total_episodes: totalEpisodes,
      group_label: undefined,
      group_index: undefined,
      group_total: undefined,
    };
  }

  const nextGrouped = isGroupedPlayRecordScale(next);
  const groupStart = nextGrouped ? current.index - current.group_index! : 0;
  // 可比判定对线路名宽松，且历史布局可能不自洽；改写播放位置须两者都确认
  if (
    nextGrouped &&
    (!isSameEpisodeGroupIdentity(
      { label: current.group_label, count: current.group_total },
      { label: next.group_label, count: next.group_total },
    ) ||
      groupStart < 0 ||
      groupStart + totalEpisodes > current.total_episodes)
  ) {
    return next;
  }
  const groupIndex = nextGrouped ? next.group_index! : next.index;
  return {
    ...next,
    index: groupStart + groupIndex,
    total_episodes: current.total_episodes,
    group_label: current.group_label,
    group_index: groupIndex,
    group_total: totalEpisodes,
  };
}

/**
 * 发现时间以保存方已有记录为准，不采信请求带来的值；同刻度总集数增加时
 * 才写入本次时间，消息排序与提醒水位因此不随后续进度保存前移。
 */
export function mergePlayRecordUpdateBaseline(
  previous: PlayRecord | null | undefined,
  next: PlayRecord,
  now = Date.now(),
): PlayRecord {
  const { currentEpisode, totalEpisodes } = getPlayRecordEpisodeDisplay(next);
  const isGrouped = isGroupedPlayRecordScale(next);
  const previousGrouped = !!previous && isGroupedPlayRecordScale(previous);
  const comparable = !previous || arePlayRecordTotalsComparable(previous, next);
  const previousBaselineValue = previousGrouped
    ? previous.update_baseline_group_total
    : previous?.update_baseline_episodes;
  const previousTotal = previousGrouped
    ? previous.group_total
    : previous?.total_episodes;
  const previousLimit = Number.isFinite(previousTotal)
    ? Number(previousTotal)
    : totalEpisodes;
  const previousBaseline = Math.min(
    previousLimit,
    Number.isFinite(previousBaselineValue)
      ? Number(previousBaselineValue)
      : previousLimit,
  );
  const baseline =
    !comparable || currentEpisode >= totalEpisodes
      ? totalEpisodes
      : Math.min(totalEpisodes, previousBaseline);
  const totalIncreased =
    comparable &&
    Number.isFinite(previousTotal) &&
    totalEpisodes > Number(previousTotal);

  const resetMessageRead =
    !comparable || currentEpisode >= totalEpisodes || !previous;
  const messageRead = previousGrouped
    ? previous.update_message_read_group_total
    : previous?.update_message_read_episodes;
  const nextMessageRead =
    resetMessageRead || messageRead === undefined
      ? undefined
      : Math.min(totalEpisodes, previousLimit, messageRead);

  const merged: PlayRecord = {
    ...next,
    update_message_read_episodes: isGrouped ? undefined : nextMessageRead,
    update_message_read_group_total: isGrouped ? nextMessageRead : undefined,
    tracking_enabled: next.tracking_enabled ?? previous?.tracking_enabled,
    series_status: next.series_status ?? previous?.series_status,
    update_detected_at: totalIncreased ? now : previous?.update_detected_at,
    ...(isGrouped
      ? { update_baseline_group_total: Math.max(0, baseline) }
      : { update_baseline_episodes: Math.max(0, baseline) }),
  };
  return deriveEndedUpdatePending(merged, previous);
}

export const SHELVED_PLAY_RECORD_AGE_MS = 30 * 86_400_000;

export function isPlayRecordShelved(
  record: PlayRecord,
  now = Date.now(),
): boolean {
  const { currentEpisode, totalEpisodes } = getPlayRecordEpisodeDisplay(record);
  const finished =
    totalEpisodes > 0 &&
    currentEpisode >= totalEpisodes &&
    record.total_time > 0 &&
    record.play_time >= record.total_time * 0.9;
  return record.save_time < now - SHELVED_PLAY_RECORD_AGE_MS && !finished;
}
