import {
  resolveEpisodeGroupPosition,
  shouldInheritCrossGroupProgress,
} from '@/features/play/lib/episodeGroups';
import type { SearchResult } from '@/lib/types';

function createGiriDetail(overrides?: Partial<SearchResult>): SearchResult {
  return {
    id: '101',
    title: 'Multi Version Anime',
    poster: '',
    episodes: [
      'icetv-lazy://giri/playGV101-1-1/',
      'icetv-lazy://giri/playGV101-1-2/',
      'icetv-lazy://giri/playGV101-2-1/',
      'icetv-lazy://giri/playGV101-2-2/',
    ],
    episodes_titles: ['繁中01', '繁中02', '简中01', '简中02'],
    source: 'giri',
    source_name: 'Giri',
    year: '2024',
    episode_groups: [
      { label: '繁中', count: 2 },
      { label: '简中', count: 2 },
    ],
    ...overrides,
  };
}

describe('resolveEpisodeGroupPosition', () => {
  const groups = [
    { label: '繁中', count: 12 },
    { label: '简中', count: 12 },
  ];

  it('把全局索引换算成组内位置', () => {
    expect(resolveEpisodeGroupPosition(groups, 0, 24)).toEqual({
      groupIndex: 0,
      episodeOffset: 0,
      groupCount: 12,
    });
    expect(resolveEpisodeGroupPosition(groups, 12, 24)).toEqual({
      groupIndex: 1,
      episodeOffset: 0,
      groupCount: 12,
    });
    expect(resolveEpisodeGroupPosition(groups, 23, 24)).toEqual({
      groupIndex: 1,
      episodeOffset: 11,
      groupCount: 12,
    });
  });

  it('分组信息无效时返回 null', () => {
    expect(resolveEpisodeGroupPosition(undefined, 0, 24)).toBeNull();
    expect(
      resolveEpisodeGroupPosition([{ label: '全集', count: 24 }], 0, 24),
    ).toBeNull();
    // 组总数与集数对不上
    expect(resolveEpisodeGroupPosition(groups, 0, 25)).toBeNull();
    // 索引越界
    expect(resolveEpisodeGroupPosition(groups, 24, 24)).toBeNull();
    expect(resolveEpisodeGroupPosition(groups, -1, 24)).toBeNull();
  });
});

