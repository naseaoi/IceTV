import { renderHook } from '@testing-library/react';

import { useResultEntrance } from '@/features/search/hooks/useResultEntrance';
import { getSearchSnapshot } from '@/features/search/lib/searchSnapshotCache';
import type { SearchResult } from '@/lib/types';

jest.mock('@/features/search/lib/searchSnapshotCache', () => ({
  getSearchSnapshot: jest.fn(),
}));

const mockGetSearchSnapshot = getSearchSnapshot as jest.MockedFunction<
  typeof getSearchSnapshot
>;

function result(id: string): SearchResult {
  return { source: 'src', id } as SearchResult;
}

describe('useResultEntrance', () => {
  it('从空结果切到已缓存关键词时，过渡帧之后到达的缓存结果不重播', () => {
    const cached = [result('1'), result('2')];
    mockGetSearchSnapshot.mockImplementation((query) =>
      query === 'cached'
        ? ({ results: cached } as ReturnType<typeof getSearchSnapshot>)
        : null,
    );
    const empty: SearchResult[] = [];
    // 页面在渲染期间判断是否播放，渲染后 effect 才把结果记为已见，所以在渲染内取值
    const { result: hook, rerender } = renderHook(
      ({ query, results }) => {
        const shouldAnimate = useResultEntrance(query, results, true);
        return results.map((item) => shouldAnimate([item]));
      },
      { initialProps: { query: '', results: empty } },
    );

    // 关键词先变化，结果仍是上一状态的空数组
    rerender({ query: 'cached', results: empty });
    rerender({ query: 'cached', results: cached });
    expect(hook.current).toEqual([false, false]);

    // 之后陆续到达的新结果仍播放
    rerender({ query: 'cached', results: [...cached, result('3')] });
    expect(hook.current).toEqual([false, false, true]);
  });
});
