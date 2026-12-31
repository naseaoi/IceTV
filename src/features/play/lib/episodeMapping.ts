import {
  getContentEpisodeIndex,
  getEpisodeGroupKind,
  hasUsableEpisodeGroups,
  resolveEpisodeGroupPosition,
} from '@/lib/episode-groups';
import { SearchResult } from '@/lib/types';

export interface ResolvedEpisodeTarget {
  index: number;
  preserveProgress: boolean;
}

interface EpisodeSegment {
  start: number;
  count: number;
}

function getTargetSegments(detail: SearchResult): EpisodeSegment[] {
  const total = detail.episodes.length;
  if (
    hasUsableEpisodeGroups(detail.episode_groups, total) &&
    getEpisodeGroupKind(detail) === 'lines'
  ) {
    let start = 0;
    return detail.episode_groups.map((group) => {
      const segment = { start, count: group.count };
      start += group.count;
      return segment;
    });
  }
  return [{ start: 0, count: total }];
}

function normalizeEpisodeTitle(title: string): string {
  return title.normalize('NFKC').trim().toLowerCase();
}

export function extractEpisodeNumberFromTitle(title: string): number | null {
  const normalizedTitle = normalizeEpisodeTitle(title);
  if (!normalizedTitle) {
    return null;
  }

  const isSpecialEpisode =
    /^(?:sp|ova|oad|special|pv|cm)\s*[-_.]?\s*\d*/i.test(normalizedTitle) ||
    /特别篇|总集篇|预告|先行/.test(normalizedTitle);

  if (isSpecialEpisode) {
    return null;
  }

  const explicitMatch = normalizedTitle.match(
    /(?:第\s*|ep(?:isode)?\s*)?(\d+(?:\.\d+)?)(?:\s*[集话篇章]|$)/i,
  );
  if (explicitMatch) {
    const episodeNumber = Number.parseFloat(explicitMatch[1]);
    return Number.isFinite(episodeNumber) ? episodeNumber : null;
  }

  const genericMatch = normalizedTitle.match(/(\d+(?:\.\d+)?)/);
  if (!genericMatch) {
    return null;
  }

  const episodeNumber = Number.parseFloat(genericMatch[1]);
  return Number.isFinite(episodeNumber) ? episodeNumber : null;
}

function parseConsecutiveNumbering(titles: string[]): number[] | null {
  if (titles.length < 2) {
    return null;
  }
  const numbers: number[] = [];
  for (let i = 0; i < titles.length; i += 1) {
    const n = extractEpisodeNumberFromTitle(titles[i] || '');
    if (n === null || !Number.isInteger(n)) {
      return null;
    }
    if (i > 0 && n !== numbers[i - 1] + 1) {
      return null;
    }
    numbers.push(n);
  }
  return numbers;
}

function titlesLookLikeEpisodeNumbering(titles: string[]): boolean {
  if (titles.length < 2) {
    return false;
  }
  const numbers = new Set<number>();
  let validCount = 0;
  for (let i = 0; i < titles.length; i += 1) {
    const title = titles[i] || '';
    const n = extractEpisodeNumberFromTitle(title);
    if (n !== null) {
      validCount += 1;
      numbers.add(n);
    }
  }
  const threshold = Math.max(2, Math.floor(titles.length / 2));
  return validCount >= threshold && numbers.size >= threshold;
}

export function resolveEpisodeTargetIndex(
  currentDetail: SearchResult | null,
  currentIndex: number,
  targetDetail: SearchResult | null,
): ResolvedEpisodeTarget {
  const targetEpisodes = targetDetail?.episodes || [];
  if (targetEpisodes.length === 0) {
    return { index: 0, preserveProgress: false };
  }

  const safeCurrentIndex = Number.isInteger(currentIndex)
    ? Math.max(0, currentIndex)
    : 0;

  const currentAllTitles = currentDetail?.episodes_titles || [];
  const sourceOffset = getContentEpisodeIndex(currentDetail, safeCurrentIndex);
  const currentLinePosition =
    currentDetail && getEpisodeGroupKind(currentDetail) === 'lines'
      ? resolveEpisodeGroupPosition(
          currentDetail.episode_groups,
          safeCurrentIndex,
          currentDetail.episodes.length,
        )
      : null;
  const currentTitles = currentLinePosition
    ? currentAllTitles.slice(
        safeCurrentIndex - currentLinePosition.episodeOffset,
        safeCurrentIndex -
          currentLinePosition.episodeOffset +
          currentLinePosition.groupCount,
      )
    : currentAllTitles;

  const targetTitles = targetDetail?.episodes_titles || [];
  const currentEpisodeLabel =
    currentTitles[sourceOffset] || `${sourceOffset + 1}`;
  const currentEpisodeNumber =
    extractEpisodeNumberFromTitle(currentEpisodeLabel);
  const segments = getTargetSegments(targetDetail!);

  if (currentEpisodeNumber !== null && targetTitles.length > 0) {
    for (const segment of segments) {
      const titleLimit = Math.min(
        segment.count,
        Math.max(0, targetTitles.length - segment.start),
      );
      for (let offset = 0; offset < titleLimit; offset += 1) {
        const candidate =
          targetTitles[segment.start + offset] || `${offset + 1}`;
        if (extractEpisodeNumberFromTitle(candidate) === currentEpisodeNumber) {
          return { index: segment.start + offset, preserveProgress: true };
        }
      }
    }

    const currentSeq = parseConsecutiveNumbering(currentTitles);
    if (currentSeq) {
      for (const segment of segments) {
        const segmentTitles = targetTitles.slice(
          segment.start,
          segment.start + segment.count,
        );
        const targetSeq = parseConsecutiveNumbering(segmentTitles);
        if (
          targetSeq &&
          targetSeq.length === currentSeq.length &&
          sourceOffset < targetSeq.length
        ) {
          return {
            index: segment.start + sourceOffset,
            preserveProgress: true,
          };
        }
      }
    }
  }

  let fallbackIndex = 0;
  let hasFallback = false;
  for (const segment of segments) {
    if (sourceOffset >= segment.count) continue;
    if (!hasFallback) {
      fallbackIndex = segment.start + sourceOffset;
      hasFallback = true;
    }
    const segmentTitles = targetTitles.slice(
      segment.start,
      segment.start + segment.count,
    );
    if (
      currentEpisodeNumber !== null &&
      titlesLookLikeEpisodeNumbering(segmentTitles)
    ) {
      continue;
    }
    return { index: segment.start + sourceOffset, preserveProgress: true };
  }

  return { index: fallbackIndex, preserveProgress: false };
}
