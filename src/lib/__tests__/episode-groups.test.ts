import {
  areEpisodeGroupLabelsEquivalent,
  getContentEpisodeIndex,
  getDisplayEpisodeCount,
  getEpisodeDisplayNumber,
  getEpisodeGroupKind,
  hasUsableEpisodeGroups,
  remapEpisodeIndexToDetail,
  resolveEpisodeGroupPosition,
  resolveEpisodeIdentityPosition,
  resolvePlayRecordEpisode,
} from '@/lib/episode-groups';
import type { EpisodeGroup } from '@/lib/types';

const GROUPS_11_11: EpisodeGroup[] = [
  { label: '繁中', count: 11 },
  { label: '简中', count: 11 },
];
const GROUPS_13_13: EpisodeGroup[] = [
  { label: '繁中', count: 13 },
  { label: '简中', count: 13 },
];

describe('getEpisodeGroupKind', () => {
  it('显式语义优先于旧地址识别', () => {
    expect(
      getEpisodeGroupKind({
        episodes: ['icetv-lazy://giri/playGV101-1-1/'],
        episode_group_kind: 'seasons',
      }),
    ).toBe('seasons');
    expect(
      getEpisodeGroupKind({
        episodes: ['https://cdn.example/a.mp4'],
        episode_group_kind: 'lines',
      }),
    ).toBe('lines');
  });

  it('旧快照仅凭西瓜卡通懒地址识别季，普通直链保留未知语义', () => {
    const direct = 'https://cdn.example/a.mp4';
    expect(getEpisodeGroupKind({ episodes: [direct] })).toBe('unknown');
    expect(
      getEpisodeGroupKind({
        episodes: [direct, 'icetv-lazy://xgcartoon/video/show/ep1.html'],
      }),
    ).toBe('seasons');
  });

  it.each([
    'icetv-lazy://ganfan/play/abc',
    'icetv-lazy://giri/playGV101-1-1/',
    'https://ana.girigirilove.com/01.mp4',
  ])('旧快照从混排地址识别线路：%s', (url) => {
    expect(
      getEpisodeGroupKind({ episodes: ['https://cdn.example/a.mp4', url] }),
    ).toBe('lines');
  });
});

describe('getDisplayEpisodeCount', () => {
  const mixed = {
    episodes: ['a', 'b', 'c', 'd', 'e', 'f'],
    episodes_titles: ['正片', '1', '2', '3', '1', '2'],
    episode_groups: [
      { label: '高清4k', count: 1 },
      { label: '繁中', count: 3 },
      { label: '简中', count: 2 },
    ],
  };

  it('混排线路取最大组集数，季和语义未知的分组保留总数', () => {
    expect(
      getDisplayEpisodeCount({ ...mixed, episode_group_kind: 'lines' }),
    ).toBe(3);
    expect(
      getDisplayEpisodeCount({ ...mixed, episode_group_kind: 'seasons' }),
    ).toBe(6);
    expect(getDisplayEpisodeCount(mixed)).toBe(6);
  });

  it('未分组时兼容仅返回标题的搜索结果', () => {
    expect(
      getDisplayEpisodeCount({ episodes: [], episodes_titles: ['1', '2'] }),
    ).toBe(2);
  });
});

describe('hasUsableEpisodeGroups', () => {
  it('组集数之和与实际集数不一致时不可用', () => {
    expect(hasUsableEpisodeGroups(GROUPS_11_11, 22)).toBe(true);
    expect(hasUsableEpisodeGroups(GROUPS_11_11, 24)).toBe(false);
    expect(hasUsableEpisodeGroups([{ label: '繁中', count: 11 }], 11)).toBe(
      false,
    );
    expect(hasUsableEpisodeGroups(undefined, 11)).toBe(false);
  });
});

describe('getEpisodeDisplayNumber', () => {
  it('可用分组按组内序号返回 1-based 集号，无效分组或无分组按全局索引返回', () => {
    const threeSingleLineGroups: EpisodeGroup[] = [
      { label: '线路1', count: 1 },
      { label: '线路2', count: 1 },
      { label: '线路3', count: 1 },
    ];
    expect(getEpisodeDisplayNumber(threeSingleLineGroups, 0, 3)).toBe(1);
    expect(getEpisodeDisplayNumber(threeSingleLineGroups, 1, 3)).toBe(1);
    expect(getEpisodeDisplayNumber(threeSingleLineGroups, 2, 3)).toBe(1);

    expect(getEpisodeDisplayNumber(GROUPS_11_11, 11, 22)).toBe(1);
    expect(getEpisodeDisplayNumber(GROUPS_11_11, 13, 22)).toBe(3);

    // 总数不符、单组、无分组均回退全局集号
    expect(getEpisodeDisplayNumber(GROUPS_11_11, 13, 24)).toBe(14);
    expect(getEpisodeDisplayNumber([{ label: '繁中', count: 11 }], 5, 11)).toBe(
      6,
    );
    expect(getEpisodeDisplayNumber(undefined, 5, 11)).toBe(6);
  });
});

