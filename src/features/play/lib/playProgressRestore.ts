import type Artplayer from 'artplayer';
import type { MutableRefObject } from 'react';

import {
  type PlayCheckpoint,
  type SessionLostReason,
  LEGACY_PLAY_CHECKPOINT_KEY,
  PLAY_CHECKPOINT_KEY,
} from '@/features/play/lib/playTypes';
import type { ResumeMode } from '@/features/play/lib/resumePlayback';
import {
  readSessionStorage,
  removeSessionStorage,
  writeSessionStorage,
} from '@/lib/browser-storage';
import type { PlayRecord } from '@/lib/db.client';
import {
  resolveEpisodeIdentityPosition,
  resolvePlayRecordEpisode,
} from '@/lib/episode-groups';
import type { EpisodeGroup, SearchResult } from '@/lib/types';

const explicitSeekTimes = new WeakMap<MutableRefObject<number>, number>();

export function clearExplicitPlaybackSeek(
  stableTime: MutableRefObject<number>,
): void {
  explicitSeekTimes.delete(stableTime);
}

export function recordExplicitPlaybackSeek(
  stableTime: MutableRefObject<number>,
  time: number,
): void {
  if (!Number.isFinite(time) || time < 0) return;
  stableTime.current = Math.floor(time);
  explicitSeekTimes.set(stableTime, stableTime.current);
}

export function hasExplicitPlaybackSeek(
  stableTime: MutableRefObject<number>,
): boolean {
  return explicitSeekTimes.has(stableTime);
}

export function resolveSavedPlaybackTime(
  playerTime: number,
  stableTime: MutableRefObject<number>,
): number {
  if (
    explicitSeekTimes.get(stableTime) === stableTime.current &&
    stableTime.current <= 1
  ) {
    // 继续观看的有效点从第 2 秒开始；显式回到片头用最小有效点覆盖旧记录。
    return Math.max(2, Math.floor(playerTime || 0));
  }
  return resolveProtectedPlaybackTime(playerTime, stableTime.current);
}

export function savePlaybackCheckpoint(
  currentSourceRef: MutableRefObject<string>,
  currentIdRef: MutableRefObject<string>,
  currentEpisodeIndexRef: MutableRefObject<number>,
  videoTitleRef: MutableRefObject<string>,
  artPlayerRef: MutableRefObject<Artplayer | null>,
  stableCurrentTimeRef: MutableRefObject<number>,
  clearTargetEpisodeProgressRef: MutableRefObject<boolean>,
  reason?: SessionLostReason,
  detail?: SearchResult | null,
) {
  if (typeof window === 'undefined') return;
  if (!currentSourceRef.current || !currentIdRef.current) return;
  if (clearTargetEpisodeProgressRef.current) return;

  const currentTime = resolveSavedPlaybackTime(
    artPlayerRef.current?.currentTime || 0,
    stableCurrentTimeRef,
  );

  // 起播前的 0 进度不是有效恢复点：写进去只会用一个从未出现过的位置
  // 覆盖掉真实进度，并让集索引停留在挂载时的默认值。
  if (!hasMeaningfulPlaybackTime(currentTime)) {
    return;
  }

  const position = resolveEpisodeIdentityPosition(
    detail?.episode_groups,
    currentEpisodeIndexRef.current,
    detail?.episodes.length || 0,
  );
  const checkpoint: PlayCheckpoint = {
    source: currentSourceRef.current,
    id: currentIdRef.current,
    episodeIndex: Math.max(0, currentEpisodeIndexRef.current),
    ...(position
      ? {
          group_index: position.episodeOffset + 1,
          group_total: position.groupCount,
          group_label: detail?.episode_groups?.[position.groupIndex]?.label,
        }
      : {}),
    currentTime: Math.max(0, Math.floor(currentTime)),
    title: videoTitleRef.current || '',
    saveTime: Date.now(),
  };

  if (
    writeSessionStorage(
      PLAY_CHECKPOINT_KEY,
      JSON.stringify({ ...checkpoint, reason: reason || null }),
    )
  ) {
    removeSessionStorage(LEGACY_PLAY_CHECKPOINT_KEY);
  }
}

export function hasMeaningfulPlaybackTime(time: number): boolean {
  return Number.isFinite(time) && time > 1;
}

export function resolveProtectedPlaybackTime(
  playerCurrentTime: number,
  stableCurrentTime: number,
): number {
  if (hasMeaningfulPlaybackTime(playerCurrentTime)) {
    return Math.floor(playerCurrentTime);
  }

  if (hasMeaningfulPlaybackTime(stableCurrentTime)) {
    return Math.floor(stableCurrentTime);
  }

  if (Number.isFinite(playerCurrentTime) && playerCurrentTime > 0) {
    return Math.floor(playerCurrentTime);
  }

  return 0;
}

