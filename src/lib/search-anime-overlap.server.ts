import 'server-only';

import type { ApiSite } from '@/lib/config';
import { getContentKind } from '@/lib/content-kind';
import { isGirigiriSource } from '@/lib/downstream-sources/giri';
import { isXgcartoonSource } from '@/lib/downstream-sources/xgcartoon';
import { isXifanSource } from '@/lib/downstream-sources/xifan';
import type { SearchResult } from '@/lib/types';

// 诊断日志：评估「动漫专源按需搜索」的漏召回率与补搜延迟，有结论后移除。
// 不记关键词与用户，只记各源命中情况与相对聚合开始的耗时。
const ANIME_LABEL = /动漫|动画|番剧|新番|国漫|日漫|anime/i;

function isAnimeOnlySource(site: ApiSite): boolean {
  return (
    isGirigiriSource(site) || isXifanSource(site) || isXgcartoonSource(site)
  );
}

function hasAnimeLabel(result: SearchResult): boolean {
  return (
    ANIME_LABEL.test(`${result.type_name ?? ''} ${result.class ?? ''}`) &&
    getContentKind(result) !== 'manju'
  );
}

export interface AnimeOverlapRecorder {
  onResult: (site: ApiSite, results: SearchResult[]) => void;
  onError: (site: ApiSite) => void;
  finish: () => void;
}

export function createAnimeOverlapRecorder(
  apiSites: ApiSite[],
  now: () => number = Date.now,
): AnimeOverlapRecorder | null {
  const animeKeys = new Set(
    apiSites.filter(isAnimeOnlySource).map((site) => site.key),
  );
  if (animeKeys.size === 0 || animeKeys.size === apiSites.length) return null;
  const startedAt = now();
  const elapsed = () => now() - startedAt;
  const stats = {
    normalSources: apiSites.length - animeKeys.size,
    normalHit: 0,
    normalAnime: 0,
    normalFailed: 0,
    normalAnimeFirstMs: null as number | null,
    normalDoneMs: null as number | null,
    animeSources: animeKeys.size,
    animeHit: 0,
    animeFailed: 0,
    animeFirstMs: null as number | null,
  };
  let normalSettled = 0;
  const settleNormal = () => {
    normalSettled++;
    if (normalSettled === stats.normalSources) stats.normalDoneMs = elapsed();
  };

  return {
    onResult(site, results) {
      if (animeKeys.has(site.key)) {
        if (results.length === 0) return;
        stats.animeHit++;
        stats.animeFirstMs ??= elapsed();
        return;
      }
      if (results.length > 0) stats.normalHit++;
      if (results.some(hasAnimeLabel)) {
        stats.normalAnime++;
        stats.normalAnimeFirstMs ??= elapsed();
      }
      settleNormal();
    },
    onError(site) {
      if (animeKeys.has(site.key)) {
        stats.animeFailed++;
        return;
      }
      stats.normalFailed++;
      settleNormal();
    },
    finish() {
      console.warn('[search.anime-overlap]', JSON.stringify(stats));
    },
  };
}