describe('getContentEpisodeIndex', () => {
  it('仅 lines 可用分组返回组内偏移，seasons、unknown 与无可用分组保留原全局索引', () => {
    const episodes = Array.from({ length: 22 }, (_, i) => `u${i}`);
    expect(
      getContentEpisodeIndex(
        {
          episodes,
          episode_groups: GROUPS_11_11,
          episode_group_kind: 'lines',
        },
        13,
      ),
    ).toBe(2);
    expect(
      getContentEpisodeIndex(
        {
          episodes,
          episode_groups: GROUPS_11_11,
          episode_group_kind: 'seasons',
        },
        13,
      ),
    ).toBe(13);
    expect(
      getContentEpisodeIndex(
        {
          episodes,
          episode_groups: GROUPS_11_11,
        },
        13,
      ),
    ).toBe(13);
    // 总数不符或无详情时保留原索引
    expect(
      getContentEpisodeIndex(
        {
          episodes: episodes.slice(0, 20),
          episode_groups: GROUPS_11_11,
          episode_group_kind: 'lines',
        },
        13,
      ),
    ).toBe(13);
    expect(getContentEpisodeIndex(null, 5)).toBe(5);
  });
});

describe('resolvePlayRecordEpisode', () => {
  it('两组缩为一组后按标签恢复第 3 集，分组控件仍保持隐藏', () => {
    const groups = [{ label: '超级无敌4k', count: 12 }];
    expect(
      resolvePlayRecordEpisode(
        {
          index: 15,
          group_index: 3,
          group_total: 12,
          group_label: '超级无敌4k',
        },
        groups,
        12,
      ),
    ).toEqual({
      episodeIndex: 2,
      groupIndex: 3,
      groupTotal: 12,
      groupLabel: '超级无敌4k',
      trusted: true,
    });
    expect(resolveEpisodeGroupPosition(groups, 2, 12)).toBeNull();
    expect(resolveEpisodeIdentityPosition(groups, 2, 12)).toEqual({
      groupIndex: 0,
      episodeOffset: 2,
      groupCount: 12,
    });
  });

  it('已删除的标签不因绝对位置巧合而被视为可信身份', () => {
    expect(
      resolvePlayRecordEpisode(
        {
          index: 3,
          group_index: 3,
          group_total: 12,
          group_label: '已删除线路',
        },
        [{ label: '保留线路', count: 12 }],
        12,
      ).trusted,
    ).toBe(false);
  });

  it.each(['简中 8', '简中8'])(
    '按旧标签 %s 恢复分组重排后的组内第 8 集',
    (label) => {
      expect(
        resolvePlayRecordEpisode(
          { index: 16, group_index: 8, group_total: 8, group_label: label },
          [
            { label: '简中', count: 9 },
            { label: '繁中', count: 9 },
          ],
          18,
        ),
      ).toMatchObject({
        episodeIndex: 7,
        groupLabel: '简中',
        groupIndex: 8,
        trusted: true,
      });
    },
  );

  it('标签中的集数不匹配旧记录时不猜测身份', () => {
    expect(
      resolvePlayRecordEpisode(
        { index: 16, group_index: 8, group_total: 8, group_label: '简中 7' },
        [
          { label: '繁中', count: 9 },
          { label: '简中', count: 9 },
        ],
        18,
      ).trusted,
    ).toBe(false);
  });

  it('去角标后匹配多个分组时不猜测身份', () => {
    expect(
      resolvePlayRecordEpisode(
        { index: 16, group_index: 8, group_total: 8, group_label: '简中 8' },
        [
          { label: '简中', count: 9 },
          { label: '简中 9', count: 9 },
        ],
        18,
      ).trusted,
    ).toBe(false);
  });

  it('数字版本名优先精确匹配，不被集数兼容规则覆盖', () => {
    expect(
      resolvePlayRecordEpisode(
        { index: 1, group_index: 1, group_total: 2, group_label: '版本2' },
        [
          { label: '版本', count: 3 },
          { label: '版本2', count: 3 },
        ],
        6,
      ),
    ).toMatchObject({ episodeIndex: 3, groupLabel: '版本2', trusted: true });
    expect(
      areEpisodeGroupLabelsEquivalent(
        { label: '版本1', count: 1 },
        { label: '版本2', count: 2 },
      ),
    ).toBe(false);
  });

  it('靠前分组新增剧集后按标签重新对齐绝对索引', () => {
    // 记录：简中第 10 集，旧结构下绝对索引 21（0-based 20）
    const resolved = resolvePlayRecordEpisode(
      {
        index: 21,
        group_index: 10,
        group_total: 11,
        group_label: '简中',
      },
      GROUPS_13_13,
      26,
    );

    // 繁中扩到 13 集后，简中第 10 集的绝对索引应为 13 + 9 = 22
    expect(resolved.episodeIndex).toBe(22);
    expect(resolved.groupLabel).toBe('简中');
    expect(resolved.groupIndex).toBe(10);
    expect(resolved.groupTotal).toBe(13);
    expect(resolved.trusted).toBe(true);
  });

  it('分组结构未变时保持原索引', () => {
    const resolved = resolvePlayRecordEpisode(
      { index: 21, group_index: 10, group_total: 11, group_label: '简中' },
      GROUPS_11_11,
      22,
    );

    expect(resolved.episodeIndex).toBe(20);
    expect(resolved.groupIndex).toBe(10);
    expect(resolved.trusted).toBe(true);
  });

  it('旧记录缺少标签且结构未变时可安全推断分组', () => {
    const resolved = resolvePlayRecordEpisode(
      { index: 21, group_index: 10, group_total: 11 },
      GROUPS_11_11,
      22,
    );

    expect(resolved.episodeIndex).toBe(20);
    expect(resolved.groupLabel).toBe('简中');
    expect(resolved.trusted).toBe(true);
  });

  it('旧记录缺少标签且结构已变时不猜测分组', () => {
    const resolved = resolvePlayRecordEpisode(
      { index: 21, group_index: 10, group_total: 11 },
      GROUPS_13_13,
      26,
    );

    expect(resolved.episodeIndex).toBe(20);
    expect(resolved.trusted).toBe(false);
  });

  it('非分组源沿用绝对索引并做边界收敛', () => {
    expect(
      resolvePlayRecordEpisode({ index: 10 }, undefined, 12).episodeIndex,
    ).toBe(9);
    expect(
      resolvePlayRecordEpisode({ index: 30 }, undefined, 12).episodeIndex,
    ).toBe(11);
    expect(
      resolvePlayRecordEpisode({ index: 0 }, undefined, 12).episodeIndex,
    ).toBe(0);
  });

  it('分组缩减时把组内位置收敛到该组最后一集', () => {
    const resolved = resolvePlayRecordEpisode(
      { index: 21, group_index: 10, group_total: 11, group_label: '简中' },
      [
        { label: '繁中', count: 5 },
        { label: '简中', count: 5 },
      ],
      10,
    );

    expect(resolved.episodeIndex).toBe(9);
    expect(resolved.groupIndex).toBe(5);
  });

  it('标签重复且结构已变时不猜测分组', () => {
    const resolved = resolvePlayRecordEpisode(
      { index: 12, group_index: 1, group_total: 11, group_label: '简中' },
      [
        { label: '简中', count: 13 },
        { label: '简中', count: 13 },
      ],
      26,
    );

    expect(resolved.trusted).toBe(false);
  });
});

