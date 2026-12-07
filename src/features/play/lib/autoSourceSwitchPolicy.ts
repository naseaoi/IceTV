import type { VideoQualityInfo } from '@/features/play/hooks/usePlayPageState';
import { resolveEpisodeTargetIndex } from '@/features/play/lib/episodeMapping';
import {
  type VideoInfo,
  getFreshProbeInfo,
  seedProbeResults,
} from '@/features/play/lib/sourceProbeStore';
import {
  type SourceSelectionContext,
  compareSourceRoutePreference,
  EMPTY_SOURCE_SELECTION_CONTEXT,
} from '@/features/play/lib/sourceRoutePreference';
import {
  type SourcePlaybackStat,
  compareSourcePlaybackPreference,
} from '@/lib/source-playback-stats';
import {
  readSourceWorkFailures,
  sourceWorkFailureKey,
} from '@/lib/source-work-failures';
import type { SearchResult } from '@/lib/types';

// 同一次播放意图内最多自动换源的次数，防止所有源都坏时无限轮换
export const AUTO_SOURCE_SWITCH_MAX_ATTEMPTS = 3;

export const SPEED_TIER_BASE_KBPS = 256;

export function buildAutoSwitchSourceKey(source: string, id: string): string {
  return `${source}-${id}`;
}

export function parseLoadSpeedKBps(loadSpeed?: string): number {
  const match = loadSpeed
    ?.trim()
    .match(/^([\d.]+)\s*(Mbps|Mb\/s|KB\/s|MB\/s)$/);
  if (!match) return 0;

  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value) || value <= 0) return 0;

  switch (match[2]) {
    case 'Mbps':
    case 'Mb/s':
      return (value * 1024) / 8;
    case 'MB/s':
      return value * 1024;
    default:
      return value;
  }
}

export function getSpeedTier(speedKBps: number): number {
  if (!Number.isFinite(speedKBps) || speedKBps < SPEED_TIER_BASE_KBPS) {
    return -1;
  }
  return Math.floor(Math.log2(speedKBps / SPEED_TIER_BASE_KBPS));
}

export function getQualityRank(quality?: string): number {
  if (!quality || quality === '未知' || quality === '错误') {
    return 0;
  }

  const normalized = quality.toUpperCase();
  if (normalized.includes('4K') || normalized.includes('2160')) {
    return 5;
  }
  if (normalized.includes('2K') || normalized.includes('1440')) {
    return 4;
  }
  if (normalized.includes('1080')) {
    return 3;
  }
  if (normalized.includes('720')) {
    return 2;
  }
  if (normalized.includes('480')) {
    return 1;
  }
  return 0;
}

export interface MeasuredSourceCandidate {
  candidate: { source: string; id: string };
  index: number;
  speedKBps: number;
  speedTier: number;
  qualityRank: number;
  pingTime: number;
}

export interface SourceComparisonContext {
  selectionContext: SourceSelectionContext;
  playbackStats: ReadonlyMap<string, SourcePlaybackStat>;
  workFailures: ReadonlySet<string>;
  now: number;
}

export function buildMeasuredSourceCandidate(
  candidate: { source: string; id: string },
  index: number,
  videoInfo?: VideoInfo,
): MeasuredSourceCandidate {
  const usable =
    videoInfo &&
    !videoInfo.hasError &&
    !videoInfo.missingEpisode &&
    videoInfo.loadSpeed !== '测量中...'
      ? videoInfo
      : undefined;
  const speedKBps = usable ? parseLoadSpeedKBps(usable.loadSpeed) : 0;
  return {
    candidate,
    index,
    speedKBps,
    speedTier: getSpeedTier(speedKBps),
    qualityRank: usable ? getQualityRank(usable.quality) : 0,
    pingTime:
      usable && Number.isFinite(usable.pingTime) && usable.pingTime >= 0
        ? usable.pingTime
        : Number.MAX_SAFE_INTEGER,
  };
}

/**
 * 面板排序与自动换源共用的候选比较规则：
 * 作品近期失败排后 → 线路与可靠性/健康偏好 → 本地播放偏好 →
 * 速度 2 倍对数分档 → 画质档 → 延迟升序 → 原始速度 → 原顺序。
 */
