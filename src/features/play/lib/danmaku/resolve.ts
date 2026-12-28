import {
  fetchDanmakuComments,
  rankCandidatesByEpisode,
  searchDanmakuCandidates,
} from '@/features/play/lib/danmaku/client';
import type { DanmakuLoadContext } from '@/features/play/lib/danmaku/context';
import {
  clearPersistedEpisodeId,
  getPersistedEpisodeId,
} from '@/features/play/lib/danmaku/episode-storage';
import { downsampleByTime } from '@/features/play/lib/danmaku/normalize';
import { applyOffset } from '@/features/play/lib/danmaku/plugin';
import {
  type DanmakuItem,
  DanmakuEpisodeNotFoundError,
} from '@/features/play/lib/danmaku/types';
import { fetchUserDanmaku } from '@/features/play/lib/danmaku/user-client';
import {
  buildDanmakuScopeKey,
  readDanmakuEpisodeSearchTitle,
  readDanmakuOffset,
  writeDanmakuEpisodeId,
  writeDanmakuEpisodeSearchTitle,
} from '@/lib/local-preferences';
import { getRuntimeConfig } from '@/lib/runtime-config';
import { type UserDanmakuItem, buildUserDanmakuKey } from '@/lib/user-danmaku';

export type DanmakuEnabledReader = () => boolean;

export interface UserDanmakuTarget {
  title?: string;
  year?: string;
  key: string;
  offset: number;
}

export interface DanmakuLoadOptions {
  forceRefresh?: boolean;
  onError?: (error?: unknown) => void;
  // 站点开启用户弹幕时回传本集的发送目标
  onUserTarget?: (target: UserDanmakuTarget) => void;
  // 连续切集时被替换的加载在各请求之间提前结束，后一集不必排队等它跑完
  isCurrent?: () => boolean;
}

export type { DanmakuLoadContext } from '@/features/play/lib/danmaku/context';

const MAX_CANDIDATE_ATTEMPTS = 6;

interface EpisodeCandidate {
  episodeId: number;
  persistOnSuccess: boolean;
  keyword: string;
}

async function resolveEpisodeCandidates(
  source: string,
  videoId: string,
  episodeIndex: number,
  matchEpisodeIndex: number,
  searchTitle: string,
  searchYear: string,
  forceRefresh = false,
  isCurrent: () => boolean = () => true,
): Promise<EpisodeCandidate[]> {
  const stored = await getPersistedEpisodeId(source, videoId, episodeIndex);
  if (stored) {
    const scopeKey = buildDanmakuScopeKey(source, videoId, episodeIndex);
    const keyword =
      (scopeKey && readDanmakuEpisodeSearchTitle(scopeKey)) || searchTitle;
    return [{ episodeId: stored, persistOnSuccess: false, keyword }];
  }

  if (!searchTitle || !isCurrent()) return [];

  const candidates = forceRefresh
    ? await searchDanmakuCandidates(searchTitle, undefined, { force: true })
    : await searchDanmakuCandidates(searchTitle);
  return rankCandidatesByEpisode(
    candidates,
    matchEpisodeIndex,
    searchTitle,
    searchYear,
  )
    .slice(0, MAX_CANDIDATE_ATTEMPTS)
    .map((candidate) => ({
      episodeId: candidate.episodeId,
      persistOnSuccess: true,
      keyword: searchTitle,
    }));
}

interface ThirdPartyDanmaku {
  items: DanmakuItem[];
  // 已确定的第三方弹幕集，加载失败但有已存映射时仍返回，供用户弹幕定位
  episodeId: number | null;
}

const NO_THIRD_PARTY: ThirdPartyDanmaku = { items: [], episodeId: null };