describe('remapEpisodeIndexToDetail', () => {
  const listOf = (groups?: EpisodeGroup[], count?: number) => ({
    episodes: Array.from(
      { length: count ?? groups?.reduce((sum, g) => sum + g.count, 0) ?? 0 },
      (_, index) => `${index}`,
    ),
    episode_groups: groups,
  });
  const GROUPS_10_10: EpisodeGroup[] = [
    { label: '繁中', count: 10 },
    { label: '简中', count: 10 },
  ];

  it('靠前分组新增剧集后按原分组与组内位置换算', () => {
    expect(
      remapEpisodeIndexToDetail(listOf(GROUPS_10_10), listOf(GROUPS_11_11), 19),
    ).toBe(20);
    expect(
      remapEpisodeIndexToDetail(listOf(GROUPS_10_10), listOf(GROUPS_11_11), 9),
    ).toBe(9);
  });

  it('总集数不变但分组集数变化时同样换算', () => {
    expect(
      remapEpisodeIndexToDetail(
        listOf([
          { label: '繁中', count: 11 },
          { label: '简中', count: 10 },
        ]),
        listOf([
          { label: '繁中', count: 10 },
          { label: '简中', count: 11 },
        ]),
        19,
      ),
    ).toBe(18);
  });

  it('单组加回其他线路后仍按原标签定位', () => {
    expect(
      remapEpisodeIndexToDetail(
        listOf([{ label: '简中', count: 12 }]),
        listOf([
          { label: '繁中', count: 12 },
          { label: '简中', count: 12 },
        ]),
        2,
      ),
    ).toBe(14);
  });

  it('不分组的源保持原索引', () => {
    expect(
      remapEpisodeIndexToDetail(
        listOf(undefined, 10),
        listOf(undefined, 11),
        9,
      ),
    ).toBe(9);
  });
});