export function resolveNextStablePlaybackTime(
  nextTime: number,
  stableCurrentTime: number,
  blockProgressCarryover: boolean,
): number {
  if (blockProgressCarryover) {
    return stableCurrentTime;
  }

  if (!Number.isFinite(nextTime) || nextTime < 0) {
    return stableCurrentTime;
  }

  if (hasMeaningfulPlaybackTime(nextTime)) {
    return Math.floor(nextTime);
  }

  if (!hasMeaningfulPlaybackTime(stableCurrentTime)) {
    return Math.max(0, Math.floor(nextTime));
  }

  return stableCurrentTime;
}

export function clearPlaybackCheckpointStorage() {
  if (typeof window === 'undefined') return;
  removeSessionStorage(PLAY_CHECKPOINT_KEY);
  removeSessionStorage(LEGACY_PLAY_CHECKPOINT_KEY);
}

function readPlaybackCheckpoint(): PlayCheckpoint | null {
  if (typeof window === 'undefined') return null;

  try {
    const raw =
      readSessionStorage(PLAY_CHECKPOINT_KEY) ||
      readSessionStorage(LEGACY_PLAY_CHECKPOINT_KEY);
    if (!raw) return null;

    const checkpoint = JSON.parse(raw) as PlayCheckpoint;
    if (
      typeof checkpoint?.source !== 'string' ||
      !checkpoint.source ||
      typeof checkpoint.id !== 'string' ||
      !checkpoint.id ||
      typeof checkpoint.title !== 'string' ||
      !Number.isSafeInteger(checkpoint.episodeIndex) ||
      checkpoint.episodeIndex < 0 ||
      !Number.isFinite(checkpoint.currentTime) ||
      checkpoint.currentTime < 0 ||
      !Number.isFinite(checkpoint.saveTime) ||
      (checkpoint.group_label !== undefined &&
        typeof checkpoint.group_label !== 'string') ||
      (checkpoint.group_index !== undefined &&
        (!Number.isSafeInteger(checkpoint.group_index) ||
          checkpoint.group_index <= 0)) ||
      (checkpoint.group_total !== undefined &&
        (!Number.isSafeInteger(checkpoint.group_total) ||
          checkpoint.group_total <= 0))
    ) {
      clearPlaybackCheckpointStorage();
      return null;
    }

    if (Date.now() - checkpoint.saveTime > 4 * 60 * 60 * 1000) {
      clearPlaybackCheckpointStorage();
      return null;
    }

    return checkpoint;
  } catch (error) {
    console.warn('读取播放恢复点失败:', error);
    clearPlaybackCheckpointStorage();
    return null;
  }
}

export function readMatchingPlaybackCheckpoint(
  currentSourceRef: MutableRefObject<string>,
  currentIdRef: MutableRefObject<string>,
): PlayCheckpoint | null {
  const checkpoint = readPlaybackCheckpoint();
  if (!checkpoint) {
    return null;
  }

  if (
    checkpoint.source !== currentSourceRef.current ||
    checkpoint.id !== currentIdRef.current
  ) {
    return null;
  }

  return checkpoint;
}

// 恢复点只在当前作品真正起播后消费：读取时就删，起播失败再刷新会退回服务器上更旧的进度
export function clearMatchingPlaybackCheckpoint(
  currentSourceRef: MutableRefObject<string>,
  currentIdRef: MutableRefObject<string>,
) {
  if (readMatchingPlaybackCheckpoint(currentSourceRef, currentIdRef)) {
    clearPlaybackCheckpointStorage();
  }
}

type PlaybackRestoreSource = 'history' | 'checkpoint';

interface PlaybackRestoreCandidate {
  source: PlaybackRestoreSource;
  episodeIndex: number;
  resumeTime: number;
  resumeMode: ResumeMode;
}

interface ResolvePlaybackRestoreCandidateOptions {
  checkpoint: PlayCheckpoint | null;
  record?: PlayRecord;
  episodeCount: number;
  episodeGroups?: EpisodeGroup[];
}

function normalizeRestoreIdentityText(value?: string | null): string {
  return (value || '').replace(/\s+/g, '').trim().toLowerCase();
}

function normalizeRestoreIdentityYear(value?: string | null): string {
  const year = (value || '').trim();
  return year && year !== 'unknown' ? year : '';
}