async function loadThirdPartyDanmaku(
  context: DanmakuLoadContext,
  scopeKey: string,
  options: DanmakuLoadOptions,
): Promise<ThirdPartyDanmaku> {
  const superseded = () => options.isCurrent?.() === false;
  const { matchEpisodeIndex } = context;
  try {
    let candidates = await resolveEpisodeCandidates(
      context.source,
      context.videoId,
      context.episodeIndex,
      matchEpisodeIndex,
      context.searchTitle,
      context.searchYear,
      options.forceRefresh,
      () => !superseded(),
    );

    let candidateIndex = 0;
    let attempts = 0;
    let refreshedMapping = false;
    const missingEpisodeIds = new Set<number>();
    while (
      candidateIndex < candidates.length &&
      attempts < MAX_CANDIDATE_ATTEMPTS + 1
    ) {
      if (superseded()) return NO_THIRD_PARTY;
      const candidate = candidates[candidateIndex];
      candidateIndex += 1;
      attempts += 1;
      let items: DanmakuItem[];
      let missingEpisode = false;
      try {
        items = await fetchDanmakuComments(candidate.episodeId, undefined, {
          force: options.forceRefresh,
          keyword: candidate.keyword,
        });
      } catch (error) {
        if (superseded()) return NO_THIRD_PARTY;
        if (!(error instanceof DanmakuEpisodeNotFoundError)) {
          options.onError?.(error);
          return {
            items: [],
            episodeId: candidate.persistOnSuccess ? null : candidate.episodeId,
          };
        }
        missingEpisode = true;
        missingEpisodeIds.add(candidate.episodeId);
        items = [];
      }

      if (superseded()) return NO_THIRD_PARTY;
      if (items.length === 0) {
        if (missingEpisode && !refreshedMapping) {
          // 搜索缓存里的候选也会过期；整次加载只重搜一次，共用评论尝试预算。
          refreshedMapping = true;
          if (superseded()) return NO_THIRD_PARTY;
          if (!candidate.persistOnSuccess) {
            await clearPersistedEpisodeId(
              context.source,
              context.videoId,
              context.episodeIndex,
            );
          }
          if (superseded()) return NO_THIRD_PARTY;
          const keyword = candidate.keyword || context.searchTitle;
          if (!keyword) return NO_THIRD_PARTY;
          const searched = await searchDanmakuCandidates(keyword, undefined, {
            force: true,
          });
          candidates = rankCandidatesByEpisode(
            searched,
            matchEpisodeIndex,
            keyword,
            context.searchYear,
          )
            .filter((item) => !missingEpisodeIds.has(item.episodeId))
            .slice(0, MAX_CANDIDATE_ATTEMPTS)
            .map((item) => ({
              episodeId: item.episodeId,
              persistOnSuccess: true,
              keyword,
            }));
          candidateIndex = 0;
        }
        continue;
      }

      if (candidate.persistOnSuccess) {
        writeDanmakuEpisodeId(scopeKey, candidate.episodeId);
        writeDanmakuEpisodeSearchTitle(scopeKey, candidate.keyword);
      }
      return { items, episodeId: candidate.episodeId };
    }

    return NO_THIRD_PARTY;
  } catch (error) {
    if (superseded()) return NO_THIRD_PARTY;
    console.warn('弹幕加载失败:', error);
    options.onError?.(error);
    return NO_THIRD_PARTY;
  }
}

function isUserDanmakuEnabled(): boolean {
  return getRuntimeConfig()?.ENABLE_USER_DANMAKU === true;
}

// 用户弹幕优先占用预算，第三方弹幕按剩余额度抽稀，合计不超过单集上限
function mergeUserDanmaku(
  thirdParty: DanmakuItem[],
  userItems: UserDanmakuItem[],
  limit: number,
): DanmakuItem[] {
  if (userItems.length === 0) return thirdParty;
  const budget = limit > 0 ? limit - userItems.length : thirdParty.length;
  const sampled = budget > 0 ? downsampleByTime(thirdParty, budget) : [];
  const merged: DanmakuItem[] = [...sampled];
  for (const item of userItems) {
    merged.push({
      text: item.text,
      time: item.time,
      mode: item.mode,
      color: item.color,
      border: item.mine,
    });
  }
  return merged.sort((a, b) => a.time - b.time);
}

export async function loadDanmakuForEpisode(
  context: DanmakuLoadContext,
  isEnabled: DanmakuEnabledReader,
  options: DanmakuLoadOptions = {},
): Promise<DanmakuItem[]> {
  if (!isEnabled()) return [];

  const scopeKey = buildDanmakuScopeKey(
    context.source,
    context.videoId,
    context.episodeIndex,
  );
  if (!scopeKey) return [];

  const { items, episodeId } =
    context.externalDanmakuEnabled === false
      ? NO_THIRD_PARTY
      : await loadThirdPartyDanmaku(context, scopeKey, {
          ...options,
          isCurrent: () => isEnabled() && options.isCurrent?.() !== false,
        });
  if (!isEnabled() || options.isCurrent?.() === false) return [];
  const offset = readDanmakuOffset(scopeKey);
  if (!isUserDanmakuEnabled()) return applyOffset(items, offset);

  const key = buildUserDanmakuKey(episodeId, scopeKey);
  options.onUserTarget?.({
    key,
    offset,
    title: context.searchTitle,
    year: context.searchYear,
  });
  try {
    const user = await fetchUserDanmaku(key);
    if (!isEnabled() || options.isCurrent?.() === false) return [];
    return applyOffset(mergeUserDanmaku(items, user.items, user.limit), offset);
  } catch (error) {
    if (!isEnabled() || options.isCurrent?.() === false) return [];
    console.warn('用户弹幕加载失败:', error);
    options.onError?.(error);
    return applyOffset(items, offset);
  }
}
