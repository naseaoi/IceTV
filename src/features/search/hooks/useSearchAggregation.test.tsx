import { act, renderHook, waitFor } from '@testing-library/react';

import {
  FilterState,
  reconcileSearchFilter,
  useSearchAggregation,
} from '@/features/search/hooks/useSearchAggregation';
import type { SearchResult } from '@/lib/types';

const emptyFilter: FilterState = {
  source: 'all',
  contentType: 'all',
  title: 'all',
  year: 'all',
  yearOrder: 'none',
};

function createResult(partial: Partial<SearchResult>): SearchResult {
  return {
    id: partial.id || 'id',
    title: partial.title || 'Title',
    poster: partial.poster || '',
    episodes: partial.episodes || ['https://example.com/video.m3u8'],
    episodes_titles: partial.episodes_titles || ['1'],
    source: partial.source || 'source-a',
    source_name: partial.source_name || 'Source A',
    year: partial.year || '2026',
    ...partial,
  };
}

describe('useSearchAggregation', () => {
  it.each<FilterState['contentType']>(['all', 'film', 'short-drama', 'manju'])(
    '非聚合按每条标签筛选：%s',
    async (contentType) => {
      const shortDramas = [
        { type_name: '爽文短剧' },
        { type_name: '短剧大全' },
        { type_name: '微短剧' },
        { type_name: '短劇' },
        { class: '都市,爱情,短剧' },
      ].map((tags, index) =>
        createResult({ id: `short-${index}`, title: `短剧${index}`, ...tags }),
      );
      const manjus = [
        { type_name: 'AI漫剧' },
        { class: '漫剧' },
        { type_name: 'AI漫剧', class: '短剧' },
      ].map((tags, index) =>
        createResult({ id: `manju-${index}`, title: `漫剧${index}`, ...tags }),
      );
      const films = [
        createResult({ id: 'missing', title: 'Missing' }),
        createResult({
          id: 'film',
          title: 'Film',
          type_name: '电影',
          class: '剧情,短片',
        }),
      ];
      const searchResults = [...films, ...shortDramas, ...manjus];
      const { result } = renderHook(() =>
        useSearchAggregation({
          searchResults,
          filterAll: { ...emptyFilter, contentType },
          filterAgg: emptyFilter,
          searchQuery: 'Title',
        }),
      );
      await waitFor(() => expect(result.current.isMatchingLoading).toBe(false));
      expect(result.current.filteredAllResults).toEqual(
        contentType === 'all'
          ? searchResults
          : contentType === 'film'
            ? films
            : contentType === 'short-drama'
              ? shortDramas
              : manjus,
      );
    },
  );

  it('同名作品任一源标短剧时整组归为短剧，来源筛选仍收缩播放候选', async () => {
    const film = createResult({
      id: 'film',
      source: 'a',
      source_name: '影视源',
    });
    const short = createResult({
      id: 'short',
      source: 'b',
      source_name: '短剧源',
      class: '爱情,短劇',
      episodes: ['1.m3u8', '2.m3u8'],
      douban_id: 123,
    });
    const searchResults = [film, short];
    const { result, rerender } = renderHook(
      ({ filter }: { filter: FilterState }) =>
        useSearchAggregation({
          searchResults,
          filterAll: filter,
          filterAgg: filter,
          searchQuery: 'Title',
        }),
      { initialProps: { filter: emptyFilter } },
    );
    await waitFor(() => expect(result.current.isMatchingLoading).toBe(false));
    const mapKey = result.current.filteredAggResults[0].mapKey;
    const cardHandle = {
      setDoubanId: jest.fn(),
      setEpisodes: jest.fn(),
      setSourceNames: jest.fn(),
    };
    result.current.getGroupRef(mapKey).current = cardHandle;
    rerender({ filter: { ...emptyFilter, contentType: 'short-drama' } });
    expect(result.current.filteredAggResults).toEqual([
      expect.objectContaining({ mapKey, group: [film, short] }),
    ]);
    rerender({
      filter: { ...emptyFilter, source: 'b', contentType: 'short-drama' },
    });
    expect(result.current.filteredAggResults[0]).toMatchObject({
      group: [short],
      stats: { episodes: 2, source_names: ['短剧源'], douban_id: 123 },
    });
    expect(cardHandle.setEpisodes).toHaveBeenLastCalledWith(2);
    expect(cardHandle.setSourceNames).toHaveBeenLastCalledWith(['短剧源']);
    rerender({ filter: { ...emptyFilter, contentType: 'film' } });
    expect(result.current.filteredAggResults).toEqual([]);
    expect(result.current.filteredAllResults).toEqual([]);

    for (const [source, contentType, expected] of [
      ['a', 'short-drama', [film]],
      ['b', 'film', []],
      ['a', 'film', []],
      ['b', 'short-drama', [short]],
    ] as const) {
      const filter = { ...emptyFilter, source, contentType };
      rerender({ filter });
      expect(result.current.filteredAllResults).toEqual(expected);
      expect(
        result.current.filteredAggResults.flatMap((item) => item.group),
      ).toEqual(expected);
      expect(
        reconcileSearchFilter(
          filter,
          result.current.filterOptions.categoriesAgg,
        ),
      ).toEqual(filter);
    }
  });

  it('混合组内未标注成员优先跟随短剧，类型筛选收缩组成员并同步卡片统计', async () => {
    const short = createResult({
      id: 'short',
      source: 'a',
      source_name: '短剧源',
      type_name: '短剧',
      episodes: ['1.m3u8', '2.m3u8'],
      douban_id: 111,
    });
    const manju = createResult({
      id: 'manju',
      source: 'b',
      source_name: '漫剧源',
      type_name: 'AI漫剧',
      episodes: ['1.m3u8', '2.m3u8', '3.m3u8'],
      douban_id: 222,
    });
    const untagged = createResult({
      id: 'untagged',
      source: 'c',
      source_name: '普通源',
      episodes: ['1.m3u8', '2.m3u8', '3.m3u8'],
    });
    const searchResults = [short, manju, untagged];
    const { result, rerender } = renderHook(
      ({ filter }: { filter: FilterState }) =>
        useSearchAggregation({
          searchResults,
          filterAll: filter,
          filterAgg: filter,
          searchQuery: 'Title',
        }),
      { initialProps: { filter: emptyFilter } },
    );
    await waitFor(() => expect(result.current.isMatchingLoading).toBe(false));
    const mapKey = result.current.filteredAggResults[0].mapKey;
    const cardHandle = {
      setDoubanId: jest.fn(),
      setEpisodes: jest.fn(),
      setSourceNames: jest.fn(),
    };
    result.current.getGroupRef(mapKey).current = cardHandle;

    rerender({ filter: { ...emptyFilter, contentType: 'short-drama' } });
    expect(result.current.filteredAllResults).toEqual([short, untagged]);
    expect(result.current.filteredAggResults).toEqual([
      expect.objectContaining({
        mapKey,
        group: [short, untagged],
        stats: {
          episodes: 2,
          source_names: ['短剧源', '普通源'],
          douban_id: 111,
        },
      }),
    ]);
    expect(cardHandle.setEpisodes).toHaveBeenLastCalledWith(2);
    expect(cardHandle.setSourceNames).toHaveBeenLastCalledWith([
      '短剧源',
      '普通源',
    ]);

    rerender({ filter: { ...emptyFilter, contentType: 'manju' } });
    expect(result.current.filteredAllResults).toEqual([manju]);
    expect(result.current.filteredAggResults).toEqual([
      expect.objectContaining({
        mapKey,
        group: [manju],
        stats: {
          episodes: 3,
          source_names: ['漫剧源'],
          douban_id: 222,
        },
      }),
    ]);
    expect(cardHandle.setEpisodes).toHaveBeenLastCalledWith(3);
    expect(cardHandle.setSourceNames).toHaveBeenLastCalledWith(['漫剧源']);
    expect(cardHandle.setDoubanId).toHaveBeenLastCalledWith(222);

    rerender({ filter: { ...emptyFilter, contentType: 'film' } });
    expect(result.current.filteredAggResults).toEqual([]);
    expect(result.current.filteredAllResults).toEqual([]);
  });

  it('组内只有漫剧和未标注成员时，未标注成员跟随归为漫剧', async () => {
    const untagged = createResult({
      id: 'untagged',
      source: 'a',
      source_name: '普通源',
    });
    const manju = createResult({
      id: 'manju',
      source: 'b',
      source_name: '漫剧源',
      type_name: 'AI漫剧',
    });
    const { result, rerender } = renderHook(
      ({ filter }: { filter: FilterState }) =>
        useSearchAggregation({
          searchResults: [untagged, manju],
          filterAll: filter,
          filterAgg: filter,
          searchQuery: 'Title',
        }),
      { initialProps: { filter: { ...emptyFilter, contentType: 'manju' } } },
    );
    await waitFor(() => expect(result.current.isMatchingLoading).toBe(false));
    expect(result.current.filteredAllResults).toEqual([untagged, manju]);
    expect(result.current.filteredAggResults).toEqual([
      expect.objectContaining({ group: [untagged, manju] }),
    ]);

    rerender({ filter: { ...emptyFilter, contentType: 'film' } });
    expect(result.current.filteredAllResults).toEqual([]);
    expect(result.current.filteredAggResults).toEqual([]);
  });

  it.each([
    ['  Title  ', false],
    ['   ', true],
  ])('按非空关键词提前加载匹配模块：%j', async (searchQuery, waiting) => {
    const { result, rerender } = renderHook(
      ({ searchResults }: { searchResults: SearchResult[] }) =>
        useSearchAggregation({
          searchResults,
          filterAll: emptyFilter,
          filterAgg: emptyFilter,
          searchQuery,
        }),
      { initialProps: { searchResults: [] as SearchResult[] } },
    );

    expect(result.current.isMatchingLoading).toBe(false);
    await act(async () => {});
    rerender({ searchResults: [createResult({ title: 'Title' })] });

    expect(result.current.isMatchingLoading).toBe(waiting);
    expect(result.current.filteredAggResults).toHaveLength(waiting ? 0 : 1);
  });

  it('updates aggregated results when streaming search appends results', async () => {
    const { result, rerender } = renderHook(
      ({ searchResults }: { searchResults: SearchResult[] }) =>
        useSearchAggregation({
          searchResults,
          filterAll: emptyFilter,
          filterAgg: emptyFilter,
          searchQuery: '从零开始',
        }),
      {
        initialProps: { searchResults: [] as SearchResult[] },
      },
    );

    expect(result.current.filteredAggResults).toHaveLength(0);
    expect(result.current.isMatchingLoading).toBe(false);

    rerender({
      searchResults: [
        createResult({
          id: '1',
          title: 'Re：从零开始的异世界生活',
          source: 'ffzy',
          source_name: '非凡影视',
          year: '2016',
        }),
      ],
    });

    expect(result.current.isMatchingLoading).toBe(true);
    await waitFor(() =>
      expect(result.current.filteredAggResults).toHaveLength(1),
    );
    expect(result.current.filteredAggResults[0].title).toBe(
      'Re：从零开始的异世界生活',
    );
    expect(
      result.current.filterOptions.categoriesAgg[0].options,
    ).toContainEqual({
      label: '非凡影视',
      value: 'ffzy',
    });
  });

  it('keeps only the selected source in aggregated playback group', async () => {
    const { result } = renderHook(() =>
      useSearchAggregation({
        searchResults: [
          createResult({
            id: 'a',
            title: 'Re：从零开始的异世界生活',
            source: 'ffzy',
            source_name: '非凡影视',
            year: '2016',
          }),
          createResult({
            id: 'b',
            title: 'Re：从零开始的异世界生活',
            source: 'lzi',
            source_name: '量子资源',
            year: '2016',
          }),
        ],
        filterAll: emptyFilter,
        filterAgg: {
          ...emptyFilter,
          source: 'lzi',
        },
        searchQuery: '从零开始',
      }),
    );

    await waitFor(() =>
      expect(result.current.filteredAggResults).toHaveLength(1),
    );
    expect(result.current.filteredAggResults[0].group).toEqual([
      expect.objectContaining({
        source: 'lzi',
        source_name: '量子资源',
      }),
    ]);
    expect(result.current.filteredAggResults[0].stats.source_names).toEqual([
      '量子资源',
    ]);
  });

  it('keeps selected source card stats while streaming appends other sources', async () => {
    const lziResult = createResult({
      id: 'b',
      title: 'Re：从零开始的异世界生活',
      source: 'lzi',
      source_name: '量子资源',
      year: '2016',
    });
    const ffzyResult = createResult({
      id: 'a',
      title: 'Re：从零开始的异世界生活',
      source: 'ffzy',
      source_name: '非凡影视',
      year: '2016',
    });

    const { result, rerender } = renderHook(
      ({ searchResults }: { searchResults: SearchResult[] }) =>
        useSearchAggregation({
          searchResults,
          filterAll: emptyFilter,
          filterAgg: {
            ...emptyFilter,
            source: 'lzi',
          },
          searchQuery: '从零开始',
        }),
      {
        initialProps: { searchResults: [lziResult] },
      },
    );

    await waitFor(() => expect(result.current.isMatchingLoading).toBe(false));
    const item = result.current.filteredAggResults[0];
    const cardHandle = {
      setDoubanId: jest.fn(),
      setEpisodes: jest.fn(),
      setSourceNames: jest.fn(),
    };

    result.current.getGroupRef(item.mapKey).current = cardHandle;

    rerender({
      searchResults: [lziResult, ffzyResult],
    });

    await waitFor(() =>
      expect(result.current.filteredAggResults).toHaveLength(1),
    );
    expect(result.current.filteredAggResults[0].group).toEqual([
      expect.objectContaining({
        source: 'lzi',
        source_name: '量子资源',
      }),
    ]);
    expect(cardHandle.setSourceNames).not.toHaveBeenCalledWith([
      '量子资源',
      '非凡影视',
    ]);
    expect(cardHandle.setSourceNames).not.toHaveBeenCalled();
  });
});

