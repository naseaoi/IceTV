'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef } from 'react';

import {
  warmupDanmakuForNavigation,
  warmupDanmakuSearchForNavigation,
} from '@/features/play/lib/danmaku/navigation-warmup';
import { usePendingNavigation } from '@/hooks/usePendingNavigation';
import { getAuthInfoFromBrowserCookie } from '@/lib/auth.client';
import {
  getCurrentNavigationPath,
  withReturnTo,
} from '@/lib/navigation-return';
import {
  canUseHoverPrefetch,
  canUseNetworkPrefetch,
  PREFETCH_INTENT_DELAY_MS,
  transferWarmedSearchToAggregateGroup,
  warmupSearchForTitle,
} from '@/lib/video-prefetch';

interface PosterPlayTarget {
  title: string;
  year?: string;
  type?: string;
}

// 按标题起播的海报类入口（豆瓣/Bangumi 卡片、首页精选）共用的跳转与预热
export function usePosterPlay({ title, year, type = '' }: PosterPlayTarget) {
  const router = useRouter();
  const { pending, navigate } = usePendingNavigation();
  const prefetchTimerRef = useRef<number | null>(null);

  const buildPlayUrl = useCallback(() => {
    return `/play?title=${encodeURIComponent(title.trim())}${
      year ? `&year=${year}` : ''
    }${type ? `&stype=${type}` : ''}`;
  }, [title, type, year]);

  const warmupDanmaku = useCallback(() => {
    void warmupDanmakuForNavigation({
      source: '',
      videoId: '',
      episodeIndex: 0,
      searchTitle: title,
      searchYear: year || '',
    });
  }, [title, year]);

  const play = useCallback(() => {
    if (pending) return;
    const playUrl = withReturnTo(buildPlayUrl(), getCurrentNavigationPath());
    const authInfo = getAuthInfoFromBrowserCookie();
    if (authInfo?.username) {
      if (canUseNetworkPrefetch()) {
        warmupDanmaku();
        transferWarmedSearchToAggregateGroup(title);
        warmupSearchForTitle(title);
      }
    }
    navigate(playUrl);
  }, [buildPlayUrl, navigate, pending, title, warmupDanmaku]);

  // hover / focus 预热：提前触发标题聚合搜索并预取播放页路由
  const prefetch = useCallback(() => {
    if (!canUseHoverPrefetch()) return;

    router.prefetch('/play');
    if (prefetchTimerRef.current) {
      window.clearTimeout(prefetchTimerRef.current);
    }
    prefetchTimerRef.current = window.setTimeout(() => {
      prefetchTimerRef.current = null;
      void warmupDanmakuSearchForNavigation(title);
      warmupSearchForTitle(title);
    }, PREFETCH_INTENT_DELAY_MS);
  }, [router, title]);

  const cancelPrefetch = useCallback(() => {
    if (!prefetchTimerRef.current) return;
    window.clearTimeout(prefetchTimerRef.current);
    prefetchTimerRef.current = null;
  }, []);

  useEffect(() => cancelPrefetch, [cancelPrefetch]);

  return { pending, play, prefetch, cancelPrefetch };
}

export function buildExternalSubjectUrl(
  subjectId?: number,
  isBangumi = false,
): string | null {
  if (!subjectId) {
    return null;
  }

  return isBangumi
    ? `https://bgm.tv/subject/${subjectId.toString()}`
    : `https://movie.douban.com/subject/${subjectId.toString()}`;
}

// 上游未评分时返回 0 或空串，这类值不展示
export function hasDisplayableRate(rate?: string): rate is string {
  return !!rate && Number.parseFloat(rate) > 0;
}