describe('shouldInheritCrossGroupProgress', () => {
  it('七条单集线路之间切换继承进度，旧干饭快照也能识别', () => {
    const detail = createGiriDetail({
      source: 'movie',
      episodes: Array.from(
        { length: 7 },
        (_, i) => `https://cdn.example/${i}.mp4`,
      ),
      episodes_titles: Array(7).fill('正片'),
      episode_groups: Array.from({ length: 7 }, (_, i) => ({
        label: `线路${i}`,
        count: 1,
      })),
      episode_group_kind: 'lines',
    });
    expect(shouldInheritCrossGroupProgress(detail, 0, 6)).toBe(true);
    delete detail.episode_group_kind;
    expect(shouldInheritCrossGroupProgress(detail, 0, 6)).toBe(false);
    detail.episodes[3] = 'icetv-lazy://ganfan/play/abc';
    expect(shouldInheritCrossGroupProgress(detail, 0, 6)).toBe(true);
  });

  it.each([
    ['第1集', '第2集', false],
    ['第1集', 'EP01', true],
    ['第1集', '正片', true],
  ] as const)('单集线路 %s / %s 继承进度：%s', (from, to, expected) => {
    const detail = createGiriDetail({
      episode_group_kind: 'lines',
      episodes: ['a', 'b'],
      episodes_titles: [from, to],
      episode_groups: [
        { label: '甲', count: 1 },
        { label: '乙', count: 1 },
      ],
    });
    expect(shouldInheritCrossGroupProgress(detail, 0, 1)).toBe(expected);
  });

  it('等长线路中正片和特别篇同偏移也各用自己的进度', () => {
    const detail = createGiriDetail({
      episodes_titles: ['01', '02', 'SP', '01'],
    });
    expect(shouldInheritCrossGroupProgress(detail, 0, 2)).toBe(false);
    expect(shouldInheritCrossGroupProgress(detail, 2, 0)).toBe(false);
    expect(shouldInheritCrossGroupProgress(detail, 0, 3)).toBe(true);
  });

  it('线路缺集或倒序时按唯一集号继承，偏移相同但集号冲突时拒绝', () => {
    const detail = createGiriDetail({
      episode_group_kind: 'lines',
      episode_groups: [
        { label: 'A', count: 3 },
        { label: 'B', count: 1 },
      ],
      episodes_titles: ['01', '第2集', '03', 'EP02'],
    });
    expect(shouldInheritCrossGroupProgress(detail, 1, 3)).toBe(true);
    expect(shouldInheritCrossGroupProgress(detail, 0, 3)).toBe(false);
  });

  it.each([
    ['01', '02', '02', '01'],
    ['01', '02', '01', 'EP1'],
    ['01', '第1集', '01', '02'],
  ])('等长同偏移仍拒绝集号冲突或组内重号：%s %s / %s %s', (...titles) => {
    const detail = createGiriDetail({ episodes_titles: titles });
    expect(shouldInheritCrossGroupProgress(detail, 0, 2)).toBe(false);
  });

  it('集号不明且组长不同时，同偏移也不继承', () => {
    const detail = createGiriDetail({
      episode_groups: [
        { label: 'A', count: 3 },
        { label: 'B', count: 1 },
      ],
    });
    expect(shouldInheritCrossGroupProgress(detail, 0, 3)).toBe(false);
  });

  it('跨季同号不继承', () => {
    const detail = createGiriDetail({
      episode_group_kind: 'seasons',
      episodes_titles: ['01', '02', '01', '02'],
    });
    expect(shouldInheritCrossGroupProgress(detail, 0, 2)).toBe(false);
  });

  it('giri 不同分组同一集时继承', () => {
    const detail = createGiriDetail();
    expect(shouldInheritCrossGroupProgress(detail, 0, 2)).toBe(true);
    expect(shouldInheritCrossGroupProgress(detail, 3, 1)).toBe(true);
  });

  it.each(['ana', 'akua'])(
    '新版 %s 直出地址仍继承跨组进度，源 key 可自定义',
    (host) => {
      const detail = createGiriDetail({
        source: 'custom-anime',
        episodes: Array.from(
          { length: 4 },
          (_, index) => `https://${host}.girigirilove.com/${index}.mp4`,
        ),
      });
      expect(shouldInheritCrossGroupProgress(detail, 0, 2)).toBe(true);
      expect(shouldInheritCrossGroupProgress(detail, 3, 1)).toBe(true);
      expect(shouldInheritCrossGroupProgress(detail, 0, 3)).toBe(false);
    },
  );

  it('同组内切集不继承', () => {
    const detail = createGiriDetail();
    expect(shouldInheritCrossGroupProgress(detail, 0, 1)).toBe(false);
  });

  it('跨组但集数不同不继承', () => {
    const detail = createGiriDetail();
    expect(shouldInheritCrossGroupProgress(detail, 0, 3)).toBe(false);
  });

  it('未识别的分组不继承', () => {
    const detail = createGiriDetail({
      episodes: [
        'https://cdn.example/1.m3u8',
        'https://cdn.example/2.m3u8',
        'https://cdn.example/3.m3u8',
        'https://cdn.example/4.m3u8',
      ],
    });
    expect(shouldInheritCrossGroupProgress(detail, 0, 2)).toBe(false);
  });

  it('无分组信息不继承', () => {
    const detail = createGiriDetail({ episode_groups: undefined });
    expect(shouldInheritCrossGroupProgress(detail, 0, 2)).toBe(false);
    expect(shouldInheritCrossGroupProgress(null, 0, 2)).toBe(false);
  });
});
