import { resolveSourceProbeEpisodeIndex } from '@/features/play/lib/sourceProbePolicy';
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

describe('sourceProbePolicy', () => {
  it('首集测速仍使用目标源第1集', () => {
    const targetSource = createSearchResult({
      episodes: ['b1', 'b2'],
      episodes_titles: ['第1集', '第2集'],
    });

    expect(
      resolveSourceProbeEpisodeIndex({
        activeDetail: null,
        currentEpisodeIndex: 0,
        targetSource,
      }),
    ).toBe(0);
  });

  it('非首集测速会按逻辑集数映射到目标源', () => {
    const activeDetail = createSearchResult({
      episodes: ['a1', 'a2', 'a3'],
      episodes_titles: ['01', '02', '03'],
    });
    const targetSource = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: ['sp', 'b1', 'b2', 'b3'],
      episodes_titles: ['特别篇', '第1集', '第2集', '第3集'],
    });

    expect(
      resolveSourceProbeEpisodeIndex({
        activeDetail,
        currentEpisodeIndex: 1,
        targetSource,
      }),
    ).toBe(2);
  });

  it('目标源无法承载当前集时返回 null', () => {
    const activeDetail = createSearchResult({
      episodes: ['a1', 'a2', 'a3', 'a4'],
      episodes_titles: ['01', '02', '03', '04'],
    });
    const targetSource = createSearchResult({
      source: 'source-b',
      source_name: 'Source B',
      episodes: ['b1'],
      episodes_titles: ['第1集'],
    });

    expect(
      resolveSourceProbeEpisodeIndex({
        activeDetail,
        currentEpisodeIndex: 3,
        targetSource,
      }),
    ).toBeNull();
  });

  it('真实片源标题形态（giri/ffzy/xifan 与仅含第06-28集的 bdzy）按逻辑集数对齐换源映射', () => {
    const bdzy = createSearchResult({
      source: 'bdzy',
      source_name: '百度资源',
      episodes: Array.from({ length: 23 }, (_, i) => `bd-${i + 6}`),
      episodes_titles: Array.from(
        { length: 23 },
        (_, i) => `第${String(i + 6).padStart(2, '0')}集`,
      ),
    });
    const ffzy = createSearchResult({
      source: 'ffzy',
      source_name: '非凡影视',
      episodes: Array.from({ length: 28 }, (_, i) => `ff-${i + 1}`),
      episodes_titles: Array.from(
        { length: 28 },
        (_, i) => `第${String(i + 1).padStart(2, '0')}集`,
      ),
    });
    const giriGroupTitles = [
      ...Array.from({ length: 28 }, (_, i) => String(i + 1).padStart(2, '0')),
      ...Array.from(
        { length: 11 },
        (_, i) => `SP${String(i + 1).padStart(2, '0')}`,
      ),
    ];
    const giri = createSearchResult({
      source: 'giri',
      source_name: 'Giri资源',
      episodes: Array.from({ length: 78 }, (_, i) => `giri-${i}`),
      episodes_titles: [...giriGroupTitles, ...giriGroupTitles],
    });
    const xifan = createSearchResult({
      source: 'xifan',
      source_name: '稀饭动漫',
      episodes: Array.from({ length: 28 }, (_, i) => `xf-${i + 1}`),
      episodes_titles: Array.from({ length: 28 }, (_, i) => `第${i + 1}集`),
    });

    // ffzy 第01集、第02集 -> bdzy 缺集返回 null
    expect(
      resolveSourceProbeEpisodeIndex({
        activeDetail: ffzy,
        currentEpisodeIndex: 0,
        targetSource: bdzy,
      }),
    ).toBeNull();
    expect(
      resolveSourceProbeEpisodeIndex({
        activeDetail: ffzy,
        currentEpisodeIndex: 1,
        targetSource: bdzy,
      }),
    ).toBeNull();

    // ffzy / giri(繁中与简中) / xifan 第06集 -> bdzy 下标 0（第06集）
    expect(
      resolveSourceProbeEpisodeIndex({
        activeDetail: ffzy,
        currentEpisodeIndex: 5,
        targetSource: bdzy,
      }),
    ).toBe(0);
    expect(
      resolveSourceProbeEpisodeIndex({
        activeDetail: giri,
        currentEpisodeIndex: 5,
        targetSource: bdzy,
      }),
    ).toBe(0);
    expect(
      resolveSourceProbeEpisodeIndex({
        activeDetail: giri,
        currentEpisodeIndex: 39 + 5,
        targetSource: bdzy,
      }),
    ).toBe(0);
    expect(
      resolveSourceProbeEpisodeIndex({
        activeDetail: xifan,
        currentEpisodeIndex: 5,
        targetSource: bdzy,
      }),
    ).toBe(0);

    // 当前在 bdzy 第06集（下标 0）-> ffzy 映射到下标 5（第06集）
    expect(
      resolveSourceProbeEpisodeIndex({
        activeDetail: bdzy,
        currentEpisodeIndex: 0,
        targetSource: ffzy,
      }),
    ).toBe(5);
  });
});
