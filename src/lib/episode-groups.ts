import { isGirigiriUrl } from '@/lib/giri';
import { parseLazyEpisodeUrl } from '@/lib/lazy-episodes';
import type { EpisodeGroup, SearchResult } from '@/lib/types';

export interface EpisodeGroupPosition {
  groupIndex: number;
  episodeOffset: number;
  groupCount: number;
}

export interface PlayRecordEpisodeIdentity {
  index: number;
  group_index?: number;
  group_total?: number;
  group_label?: string;
}

interface LocatedEpisodeGroup {
  groupIndex: number;
  start: number;
  count: number;
  label: string;
}

function sumGroupCounts(groups: EpisodeGroup[]): number {
  return groups.reduce((sum, group) => sum + group.count, 0);
}

export function normalizeGroupLabel(label: string | undefined): string {
  return (label || '').replace(/\s+/g, '').trim();
}

interface EpisodeGroupLabelIdentity {
  label?: string;
  count?: number;
}

function getLabelWithoutEpisodeCount({
  label,
  count,
}: EpisodeGroupLabelIdentity): string | null {
  if (!label || !Number.isSafeInteger(count) || Number(count) <= 0) {
    return null;
  }

  const match =
    label.trim().match(/^(.+?)\s+(\d+)$/) ||
    normalizeGroupLabel(label).match(/^(.*\D)(\d+)$/);
  return match && Number(match[2]) === count
    ? normalizeGroupLabel(match[1]) || null
    : null;
}

// 组标签可能带随上游更新变化的集数（如「繁中 12」），作为身份时去掉
export function getEpisodeGroupIdentityLabel(group: EpisodeGroup): string {
  return getLabelWithoutEpisodeCount(group) ?? normalizeGroupLabel(group.label);
}

export function areEpisodeGroupLabelsEquivalent(
  previous: EpisodeGroupLabelIdentity,
  next: EpisodeGroupLabelIdentity,
): boolean {
  const previousLabel = normalizeGroupLabel(previous.label);
  const nextLabel = normalizeGroupLabel(next.label);
  if (!previousLabel || !nextLabel) return false;
  if (previousLabel === nextLabel) return true;

  const previousWithoutCount = getLabelWithoutEpisodeCount(previous);
  const nextWithoutCount = getLabelWithoutEpisodeCount(next);
  if (
    previousWithoutCount === nextLabel ||
    nextWithoutCount === previousLabel
  ) {
    return true;
  }

  const hasSeparatedCount =
    /\s+\d+\s*$/.test(previous.label || '') ||
    /\s+\d+\s*$/.test(next.label || '');
  return (
    hasSeparatedCount &&
    !!previousWithoutCount &&
    previousWithoutCount === nextWithoutCount
  );
}

// 比等价判定严格：只认同名，或两侧都仅差随更新变化的集数；「线路2」与「线路」可能是两条线路
export function isSameEpisodeGroupIdentity(
  previous: EpisodeGroupLabelIdentity,
  next: EpisodeGroupLabelIdentity,
): boolean {
  if (!areEpisodeGroupLabelsEquivalent(previous, next)) return false;
  return (
    normalizeGroupLabel(previous.label) === normalizeGroupLabel(next.label) ||
    (!!getLabelWithoutEpisodeCount(previous) &&
      !!getLabelWithoutEpisodeCount(next))
  );
}

// 显示分组控件仍要求至少两组；记录身份定位也接受单组。
export function hasValidEpisodeGroups(
  groups: EpisodeGroup[] | undefined,
  totalEpisodes: number,
): groups is EpisodeGroup[] {
  return (
    !!groups?.length &&
    groups.every(
      (group) => Number.isSafeInteger(group.count) && group.count > 0,
    ) &&
    sumGroupCounts(groups) === totalEpisodes
  );
}

export function hasUsableEpisodeGroups(
  groups: EpisodeGroup[] | undefined,
  totalEpisodes: number,
): groups is EpisodeGroup[] {
  return hasValidEpisodeGroups(groups, totalEpisodes) && groups.length >= 2;
}