it('聚合选项来自代表标题和年份，来源筛选不改变代表口径', async () => {
  const searchResults = [
    createResult({ id: 'a', title: 'Re：从零开始', year: '2026', source: 'a' }),
    createResult({
      id: 'b',
      title: 'Re:从零开始',
      year: 'unknown',
      source: 'b',
    }),
  ];
  const { result, rerender } = renderHook(
    ({ filterAgg }) =>
      useSearchAggregation({
        searchResults,
        filterAll: emptyFilter,
        filterAgg,
        searchQuery: '从零开始',
      }),
    { initialProps: { filterAgg: emptyFilter } },
  );
  await waitFor(() => expect(result.current.isMatchingLoading).toBe(false));
  const { categoriesAll, categoriesAgg } = result.current.filterOptions;
  const values = (categories: typeof categoriesAll, key: string) =>
    categories
      .find((category) => category.key === key)
      ?.options.map((option) => option.value);
  expect(values(categoriesAll, 'year')).toContain('unknown');
  expect(values(categoriesAll, 'title')).toContain('Re:从零开始');
  expect(values(categoriesAgg, 'year')).toEqual(['all', '2026']);
  expect(values(categoriesAgg, 'title')).toEqual(['all', 'Re：从零开始']);
  expect(values(categoriesAgg, 'source')).toEqual(
    expect.arrayContaining(['a', 'b']),
  );
  const selected = {
    ...emptyFilter,
    title: 'Re:从零开始',
    year: 'unknown',
    source: 'b',
  };
  expect(reconcileSearchFilter(selected, categoriesAgg)).toEqual({
    ...emptyFilter,
    source: 'b',
  });
  expect(reconcileSearchFilter(selected, categoriesAll)).toEqual(selected);
  rerender({
    filterAgg: {
      ...emptyFilter,
      title: 'Re：从零开始',
      year: '2026',
      source: 'b',
    },
  });
  expect(result.current.filteredAggResults).toHaveLength(1);
  expect(result.current.filteredAggResults[0]).toMatchObject({
    title: 'Re：从零开始',
    year: '2026',
    group: [expect.objectContaining({ source: 'b' })],
  });
});
