import { NextRequest, NextResponse } from 'next/server';

import {
  normalizeSearchQueryInput,
  shouldRequestSearchSuggestions,
} from '@/features/search/lib/searchQuery';
import {
  ActiveUserInfo,
  isGuardFailure,
  requireActiveUser,
} from '@/lib/api-auth';
import { getAvailableApiSites, getConfigForRead } from '@/lib/config';
import { searchFirstPageFromApi } from '@/lib/downstream';
import { normalizeSearchMatchText } from '@/lib/search-text';
import { getSourceHealthTiers } from '@/lib/source-health.server';
import { rankSourcesByHealth } from '@/lib/source-quality-policy';
import { yellowWords } from '@/lib/yellow';
import { AdminConfig } from '@/types/admin';

export const runtime = 'nodejs';

const WORD_SEPARATOR = /[ :：·、-]/;

export async function GET(request: NextRequest) {
  try {
    const guardResult = await requireActiveUser(request);
    if (isGuardFailure(guardResult)) return guardResult.response;

    const config = await getConfigForRead();
    const { searchParams } = new URL(request.url);
    const query = normalizeSearchQueryInput(searchParams.get('q') || '');

    if (!shouldRequestSearchSuggestions(query)) {
      return NextResponse.json(
        { suggestions: [] },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    // 生成建议
    const suggestions = await generateSuggestions(
      config,
      query,
      guardResult,
      request.signal,
    );

    return NextResponse.json(
      { suggestions },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    console.error('获取搜索建议失败', error);
    return NextResponse.json({ error: '获取搜索建议失败' }, { status: 500 });
  }
}

async function generateSuggestions(
  config: Readonly<AdminConfig>,
  query: string,
  auth: ActiveUserInfo,
  signal?: AbortSignal,
): Promise<
  Array<{
    text: string;
    type: 'exact' | 'related' | 'suggestion';
    score: number;
  }>
> {
  const queryLower = normalizeSearchMatchText(query);

  const [availableSites, sourceHealthTiers] = await Promise.all([
    getAvailableApiSites(auth.username, config, auth.userAccess),
    getSourceHealthTiers(),
  ]);
  const apiSites = rankSourcesByHealth(availableSites, sourceHealthTiers);
  let realKeywords: string[] = [];

  if (apiSites.length > 0) {
    // 取第一个可用的数据源进行搜索
    const firstSite = apiSites[0];
    const results = await searchFirstPageFromApi(firstSite, query, { signal });

    realKeywords = Array.from(
      new Set(
        results
          .filter(
            (r: any) =>
              config.SiteConfig.DisableYellowFilter ||
              !yellowWords.some((word: string) =>
                (r.type_name || '').includes(word),
              ),
          )
          .map((r: any) => r.title)
          .filter(Boolean)
          .flatMap((title: string) => {
            const matches = title
              .split(WORD_SEPARATOR)
              .filter(
                (word) =>
                  word.length > 1 &&
                  normalizeSearchMatchText(word).includes(queryLower),
              );
            if (matches.length) return matches;
            return title.length > 1 &&
              normalizeSearchMatchText(title).includes(queryLower)
              ? [title]
              : [];
          }),
      ),
    ).slice(0, 8);
  }

  // 根据关键词与查询的匹配程度计算分数，并动态确定类型
  const realSuggestions = realKeywords.map((word) => {
    const wordLower = normalizeSearchMatchText(word);
    const queryWords = queryLower.split(WORD_SEPARATOR);

    // 计算匹配分数：完全匹配得分更高
    let score = 1.0;
    if (wordLower === queryLower) {
      score = 2.0; // 完全匹配
    } else if (
      wordLower.startsWith(queryLower) ||
      wordLower.endsWith(queryLower)
    ) {
      score = 1.8; // 前缀或后缀匹配
    } else if (queryWords.some((qw) => wordLower.includes(qw))) {
      score = 1.5; // 包含查询词
    }

    // 根据匹配程度确定类型
    let type: 'exact' | 'related' | 'suggestion' = 'related';
    if (score >= 2.0) {
      type = 'exact';
    } else if (score >= 1.5) {
      type = 'related';
    } else {
      type = 'suggestion';
    }

    return {
      text: word,
      type,
      score,
    };
  });

  // 按分数降序排列，相同分数按类型优先级排列
  const sortedSuggestions = realSuggestions.sort((a, b) => {
    if (a.score !== b.score) {
      return b.score - a.score; // 分数高的在前
    }
    // 分数相同时，按类型优先级：exact > related > suggestion
    const typePriority = { exact: 3, related: 2, suggestion: 1 };
    return typePriority[b.type] - typePriority[a.type];
  });

  return sortedSuggestions;
}