export function getEpisodeGroupKind(
  detail: Pick<SearchResult, 'episodes' | 'episode_group_kind'>,
): NonNullable<SearchResult['episode_group_kind']> | 'unknown' {
  if (detail.episode_group_kind) return detail.episode_group_kind;

  // 旧快照缺少语义标记，干饭的直链和懒解析地址可能混排。
  for (const url of detail.episodes ?? []) {
    const kind = parseLazyEpisodeUrl(url)?.kind;
    if (kind === 'xgcartoon') return 'seasons';
    if (kind === 'ganfan' || kind === 'giri' || isGirigiriUrl(url)) {
      return 'lines';
    }
  }
  return 'unknown';
}

export function getDisplayEpisodeCount(
  detail: Pick<
    SearchResult,
    'episodes' | 'episodes_titles' | 'episode_groups' | 'episode_group_kind'
  >,
): number {
  const total = detail.episodes?.length || detail.episodes_titles?.length || 0;
  const groups = detail.episode_groups;
  if (
    hasUsableEpisodeGroups(groups, total) &&
    getEpisodeGroupKind(detail) === 'lines'
  ) {
    return groups.reduce((max, group) => Math.max(max, group.count), 0);
  }
  return total;
}

export function clampEpisodeIndex(
  episodeIndex: number,
  episodeCount: number,
): number {
  const safeIndex = Math.max(0, Math.floor(episodeIndex));
  if (!Number.isFinite(episodeCount) || episodeCount <= 0) {
    return safeIndex;
  }

  return Math.min(safeIndex, episodeCount - 1);
}

/**
 * 把拼接后的全局集索引换算成所在分组内的位置。
 * 分组信息无效（缺失、单组、总数对不上、索引越界）时返回 null。
 */
export function resolveEpisodeGroupPosition(
  groups: EpisodeGroup[] | undefined,
  episodeIndex: number,
  totalEpisodes: number,
): EpisodeGroupPosition | null {
  if (!hasUsableEpisodeGroups(groups, totalEpisodes)) {
    return null;
  }
  return resolveEpisodeIdentityPosition(groups, episodeIndex, totalEpisodes);
}

/** 把全局 0-based 集索引换算为展示用 1-based 集号（不分分组类型，只用于文案展示）。 */
export function getEpisodeDisplayNumber(
  groups: EpisodeGroup[] | undefined,
  episodeIndex: number,
  totalEpisodes: number,
): number {
  const position = resolveEpisodeGroupPosition(
    groups,
    episodeIndex,
    totalEpisodes,
  );
  return (position ? position.episodeOffset : episodeIndex) + 1;
}

/** 去掉重复线路后的内容集 0-based 位置（仅 lines 分组取组内偏移，其余返回原全局索引）。 */
export function getContentEpisodeIndex(
  detail:
    | Pick<SearchResult, 'episodes' | 'episode_groups' | 'episode_group_kind'>
    | null
    | undefined,
  episodeIndex: number,
): number {
  if (!detail || getEpisodeGroupKind(detail) !== 'lines') {
    return episodeIndex;
  }
  const position = resolveEpisodeGroupPosition(
    detail.episode_groups,
    episodeIndex,
    detail.episodes?.length || 0,
  );
  return position ? position.episodeOffset : episodeIndex;
}

/** 持久化与详情重映射使用，单组仍保留标签身份。 */
export function resolveEpisodeIdentityPosition(
  groups: EpisodeGroup[] | undefined,
  episodeIndex: number,
  totalEpisodes: number,
): EpisodeGroupPosition | null {
  if (!hasValidEpisodeGroups(groups, totalEpisodes)) return null;

  if (
    !Number.isInteger(episodeIndex) ||
    episodeIndex < 0 ||
    episodeIndex >= totalEpisodes
  ) {
    return null;
  }

  let start = 0;
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const count = groups[groupIndex].count;
    if (episodeIndex < start + count) {
      return {
        groupIndex,
        episodeOffset: episodeIndex - start,
        groupCount: count,
      };
    }
    start += count;
  }

  return null;
}

function locateEpisodeGroups(groups: EpisodeGroup[]): LocatedEpisodeGroup[] {
  let start = 0;
  return groups.map((group, groupIndex) => {
    const located = {
      groupIndex,
      start,
      count: group.count,
      label: group.label,
    };
    start += group.count;
    return located;
  });
}

