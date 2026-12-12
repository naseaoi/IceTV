import { NextRequest, NextResponse } from 'next/server';

import {
  episodeUrlCache,
  getEpisodeUrlCacheKey,
} from '@/app/api/episode-url/cache';
import { withAuthenticatedSourceProbeBudget } from '@/features/play/lib/sourceProbeGuard.server';
import type { ActiveUserInfo } from '@/lib/api-auth';
import { getAvailableApiSites, getConfigForRead } from '@/lib/config';
import { specialSourceAdapters } from '@/lib/downstream-sources/registry.server';
import { NoPlayableEpisodesError } from '@/lib/downstream-sources/shared';
import { parseLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { requireServerProxyQuota } from '@/lib/server-proxy-guard';
import { resourceLimitResponse } from '@/lib/server-resource-errors';

export const runtime = 'nodejs';
const IS_DEVELOPMENT = process.env.NODE_ENV !== 'production';

export async function GET(request: NextRequest) {
  return withAuthenticatedSourceProbeBudget(request, handleGet);
}

async function handleGet(request: NextRequest, guardResult: ActiveUserInfo) {
  const { searchParams } = new URL(request.url);
  const sourceCode = searchParams.get('source');
  const lazyUrl = searchParams.get('url');

  if (!sourceCode || !lazyUrl) {
    return NextResponse.json({ error: '缺少必要参数' }, { status: 400 });
  }

  const target = parseLazyEpisodeUrl(lazyUrl);
  if (!target) {
    return NextResponse.json({ error: '无效的集数地址' }, { status: 400 });
  }

  try {
    const config = await getConfigForRead();
    const apiSites = await getAvailableApiSites(
      guardResult.username,
      config,
      guardResult.userAccess,
    );
    const apiSite = apiSites.find((site) => site.key === sourceCode);

    const adapter = specialSourceAdapters[target.kind];
    if (!apiSite || !adapter || !adapter.matches(apiSite)) {
      return NextResponse.json({ error: '无效的API来源' }, { status: 400 });
    }

    const forceRefresh = searchParams.get('refresh') === '1';
    if (forceRefresh) {
      const quotaFailure = await requireServerProxyQuota(
        'episode-url-refresh',
        request,
        guardResult.username,
      );
      if (quotaFailure) return quotaFailure;
    }

    const cacheKey = getEpisodeUrlCacheKey(apiSite, lazyUrl);
    const loader = async () => {
      const resolved = await adapter.episode.resolve(
        apiSite,
        target.path,
        IS_DEVELOPMENT && !forceRefresh ? request.signal : undefined,
      );
      if (!resolved) throw new Error('播放地址解析失败');
      return resolved;
    };
    const url = forceRefresh
      ? await episodeUrlCache.refresh(cacheKey, loader, request.signal)
      : IS_DEVELOPMENT
        ? await loader()
        : await episodeUrlCache.getOrLoad(cacheKey, loader, request.signal);

    return NextResponse.json(
      { url },
      {
        headers: {
          'Cache-Control': 'private, no-store',
        },
      },
    );
  } catch (error) {
    const busy = resourceLimitResponse(error);
    if (busy) return busy;
    if (error instanceof NoPlayableEpisodesError) {
      return NextResponse.json(
        { error: error.message },
        { status: 404, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    if (!request.signal.aborted) console.error('播放地址解析失败:', error);
    return NextResponse.json({ error: '播放地址解析失败' }, { status: 500 });
  }
}
