'use client';

import { useEffect, useRef } from 'react';

import { getSearchSnapshot } from '@/features/search/lib/searchSnapshotCache';
import type { SearchResult } from '@/lib/types';

type ResultIdentity = Pick<SearchResult, 'source' | 'id'>;

function getIdentity(item: ResultIdentity) {
  return `${item.source}\0${item.id}`;
}

function getSnapshotKeys(query: string): Set<string> {
  return new Set(
    (query ? getSearchSnapshot(query)?.results : undefined)?.map(getIdentity) ??
      [],
  );
}

// 同一关键词下每条结果只在第一次出现时播放入场动画：虚拟滚动卸载重挂、缓存恢复、筛选切换都不重播。
// 已见集合只在提交后的 effect 中写入，StrictMode 重复渲染不会提前标为已见。
// cardsRendered 为 false（聚合视图等待匹配模块）时卡片尚未渲染，不记为已见。
export function useResultEntrance(
  query: string,
  results: SearchResult[],
  cardsRendered: boolean,
): (items: ResultIdentity[]) => boolean {
  const stateRef = useRef<{
    query: string;
    seenKeys: Set<string>;
    committedResults: SearchResult[];
  } | null>(null);
  if (stateRef.current === null) {
    stateRef.current = {
      query,
      // 挂载时已存在的结果（缓存恢复、前进后退返回）不播放
      seenKeys: new Set(results.map(getIdentity)),
      committedResults: results,
    };
  }

  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;

    // 关键词刚切换时可能先渲染上一关键词的旧结果，待结果数组真正切换后再重置已见集合
    if (
      state.query !== query &&
      results.length > 0 &&
      results === state.committedResults
    ) {
      return;
    }

    if (state.query !== query) {
      state.query = query;
      state.seenKeys = getSnapshotKeys(query);
    }

    state.committedResults = results;

    // 结果为空不清空已见集合：切关键词的过渡帧仍是空结果，清空会让刚恢复的缓存结果重播
    if (results.length === 0 || !cardsRendered) return;

    for (const item of results) {
      state.seenKeys.add(getIdentity(item));
    }
  }, [query, results, cardsRendered]);

  const state = stateRef.current;
  // 切到新关键词但已见集合尚未重置的这一帧，以该关键词的缓存快照为准
  const pendingSnapshotKeys =
    state.query !== query && results !== state.committedResults
      ? getSnapshotKeys(query)
      : null;

  return (items) => {
    if (items.length === 0) return false;
    const keys = items.map(getIdentity);
    if (state.query !== query) {
      return (
        pendingSnapshotKeys !== null &&
        keys.every((key) => !pendingSnapshotKeys.has(key))
      );
    }
    return keys.every((key) => !state.seenKeys.has(key));
  };
}