function findGroupByLabel(
  located: LocatedEpisodeGroup[],
  record: PlayRecordEpisodeIdentity,
): LocatedEpisodeGroup | null {
  const normalized = normalizeGroupLabel(record.group_label);
  if (!normalized) {
    return null;
  }

  const exact = located.filter(
    (group) => normalizeGroupLabel(group.label) === normalized,
  );
  if (exact.length > 0) return exact.length === 1 ? exact[0] : null;

  const matched = located.filter((group) =>
    areEpisodeGroupLabelsEquivalent(
      { label: record.group_label, count: record.group_total },
      group,
    ),
  );
  return matched.length === 1 ? matched[0] : null;
}

// 旧记录没有 group_label：仅当绝对索引仍落在与记录组内位置完全一致的分组上，
// 才认为分组结构未变、可安全推断出所属分组
function inferGroupWithoutLabel(
  located: LocatedEpisodeGroup[],
  record: PlayRecordEpisodeIdentity,
): LocatedEpisodeGroup | null {
  if (!record.group_index || !record.group_total) {
    return null;
  }

  const absoluteIndex = Math.floor(record.index) - 1;
  const group = located.find(
    (candidate) =>
      absoluteIndex >= candidate.start &&
      absoluteIndex < candidate.start + candidate.count,
  );

  if (!group) {
    return null;
  }

  return group.count === record.group_total &&
    absoluteIndex - group.start === record.group_index - 1
    ? group
    : null;
}

/** 继续观看卡片透传给播放意图的分组身份 */
export interface ResumeGroupIdentity {
  label?: string;
  index?: number;
  total?: number;
}

export interface ResolvedPlayRecordEpisode {
  /** 换算后的全局 0-based 集索引 */
  episodeIndex: number;
  groupLabel?: string;
  groupIndex?: number;
  groupTotal?: number;
  /** 分组身份是否已确认，可用于回写修正记录 */
  trusted: boolean;
}

/**
 * 依据分组标签把播放记录换算成当前详情下的全局集索引。
 * 上游给靠前的分组新增剧集后，记录里的绝对索引会整体错位，必须按分组重新对齐。
 */
export function resolvePlayRecordEpisode(
  record: PlayRecordEpisodeIdentity,
  groups: EpisodeGroup[] | undefined,
  episodeCount: number,
): ResolvedPlayRecordEpisode {
  const fallbackIndex = clampEpisodeIndex(
    Math.floor(record.index) - 1,
    episodeCount,
  );

  if (!hasValidEpisodeGroups(groups, episodeCount)) {
    return { episodeIndex: fallbackIndex, trusted: false };
  }

  const located = locateEpisodeGroups(groups);
  const group = normalizeGroupLabel(record.group_label)
    ? findGroupByLabel(located, record)
    : inferGroupWithoutLabel(located, record);

  if (!group) {
    const position = resolveEpisodeIdentityPosition(
      groups,
      fallbackIndex,
      episodeCount,
    );
    return position
      ? {
          episodeIndex: fallbackIndex,
          groupLabel: located[position.groupIndex]?.label,
          groupIndex: position.episodeOffset + 1,
          groupTotal: position.groupCount,
          trusted: false,
        }
      : { episodeIndex: fallbackIndex, trusted: false };
  }

  const offset = record.group_index
    ? Math.min(Math.max(0, record.group_index - 1), group.count - 1)
    : Math.min(Math.max(0, fallbackIndex - group.start), group.count - 1);

  return {
    episodeIndex: clampEpisodeIndex(group.start + offset, episodeCount),
    groupLabel: group.label,
    groupIndex: offset + 1,
    groupTotal: group.count,
    trusted: true,
  };
}

interface EpisodeListShape {
  episodes: string[];
  episode_groups?: EpisodeGroup[];
}

/**
 * 同一视频的详情被刷新（本地快照过期后后台回源）时，把当前全局集索引按原分组身份换算到新详情。
 * 分组源在靠前分组新增剧集后，同一绝对索引会落到后一组的上一集。
 */
export function remapEpisodeIndexToDetail(
  previous: EpisodeListShape,
  next: EpisodeListShape,
  episodeIndex: number,
): number {
  const position = resolveEpisodeIdentityPosition(
    previous.episode_groups,
    episodeIndex,
    previous.episodes.length,
  );
  if (!position) {
    return episodeIndex;
  }

  return resolvePlayRecordEpisode(
    {
      index: episodeIndex + 1,
      group_index: position.episodeOffset + 1,
      group_total: position.groupCount,
      group_label: previous.episode_groups?.[position.groupIndex]?.label,
    },
    next.episode_groups,
    next.episodes.length,
  ).episodeIndex;
}