export function compareMeasuredSourceCandidates(
  a: MeasuredSourceCandidate,
  b: MeasuredSourceCandidate,
  context: SourceComparisonContext,
): number {
  const { selectionContext, playbackStats, workFailures, now } = context;
  return (
    compareSourceRoutePreference(
      a.candidate,
      b.candidate,
      selectionContext,
      playbackStats,
      now,
      workFailures,
    ) ||
    compareSourcePlaybackPreference(
      playbackStats.get(a.candidate.source),
      playbackStats.get(b.candidate.source),
      now,
    ) ||
    b.speedTier - a.speedTier ||
    b.qualityRank - a.qualityRank ||
    a.pingTime - b.pingTime ||
    b.speedKBps - a.speedKBps ||
    a.index - b.index
  );
}

export function selectAutoSwitchCandidates({
  availableSources,
  excludedKeys,
  referenceDetail,
  referenceEpisodeIndex,
}: {
  availableSources: readonly SearchResult[];
  excludedKeys: ReadonlySet<string>;
  referenceDetail: SearchResult | null;
  referenceEpisodeIndex: number;
}): SearchResult[] {
  return availableSources.filter((candidate) => {
    if (
      excludedKeys.has(buildAutoSwitchSourceKey(candidate.source, candidate.id))
    ) {
      return false;
    }
    if (!candidate.episodes?.length) {
      return false;
    }
    return resolveEpisodeTargetIndex(
      referenceDetail,
      referenceEpisodeIndex,
      candidate,
    ).preserveProgress;
  });
}

// 多个采集站常转载同一 CDN 地址；目标集地址与本次已失败地址相同的候选排到最后。
// 只排后不排除：各源播放模式不同，同一地址经服务器中转仍可能可播。
export function deprioritizeFailedMediaUrls(
  candidates: readonly SearchResult[],
  failedMediaUrls: ReadonlySet<string>,
  referenceDetail: SearchResult | null,
  referenceEpisodeIndex: number,
): SearchResult[] {
  if (failedMediaUrls.size === 0) return [...candidates];
  const fresh: SearchResult[] = [];
  const repeated: SearchResult[] = [];
  for (const candidate of candidates) {
    const { index } = resolveEpisodeTargetIndex(
      referenceDetail,
      referenceEpisodeIndex,
      candidate,
    );
    const url = candidate.episodes?.[index];
    (url && failedMediaUrls.has(url) ? repeated : fresh).push(candidate);
  }
  return [...fresh, ...repeated];
}

// 近期作品级失败先排后，其次是有效测速失败；其余沿用共用的已测候选比较规则。
export function rankAutoSwitchCandidates(
  candidates: readonly SearchResult[],
  videoInfoByKey: ReadonlyMap<string, VideoQualityInfo>,
  playbackStats: ReadonlyMap<string, SourcePlaybackStat>,
  now = Date.now(),
  selectionContext: SourceSelectionContext = EMPTY_SOURCE_SELECTION_CONTEXT,
): SearchResult[] {
  // 面板尚未挂载时也接入预计算结果；之后只消费 store，过期条目不回退到旧参数。
  seedProbeResults(videoInfoByKey, now);
  const workFailures = readSourceWorkFailures(now);
  const comparisonContext: SourceComparisonContext = {
    selectionContext,
    playbackStats,
    workFailures,
    now,
  };
  return candidates
    .map((candidate, index) => {
      const info = getFreshProbeInfo(
        buildAutoSwitchSourceKey(candidate.source, candidate.id),
        now,
      );
      const failed = info?.hasError === true;
      return {
        candidate,
        workFailed: workFailures.has(
          sourceWorkFailureKey(candidate.source, candidate.id),
        ),
        failed,
        measured: buildMeasuredSourceCandidate(
          candidate,
          index,
          failed ? undefined : info,
        ),
      };
    })
    .sort(
      (a, b) =>
        Number(a.workFailed) - Number(b.workFailed) ||
        Number(a.failed) - Number(b.failed) ||
        compareMeasuredSourceCandidates(
          a.measured,
          b.measured,
          comparisonContext,
        ),
    )
    .map(({ candidate }) => candidate);
}