export function isPlayRecordCompatibleWithDetail(
  record: PlayRecord | undefined,
  detail: SearchResult | null,
): record is PlayRecord {
  if (!record) {
    return false;
  }

  if (!detail) {
    return true;
  }

  const recordTitle = normalizeRestoreIdentityText(record.title);
  const detailTitle = normalizeRestoreIdentityText(detail.title);
  if (recordTitle && detailTitle && recordTitle !== detailTitle) {
    return false;
  }

  const recordYear = normalizeRestoreIdentityYear(record.year);
  const detailYear = normalizeRestoreIdentityYear(detail.year);
  if (recordYear && detailYear && recordYear !== detailYear) {
    return false;
  }

  return true;
}

export function isPlaybackCheckpointCompatibleWithDetail(
  checkpoint: PlayCheckpoint | null,
  detail: SearchResult | null,
): checkpoint is PlayCheckpoint {
  if (!checkpoint) {
    return false;
  }

  if (!detail) {
    return true;
  }

  const checkpointTitle = normalizeRestoreIdentityText(checkpoint.title);
  const detailTitle = normalizeRestoreIdentityText(detail.title);
  return !checkpointTitle || !detailTitle || checkpointTitle === detailTitle;
}

export function resolvePlaybackRestoreCandidate({
  checkpoint,
  record,
  episodeCount,
  episodeGroups,
}: ResolvePlaybackRestoreCandidateOptions): PlaybackRestoreCandidate | null {
  const historyEpisode = record
    ? resolvePlayRecordEpisode(record, episodeGroups, episodeCount)
    : null;
  const checkpointEpisode = checkpoint
    ? resolvePlayRecordEpisode(
        { ...checkpoint, index: checkpoint.episodeIndex + 1 },
        episodeGroups,
        episodeCount,
      )
    : null;
  const historyCandidate =
    record && historyEpisode
      ? {
          source: 'history' as const,
          episodeIndex: historyEpisode.episodeIndex,
          resumeTime: Math.max(0, Math.floor(record.play_time || 0)),
          resumeMode: (record.play_time > 0 ? 'history' : null) as ResumeMode,
          updatedAt: record.save_time || 0,
        }
      : null;

  // 旧 checkpoint 只有绝对索引，时间戳无法证明重排后的集身份。
  const checkpointCandidate =
    checkpoint &&
    checkpointEpisode &&
    (!historyEpisode?.trusted || checkpointEpisode.trusted)
      ? {
          source: 'checkpoint' as const,
          episodeIndex: checkpointEpisode.episodeIndex,
          resumeTime: Math.max(0, Math.floor(checkpoint.currentTime || 0)),
          resumeMode: (checkpoint.currentTime > 0
            ? 'forced'
            : null) as ResumeMode,
          updatedAt: checkpoint.saveTime || 0,
        }
      : null;

  const selectedCandidate =
    historyCandidate && checkpointCandidate
      ? hasMeaningfulPlaybackTime(historyCandidate.resumeTime) !==
        hasMeaningfulPlaybackTime(checkpointCandidate.resumeTime)
        ? hasMeaningfulPlaybackTime(checkpointCandidate.resumeTime)
          ? checkpointCandidate
          : historyCandidate
        : checkpointCandidate.updatedAt > historyCandidate.updatedAt
          ? checkpointCandidate
          : historyCandidate
      : historyCandidate || checkpointCandidate;

  if (!selectedCandidate) {
    return null;
  }

  return {
    source: selectedCandidate.source,
    episodeIndex: selectedCandidate.episodeIndex,
    resumeTime: selectedCandidate.resumeTime,
    resumeMode: selectedCandidate.resumeMode,
  };
}

interface HistoryRestoreGuardOptions {
  requestedSource: string;
  requestedId: string;
  requestedEpisodeIndex: number;
  activeSource: string;
  activeId: string;
  activeEpisodeIndex: number;
  allowAutoResume: boolean;
  pendingResumeTime: number | null;
  pendingResumeMode: ResumeMode;
}

export function shouldApplyHistoryRestore({
  requestedSource,
  requestedId,
  requestedEpisodeIndex,
  activeSource,
  activeId,
  activeEpisodeIndex,
  allowAutoResume,
  pendingResumeMode,
}: HistoryRestoreGuardOptions): boolean {
  if (!allowAutoResume) {
    return false;
  }

  if (!requestedSource || !requestedId) {
    return false;
  }

  if (requestedSource !== activeSource || requestedId !== activeId) {
    return false;
  }

  if (requestedEpisodeIndex !== activeEpisodeIndex) {
    return false;
  }

  if (pendingResumeMode === 'forced') {
    return false;
  }

  return true;
}
