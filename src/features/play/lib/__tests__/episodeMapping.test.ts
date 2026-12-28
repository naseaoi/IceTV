import {
  extractEpisodeNumberFromTitle,
  resolveEpisodeTargetIndex,
} from '@/features/play/lib/episodeMapping';
import type { SearchResult } from '@/lib/types';

function createSearchResult(partial: Partial<SearchResult>): SearchResult {
  return {
    id: '1',
    title: 'test',
    poster: '',
    episodes: [],
    episodes_titles: [],
    source: 'source-a',
    source_name: 'Source A',
    year: '2026',
    ...partial,
  };
}

describe('episodeMapping', () => {
  it('能从常见集标题里提取集数', () => {
    expect(extractEpisodeNumberFromTitle('第06集')).toBe(6);
    expect(extractEpisodeNumberFromTitle('EP 12')).toBe(12);
    expect(extractEpisodeNumberFromTitle('01')).toBe(1);
    expect(extractEpisodeNumberFromTitle('SP1')).toBeNull();
    expect(extractEpisodeNumberFromTitle('特别篇')).toBeNull();
  });

  it('换源时会按逻辑集数映射到目标源，而不是直接复用数组下标', () => {
    const currentDetail = createSearchResult({
      episodes: ['a1', 'a2', 'a3'],
      episodes_titles: ['01', '02', '03'],
    });
    const targetDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: ['sp', 'b1', 'b2', 'b3'],
      episodes_titles: ['特别篇', '第1集', '第2集', '第3集'],
    });

    expect(resolveEpisodeTargetIndex(currentDetail, 1, targetDetail)).toEqual({
      index: 2,
      preserveProgress: true,
    });
  });

  it('目标源没有对应集数时会回退到安全索引', () => {
    const currentDetail = createSearchResult({
      episodes: ['a1', 'a2', 'a3'],
      episodes_titles: ['01', '02', '03'],
    });
    const targetDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: ['b1'],
      episodes_titles: ['第1集'],
    });

    expect(resolveEpisodeTargetIndex(currentDetail, 2, targetDetail)).toEqual({
      index: 0,
      preserveProgress: false,
    });
  });

  it('当前不是首集时，目标源若只能回退到第1集，应视为无法继承当前集', () => {
    const currentDetail = createSearchResult({
      episodes: ['a1', 'a2', 'a3', 'a4'],
      episodes_titles: ['01', '02', '03', '04'],
    });
    const targetDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: ['b1'],
      episodes_titles: ['第1集'],
    });

    expect(resolveEpisodeTargetIndex(currentDetail, 3, targetDetail)).toEqual({
      index: 0,
      preserveProgress: false,
    });
  });

  it('目标源在原集数基础上多了 OVA 时，按标题数字命中正集', () => {
    const currentDetail = createSearchResult({
      episodes: Array.from({ length: 12 }, (_, i) => `a${i + 1}`),
      episodes_titles: Array.from(
        { length: 12 },
        (_, i) => `${String(i + 1).padStart(2, '0')}`,
      ),
    });
    const targetDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: [...Array.from({ length: 12 }, (_, i) => `b${i + 1}`), 'b-ova'],
      episodes_titles: [
        ...Array.from({ length: 12 }, (_, i) => `第${i + 1}集`),
        'OVA',
      ],
    });

    expect(resolveEpisodeTargetIndex(currentDetail, 8, targetDetail)).toEqual({
      index: 8,
      preserveProgress: true,
    });
  });

  it('两边都是连续编号但起点不同(Part.2 续编号)时，按相对位置继承', () => {
    const currentDetail = createSearchResult({
      episodes: Array.from({ length: 12 }, (_, i) => `a${i + 1}`),
      episodes_titles: Array.from({ length: 12 }, (_, i) => `${i + 14}`),
    });
    const targetDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: Array.from({ length: 12 }, (_, i) => `b${i + 1}`),
      episodes_titles: Array.from({ length: 12 }, (_, i) => `第${i + 1}集`),
    });

    // 当前"22"(下标8) → 目标"第9集"(下标8)
    expect(resolveEpisodeTargetIndex(currentDetail, 8, targetDetail)).toEqual({
      index: 8,
      preserveProgress: true,
    });
    // 反向:从 1..12 切到 14..25
    expect(resolveEpisodeTargetIndex(targetDetail, 7, currentDetail)).toEqual({
      index: 7,
      preserveProgress: true,
    });
  });

  it('连续编号但集数长度不同(全集 vs Part.2)时不做相对位置映射', () => {
    const fullDetail = createSearchResult({
      episodes: Array.from({ length: 25 }, (_, i) => `a${i + 1}`),
      episodes_titles: Array.from({ length: 25 }, (_, i) => `${i + 1}`),
    });
    const partDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: Array.from({ length: 12 }, (_, i) => `b${i + 1}`),
      episodes_titles: Array.from({ length: 12 }, (_, i) => `${i + 14}`),
    });

    // 全集第5集在 Part.2(14..25) 中不存在
    expect(resolveEpisodeTargetIndex(fullDetail, 4, partDetail)).toEqual({
      index: 4,
      preserveProgress: false,
    });
  });

  it('目标源标题里漏了当前集时拒绝按下标硬塞，preserveProgress=false', () => {
    const currentDetail = createSearchResult({
      episodes: Array.from({ length: 12 }, (_, i) => `a${i + 1}`),
      episodes_titles: Array.from(
        { length: 12 },
        (_, i) => `${String(i + 1).padStart(2, '0')}`,
      ),
    });
    // 目标源缺第 9 集，标题分别是 01..08, 10, 11, 12
    const targetDetail = createSearchResult({
      source: 'source-c',
      source_name: 'Source C',
      episodes: [
        'c1',
        'c2',
        'c3',
        'c4',
        'c5',
        'c6',
        'c7',
        'c8',
        'c10',
        'c11',
        'c12',
      ],
      episodes_titles: [
        '第1集',
        '第2集',
        '第3集',
        '第4集',
        '第5集',
        '第6集',
        '第7集',
        '第8集',
        '第10集',
        '第11集',
        '第12集',
      ],
    });

    expect(resolveEpisodeTargetIndex(currentDetail, 8, targetDetail)).toEqual({
      index: 8,
      preserveProgress: false,
    });
  });

  it('目标源标题是剧情名而非集号时，按下标兜底允许换源', () => {
    const currentDetail = createSearchResult({
      episodes: Array.from({ length: 130 }, (_, i) => `a${i + 1}`),
      episodes_titles: Array.from({ length: 130 }, (_, i) => `第${i + 1}集`),
    });
    const targetDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: Array.from({ length: 110 }, (_, i) => `b${i + 1}`),
      episodes_titles: Array.from(
        { length: 110 },
        (_, i) => `剧情名-${String.fromCharCode(0x4e00 + i)}`,
      ),
    });

    expect(resolveEpisodeTargetIndex(currentDetail, 89, targetDetail)).toEqual({
      index: 89,
      preserveProgress: true,
    });
  });

  it('源A有规范集号、源B 无 episodes_titles 时，按下标兜底允许换源', () => {
    const currentDetail = createSearchResult({
      episodes: Array.from({ length: 130 }, (_, i) => `a${i + 1}`),
      episodes_titles: Array.from({ length: 130 }, (_, i) => `第${i + 1}集`),
    });
    const targetDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: Array.from({ length: 110 }, (_, i) => `b${i + 1}`),
      episodes_titles: [],
    });

    expect(resolveEpisodeTargetIndex(currentDetail, 89, targetDetail)).toEqual({
      index: 89,
      preserveProgress: true,
    });
  });

  it('两边都没有 episodes_titles 且总集数相等时，按下标兜底视为可继承', () => {
    const currentDetail = createSearchResult({
      episodes: ['a1', 'a2', 'a3', 'a4'],
      episodes_titles: [],
    });
    const targetDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: ['b1', 'b2', 'b3', 'b4'],
      episodes_titles: [],
    });

    expect(resolveEpisodeTargetIndex(currentDetail, 2, targetDetail)).toEqual({
      index: 2,
      preserveProgress: true,
    });
  });

  it('两边都没有 episodes_titles 且下标在目标源范围内时，按下标兜底允许尝试', () => {
    const currentDetail = createSearchResult({
      episodes: ['a1', 'a2', 'a3', 'a4'],
      episodes_titles: [],
    });
    const targetDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: ['b1', 'b2', 'b3'],
      episodes_titles: [],
    });

    expect(resolveEpisodeTargetIndex(currentDetail, 2, targetDetail)).toEqual({
      index: 2,
      preserveProgress: true,
    });
  });

  it('下标超出目标源范围时拒绝继承', () => {
    const currentDetail = createSearchResult({
      episodes: ['a1', 'a2', 'a3', 'a4'],
      episodes_titles: [],
    });
    const targetDetail = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: ['b1', 'b2'],
      episodes_titles: [],
    });

    expect(resolveEpisodeTargetIndex(currentDetail, 3, targetDetail)).toEqual({
      index: 0,
      preserveProgress: false,
    });
  });

  describe('分组片源映射', () => {
    const multiLineMovie = createSearchResult({
      source: 'ganfan',
      episodes: ['g1', 'g2', 'g3'],
      episodes_titles: ['正片', '正片', '正片'],
      episode_group_kind: 'lines',
      episode_groups: [
        { label: '线路1', count: 1 },
        { label: '线路2', count: 1 },
        { label: '线路3', count: 1 },
      ],
    });
    const singleMovie = createSearchResult({
      source: 'ffzy',
      episodes: ['f1'],
      episodes_titles: ['HD'],
    });
    const anotherMultiLineMovie = createSearchResult({
      source: 'giri',
      episodes: ['r1', 'r2'],
      episodes_titles: [],
      episode_group_kind: 'lines',
      episode_groups: [
        { label: '超清', count: 1 },
        { label: '蓝光', count: 1 },
      ],
    });

    it('线路 2 的单集电影与单集源、另一个多线路源双向都能对上', () => {
      // 线路 2（全局索引 1）-> 单集源
      expect(resolveEpisodeTargetIndex(multiLineMovie, 1, singleMovie)).toEqual(
        {
          index: 0,
          preserveProgress: true,
        },
      );

      // 线路 2 无标题 -> 单集源
      expect(
        resolveEpisodeTargetIndex(
          { ...multiLineMovie, episodes_titles: [] },
          1,
          singleMovie,
        ),
      ).toEqual({
        index: 0,
        preserveProgress: true,
      });

      // 线路 2 -> 另一个多线路源
      expect(
        resolveEpisodeTargetIndex(multiLineMovie, 1, anotherMultiLineMovie),
      ).toEqual({
        index: 0,
        preserveProgress: true,
      });

      // 单集源 -> 多线路电影
      expect(resolveEpisodeTargetIndex(singleMovie, 0, multiLineMovie)).toEqual(
        {
          index: 0,
          preserveProgress: true,
        },
      );
    });

    it('多集线路组按组内偏移和组内标题切片映射，目标按先出现的组优先', () => {
      const currentLines = createSearchResult({
        source: 'ganfan',
        episodes: ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'],
        episodes_titles: [],
        episode_group_kind: 'lines',
        episode_groups: [
          { label: '线路1', count: 3 },
          { label: '线路2', count: 3 },
        ],
      });
      const targetSingle = createSearchResult({
        source: 'ffzy',
        episodes: ['f1', 'f2', 'f3'],
        episodes_titles: [],
      });
      // 线路 2 第 2 集（全局索引 4，组内偏移 1）-> 单线路源下标 1
      expect(resolveEpisodeTargetIndex(currentLines, 4, targetSingle)).toEqual({
        index: 1,
        preserveProgress: true,
      });

      // 目标有两条线路且第 1 组集数不足、第 2 组集数足够时，落到第 2 组对应全局索引
      const targetUnevenLines = createSearchResult({
        source: 'giri',
        episodes: ['t1', 't2', 'u1', 'u2', 'u3', 'u4'],
        episodes_titles: [],
        episode_group_kind: 'lines',
        episode_groups: [
          { label: '线路A', count: 2 },
          { label: '线路B', count: 4 },
        ],
      });
      expect(
        resolveEpisodeTargetIndex(currentLines, 5, targetUnevenLines),
      ).toEqual({
        index: 4,
        preserveProgress: true,
      });

      // 目标多线路均有标题集号时，保持先出现的组优先
      const targetTitledLines = createSearchResult({
        source: 'giri',
        episodes: ['t1', 't2', 't3', 'u1', 'u2', 'u3'],
        episodes_titles: ['第1集', '第2集', '第3集', '第1集', '第2集', '第3集'],
        episode_group_kind: 'lines',
        episode_groups: [
          { label: '繁中', count: 3 },
          { label: '简中', count: 3 },
        ],
      });
      expect(
        resolveEpisodeTargetIndex(currentLines, 4, targetTitledLines),
      ).toEqual({
        index: 1,
        preserveProgress: true,
      });
    });

    it('目标线路各组集数均不足时判缺集，不因拼接总数足够落到另一条线路', () => {
      const current = createSearchResult({
        episodes: ['a1', 'a2', 'a3', 'a4'],
        episodes_titles: [],
      });
      const targetShortLines = createSearchResult({
        source: 'ganfan',
        episodes: ['t1', 't2', 'u1', 'u2', 'v1', 'v2'],
        episodes_titles: [],
        episode_group_kind: 'lines',
        episode_groups: [
          { label: '线路1', count: 2 },
          { label: '线路2', count: 2 },
          { label: '线路3', count: 2 },
        ],
      });
      // 当前第 4 集（偏移 3），目标虽拼接有 6 集，但每条线路仅 2 集 -> 判缺集
      expect(resolveEpisodeTargetIndex(current, 3, targetShortLines)).toEqual({
        index: 0,
        preserveProgress: false,
      });

      // 目标每条线路都是明确集号且都缺第 3 集时同样判缺集
      const targetMissingEp3 = createSearchResult({
        source: 'giri',
        episodes: ['t1', 't2', 't4', 't5', 'u1', 'u2', 'u4', 'u5'],
        episodes_titles: [
          '第1集',
          '第2集',
          '第4集',
          '第5集',
          '第1集',
          '第2集',
          '第4集',
          '第5集',
        ],
        episode_group_kind: 'lines',
        episode_groups: [
          { label: '繁中', count: 4 },
          { label: '简中', count: 4 },
        ],
      });
      expect(resolveEpisodeTargetIndex(current, 2, targetMissingEp3)).toEqual({
        index: 2,
        preserveProgress: false,
      });
    });

    it('季分组与未知分组保持按全局索引映射，不受线路规则影响', () => {
      const seasonsSource = createSearchResult({
        source: 'xgcartoon',
        episodes: ['s1e1', 's1e2', 's2e1', 's2e2'],
        episodes_titles: [],
        episode_group_kind: 'seasons',
        episode_groups: [
          { label: '第一季', count: 2 },
          { label: '第二季', count: 2 },
        ],
      });
      const targetFour = createSearchResult({
        source: 'ffzy',
        episodes: ['f1', 'f2', 'f3', 'f4'],
        episodes_titles: [],
      });
      expect(resolveEpisodeTargetIndex(seasonsSource, 2, targetFour)).toEqual({
        index: 2,
        preserveProgress: true,
      });
      expect(resolveEpisodeTargetIndex(targetFour, 2, seasonsSource)).toEqual({
        index: 2,
        preserveProgress: true,
      });

      const unknownGrouped = {
        ...seasonsSource,
        episode_group_kind: undefined,
      };
      expect(resolveEpisodeTargetIndex(unknownGrouped, 2, targetFour)).toEqual({
        index: 2,
        preserveProgress: true,
      });
    });
  });
});
