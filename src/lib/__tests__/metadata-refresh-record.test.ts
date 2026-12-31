import { buildFavoriteUpdateMessage } from '@/features/favorites/lib/favorite-tracking';
import type { MetadataCandidate } from '@/lib/cron/metadata-candidates';
import {
  type MetadataRefreshBudget,
  type MetadataTarget,
  buildRefreshedFavorite,
  buildRefreshedPlayRecord,
  refreshMetadataCandidates,
} from '@/lib/cron/metadata-refresh';
import {
  hasPlayRecordUpdate,
  hasUnreadPlayRecordMessage,
  isTrackingEnabled,
  markPlayRecordMessageRead,
  markPlayRecordUpdateRead,
  mergePlayRecordUpdateBaseline,
} from '@/lib/play-records';
import type { PlayRecord, SearchResult } from '@/lib/types';

import { giriTrackingRecord } from './__fixtures__/giri-tracking';

function createRecord(overrides: Partial<PlayRecord> = {}): PlayRecord {
  return {
    title: '测试番剧',
    source_name: '测试源',
    cover: 'cover.jpg',
    year: '2026',
    index: 21,
    total_episodes: 22,
    group_index: 10,
    group_total: 11,
    group_label: '简中',
    play_time: 600,
    total_time: 1440,
    save_time: 1000,
    ...overrides,
  };
}

function createDetail(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    id: '1',
    title: '测试番剧',
    poster: 'cover.jpg',
    episodes: Array.from({ length: 26 }, (_, index) => `ep-${index}`),
    episodes_titles: [],
    source: 'source',
    source_name: '测试源',
    class: '',
    year: '2026',
    desc: '',
    type_name: '动漫',
    douban_id: 0,
    episode_groups: [
      { label: '繁中', count: 13 },
      { label: '简中', count: 13 },
    ],
    ...overrides,
  };
}

describe('buildRefreshedFavorite', () => {
  it('旧刷新已写入缩减总数但留下过高水位时，本轮新增仍通知', () => {
    const next = buildRefreshedFavorite(
      {
        title: '测试番剧',
        source_name: '源',
        year: '2026',
        cover: '',
        save_time: 1,
        total_episodes: 12,
        update_baseline_episodes: 24,
        update_message_read_episodes: 24,
      },
      createDetail({
        episodes: Array.from({ length: 13 }, (_, i) => `ep-${i}`),
      }),
      200,
    );
    expect(buildFavoriteUpdateMessage('source+1', next)).toMatchObject({
      fromEpisodes: 12,
      toEpisodes: 13,
    });
  });

  it.each([undefined, 24])(
    '删除线路后迁移旧收藏基线与已读水位（%s），新增集恢复通知',
    (read) => {
      const favorite = {
        title: '测试番剧',
        source_name: '源',
        year: '2026',
        cover: '',
        save_time: 1,
        total_episodes: 24,
        update_baseline_episodes: 24,
        update_message_read_episodes: read,
      };
      const detail = createDetail({
        episodes: Array.from({ length: 12 }, (_, i) => `ep-${i}`),
        episode_groups: [{ label: '简中', count: 12 }],
      });
      const shrunk = buildRefreshedFavorite(favorite, detail, 100);
      expect(shrunk.update_baseline_episodes).toBe(12);
      expect(shrunk.update_message_read_episodes).toBe(
        read === undefined ? undefined : 12,
      );
      expect(buildFavoriteUpdateMessage('source+1', shrunk)).toBeNull();
      const grown = buildRefreshedFavorite(
        shrunk,
        {
          ...detail,
          episodes: [...detail.episodes, 'ep-13'],
          episode_groups: [{ label: '简中', count: 13 }],
        },
        200,
      );
      expect(buildFavoriteUpdateMessage('source+1', grown)).toMatchObject({
        fromEpisodes: 12,
        toEpisodes: 13,
        createdAt: 200,
      });
    },
  );

  it('目录绑定后沿用绑定基线并保留目录评价身份', () => {
    const bound = {
      title: '目录标题',
      year: '2026',
      source_name: '源',
      cover: '',
      save_time: 1,
      total_episodes: 22,
      update_baseline_episodes: 22,
      catalog_origin: { key: 'douban+1', title: '目录标题', year: '2026' },
      tracking_enabled: false,
    };
    expect(
      buildRefreshedFavorite(
        bound,
        createDetail({ title: '源站新标题', year: 'unknown' }),
        100,
      ),
    ).toMatchObject({
      title: '目录标题',
      year: '2026',
      update_baseline_episodes: 22,
      total_episodes: 26,
      update_detected_at: 100,
      tracking_enabled: false,
    });
  });
  it('缺基线旧收藏从刷新前集数起算，刷新失败或不变不制造事件', () => {
    const old = {
      title: '旧收藏',
      source_name: '源',
      year: '2026',
      cover: '',
      total_episodes: 22,
      save_time: 1,
    };
    expect(buildRefreshedFavorite(old, null, 100)).toMatchObject({
      update_baseline_episodes: 22,
      total_episodes: 22,
    });
    expect(
      buildRefreshedFavorite(old, null, 100).update_detected_at,
    ).toBeUndefined();
    const fresh = buildRefreshedFavorite(old, createDetail(), 200);
    expect(fresh).toMatchObject({
      update_baseline_episodes: 22,
      total_episodes: 26,
      update_detected_at: 200,
    });
    expect(buildRefreshedFavorite(fresh, createDetail(), 300)).toMatchObject({
      update_baseline_episodes: 22,
      update_detected_at: 200,
    });
    expect(
      buildRefreshedFavorite(fresh, createDetail({ episodes: ['one'] }), 400),
    ).toMatchObject({
      update_baseline_episodes: 1,
      total_episodes: 1,
      update_detected_at: 200,
    });
  });
});

describe('buildRefreshedPlayRecord', () => {
  it('普通记录遗留的超界基线与消息水位在新增前迁回旧总数', () => {
    const record = createRecord({
      index: 3,
      total_episodes: 12,
      group_index: undefined,
      group_total: undefined,
      group_label: undefined,
      update_baseline_episodes: 24,
      update_message_read_episodes: 24,
    });
    const next = buildRefreshedPlayRecord(
      record,
      createDetail({
        episodes: Array.from({ length: 13 }, (_, i) => `ep-${i}`),
        episode_groups: undefined,
      }),
      200,
    );
    expect(next).toMatchObject({
      update_baseline_episodes: 12,
      update_message_read_episodes: 12,
    });
    expect(hasUnreadPlayRecordMessage(next)).toBe(true);
  });

  it('多组变单组保留观看位置、组基线与消息水位，刷新和保存后新增仍提醒', () => {
    const record = createRecord({
      index: 15,
      total_episodes: 24,
      group_index: 3,
      group_total: 12,
      update_baseline_episodes: 24,
      update_baseline_group_total: 10,
      update_message_read_group_total: 12,
    });
    const detail = createDetail({
      episodes: Array.from({ length: 12 }, (_, i) => `ep-${i}`),
      episode_groups: [{ label: '简中', count: 12 }],
    });
    const shrunk = buildRefreshedPlayRecord(record, detail, 100);
    expect(shrunk).toMatchObject({
      index: 3,
      group_index: 3,
      group_label: '简中',
      group_total: 12,
      update_baseline_group_total: 10,
      update_message_read_group_total: 12,
      play_time: 600,
      save_time: 1000,
    });
    expect(hasPlayRecordUpdate(shrunk)).toBe(true);
    expect(hasUnreadPlayRecordMessage(shrunk)).toBe(false);
    const saved = mergePlayRecordUpdateBaseline(shrunk, shrunk, 150);
    const grown = buildRefreshedPlayRecord(
      saved,
      {
        ...detail,
        episodes: [...detail.episodes, 'ep-13'],
        episode_groups: [{ label: '简中', count: 13 }],
      },
      200,
    );
    expect(grown).toMatchObject({
      index: 3,
      update_baseline_group_total: 10,
      update_message_read_group_total: 12,
      update_detected_at: 200,
    });
    expect(hasUnreadPlayRecordMessage(grown)).toBe(true);
  });

  it('删线路同时新增一集也按保留组的旧总数发现更新', () => {
    const next = buildRefreshedPlayRecord(
      createRecord({
        index: 15,
        total_episodes: 24,
        group_index: 3,
        group_total: 12,
        update_baseline_group_total: 12,
        update_message_read_group_total: 12,
      }),
      createDetail({
        episodes: Array.from({ length: 13 }, (_, i) => `ep-${i}`),
        episode_groups: [{ label: '简中', count: 13 }],
      }),
      200,
    );
    expect(next).toMatchObject({ index: 3, update_detected_at: 200 });
    expect(hasUnreadPlayRecordMessage(next)).toBe(true);
  });

  it('分组重排只改绝对位置，保留消息已读语义', () => {
    const next = buildRefreshedPlayRecord(
      createRecord({
        update_baseline_group_total: 9,
        update_message_read_group_total: 11,
      }),
      createDetail({
        episodes: Array.from({ length: 22 }, (_, i) => `ep-${i}`),
        episode_groups: [
          { label: '简中', count: 11 },
          { label: '繁中', count: 11 },
        ],
      }),
      200,
    );
    expect(next).toMatchObject({
      index: 10,
      group_index: 10,
      update_baseline_group_total: 9,
      update_message_read_group_total: 11,
    });
    expect(hasPlayRecordUpdate(next)).toBe(true);
    expect(hasUnreadPlayRecordMessage(next)).toBe(false);
  });

  it('普通记录补入单组身份时把整部基线和消息水位迁到组刻度', () => {
    const next = buildRefreshedPlayRecord(
      createRecord({
        index: 3,
        total_episodes: 12,
        group_index: undefined,
        group_total: undefined,
        group_label: undefined,
        update_baseline_episodes: 10,
        update_message_read_episodes: 12,
      }),
      createDetail({
        episodes: Array.from({ length: 13 }, (_, i) => `ep-${i}`),
        episode_groups: [{ label: '简中', count: 13 }],
      }),
      200,
    );
    expect(next).toMatchObject({
      index: 3,
      group_index: 3,
      group_total: 13,
      update_baseline_group_total: 10,
      update_message_read_group_total: 12,
    });
    expect(hasUnreadPlayRecordMessage(next)).toBe(true);
  });

  describe('最后一集与完结同时到来', () => {
    const episodes = (count: number) =>
      Array.from({ length: count }, (_, index) => `ep-${index}`);
    const plain = (overrides: Partial<PlayRecord> = {}) =>
      createRecord({
        index: 12,
        total_episodes: 12,
        group_index: undefined,
        group_total: undefined,
        group_label: undefined,
        update_baseline_episodes: 12,
        series_status: 'ongoing',
        ...overrides,
      });
    const finale = createDetail({
      episodes: episodes(13),
      episode_groups: undefined,
      series_status: 'ended',
    });

    it.each(['ongoing', undefined] as const)(
      '原状态 %s 时立即完结并提醒第 13 集，看到最新集清标记',
      (series_status) => {
        const updated = buildRefreshedPlayRecord(
          plain({ series_status }),
          finale,
          5000,
        );
        expect(updated).toMatchObject({
          total_episodes: 13,
          update_detected_at: 5000,
        });
        expect(updated.series_status).toBe('ended');
        expect(updated.ended_update_pending).toBe(true);
        expect(isTrackingEnabled(updated)).toBe(false);
        expect(hasUnreadPlayRecordMessage(updated)).toBe(true);

        // 再次刷新、看前面的集都不清掉提醒
        const again = buildRefreshedPlayRecord(updated, finale, 6000);
        const rewatched = mergePlayRecordUpdateBaseline(again, {
          ...again,
          index: 5,
          series_status: 'ended',
        });
        expect(hasUnreadPlayRecordMessage(rewatched)).toBe(true);

        const watched = mergePlayRecordUpdateBaseline(rewatched, {
          ...rewatched,
          index: 13,
          series_status: undefined,
        });
        expect(watched.series_status).toBe('ended');
        expect(watched.ended_update_pending).toBeUndefined();
        expect(hasPlayRecordUpdate(watched)).toBe(false);
      },
    );

    it('先提醒、后完结时保留更新，消息已读和更新已读独立', () => {
      const updated = buildRefreshedPlayRecord(
        plain(),
        { ...finale, series_status: 'ongoing' },
        5000,
      );
      const ended = buildRefreshedPlayRecord(updated, finale, 6000);
      expect(hasUnreadPlayRecordMessage(ended)).toBe(true);
      const messageRead = markPlayRecordMessageRead(ended);
      expect(hasUnreadPlayRecordMessage(messageRead)).toBe(false);
      expect(hasPlayRecordUpdate(messageRead)).toBe(true);
      const read = markPlayRecordUpdateRead(messageRead);
      expect(read.series_status).toBe('ended');
      expect(read.ended_update_pending).toBeUndefined();
      const extra = buildRefreshedPlayRecord(
        read,
        { ...finale, episodes: episodes(14) },
        7000,
      );
      expect(hasPlayRecordUpdate(extra)).toBe(false);
    });

    it('弃看后缺详情、空剧集或缺状态仍保留提醒，增集后部分已读保留，缩至基线清除', () => {
      const ended = buildRefreshedPlayRecord(plain({ index: 2 }), finale, 5000);
      for (const detail of [
        null,
        { ...finale, episodes: [] },
        { ...finale, series_status: undefined },
      ]) {
        const refreshed = buildRefreshedPlayRecord(ended, detail, 6000);
        expect(refreshed.series_status).toBe('ended');
        expect(hasUnreadPlayRecordMessage(refreshed)).toBe(true);
      }
      const more = buildRefreshedPlayRecord(
        ended,
        { ...finale, episodes: episodes(14) },
        7000,
      );
      const partial = markPlayRecordUpdateRead(more, 13);
      expect(hasUnreadPlayRecordMessage(partial)).toBe(true);
      const shrunk = buildRefreshedPlayRecord(partial, finale, 8000);
      expect(shrunk.ended_update_pending).toBeUndefined();
      expect(hasPlayRecordUpdate(shrunk)).toBe(false);
    });

    it('组内刻度同样提醒', () => {
      const updated = buildRefreshedPlayRecord(
        createRecord({ series_status: 'ongoing' }),
        createDetail({ series_status: 'ended' }),
        5000,
      );
      expect(updated).toMatchObject({
        group_total: 13,
        series_status: 'ended',
        ended_update_pending: true,
      });
      expect(hasUnreadPlayRecordMessage(updated)).toBe(true);
    });

    it.each([
      ['手动关闭追更', plain({ tracking_enabled: false })],
      ['早已完结', plain({ series_status: 'ended' })],
    ])('%s的记录不提醒', (_, record) => {
      const updated = buildRefreshedPlayRecord(record, finale, 5000);
      expect(updated.series_status).toBe('ended');
      expect(hasPlayRecordUpdate(updated)).toBe(false);
    });
  });

  it('状态刷新独立于集数变化且保留手动追更', () => {
    const record = createRecord({
      series_status: 'ongoing',
      tracking_enabled: true,
    });
    const next = buildRefreshedPlayRecord(
      record,
      createDetail({ series_status: 'ended', episodes: [] }),
      5000,
    );
    expect(next).toMatchObject({
      series_status: 'ended',
      tracking_enabled: true,
    });
    expect(
      buildRefreshedPlayRecord(
        next,
        createDetail({ series_status: 'ongoing' }),
        6000,
      ).series_status,
    ).toBe('ongoing');
    expect(
      buildRefreshedPlayRecord(next, createDetail(), 6000).series_status,
    ).toBe('ended');
    expect(buildRefreshedPlayRecord(next, null, 6000).series_status).toBe(
      'ended',
    );
  });

  it.each([
    ['简中 8', '简中'],
    ['简中8', '简中'],
    ['简中 8', '简中 9'],
    ['简中8', '简中 9'],
  ])(
    '旧标签 %s 刷新为 %s 时保留 8/9 的更新提醒',
    (previousLabel, nextLabel) => {
      const next = buildRefreshedPlayRecord(
        { ...giriTrackingRecord, group_label: previousLabel },
        createDetail({
          episodes: Array.from({ length: 18 }, (_, index) => `ep-${index}`),
          episode_groups: [
            { label: '繁中', count: 9 },
            { label: nextLabel, count: 9 },
          ],
        }),
        5000,
      );

      expect(next).toMatchObject({
        index: 17,
        group_index: 8,
        group_total: 9,
        update_baseline_group_total: 8,
        update_detected_at: 5000,
      });
      expect(hasPlayRecordUpdate(next)).toBe(true);
    },
  );

  it('只有其他分组更新时不提醒，也不改变简中组内播放进度', () => {
    const next = buildRefreshedPlayRecord(
      giriTrackingRecord,
      createDetail({
        episodes: Array.from({ length: 17 }, (_, index) => `ep-${index}`),
        episode_groups: [
          { label: '繁中', count: 9 },
          { label: '简中', count: 8 },
        ],
      }),
      5000,
    );

    expect(next).toMatchObject({ index: 17, group_index: 8, group_total: 8 });
    expect(next.update_detected_at).toBeUndefined();
    expect(hasPlayRecordUpdate(next)).toBe(false);
  });

  it('靠前分组新增剧集后修正绝对索引并标记更新', () => {
    const next = buildRefreshedPlayRecord(createRecord(), createDetail(), 5000);

    // 简中第 10 集：繁中扩到 13 集后绝对索引应为 13 + 9 = 22 → index 23
    expect(next.index).toBe(23);
    expect(next.group_index).toBe(10);
    expect(next.group_total).toBe(13);
    expect(next.group_label).toBe('简中');
    expect(next.total_episodes).toBe(26);
    expect(next.update_detected_at).toBe(5000);
    expect(next.update_baseline_group_total).toBe(11);
  });

  it('无更新时不写入 update_detected_at', () => {
    const next = buildRefreshedPlayRecord(
      createRecord(),
      createDetail({
        episodes: Array.from({ length: 22 }, (_, index) => `ep-${index}`),
        episode_groups: [
          { label: '繁中', count: 11 },
          { label: '简中', count: 11 },
        ],
      }),
      5000,
    );

    expect(next.index).toBe(21);
    expect(next.group_total).toBe(11);
    expect(next.update_detected_at).toBeUndefined();
  });

  it.each([0, 22])('详情集数为 %s 时独立更新封面且保留播放进度', (count) => {
    const next = buildRefreshedPlayRecord(
      createRecord(),
      createDetail({
        poster: 'new-cover.jpg',
        episodes: Array.from({ length: count }, (_, index) => `ep-${index}`),
        episode_groups: [
          { label: '繁中', count: 11 },
          { label: '简中', count: 11 },
        ],
      }),
      5000,
    );
    expect(next).toMatchObject({
      cover: 'new-cover.jpg',
      index: 21,
      play_time: 600,
      save_time: 1000,
      total_episodes: 22,
    });
    expect(next.update_detected_at).toBeUndefined();
  });

  it('详情封面为空时保留原封面', () => {
    const next = buildRefreshedPlayRecord(
      createRecord(),
      createDetail({ poster: '', episodes: [] }),
      5000,
    );
    expect(next.cover).toBe('cover.jpg');
  });

  it('详情缺失时只更新检查时间并补齐基线', () => {
    const next = buildRefreshedPlayRecord(createRecord(), null, 5000);

    expect(next.metadata_checked_at).toBe(5000);
    expect(next.index).toBe(21);
    expect(next.total_episodes).toBe(22);
    expect(next.update_baseline_group_total).toBe(11);
    expect(next.update_baseline_episodes).toBe(22);
  });

  it('非分组源按总集数判断更新', () => {
    const next = buildRefreshedPlayRecord(
      createRecord({
        index: 10,
        total_episodes: 11,
        group_index: undefined,
        group_total: undefined,
        group_label: undefined,
      }),
      createDetail({
        episodes: Array.from({ length: 12 }, (_, index) => `ep-${index}`),
        episode_groups: undefined,
      }),
      5000,
    );

    expect(next.index).toBe(10);
    expect(next.total_episodes).toBe(12);
    expect(next.update_detected_at).toBe(5000);
    expect(next.update_baseline_episodes).toBe(11);
  });

  it('上游撤掉分组后清空残留组字段并按集数刻度报更新', () => {
    const next = buildRefreshedPlayRecord(
      createRecord({
        index: 5,
        total_episodes: 10,
        group_index: 5,
        group_total: 10,
        group_label: '简中',
        update_baseline_group_total: 10,
        update_baseline_episodes: 10,
      }),
      createDetail({
        episodes: Array.from({ length: 20 }, (_, index) => `ep-${index}`),
        episode_groups: undefined,
      }),
      5000,
    );

    expect(next.group_index).toBeUndefined();
    expect(next.group_total).toBeUndefined();
    expect(next.group_label).toBeUndefined();
    expect(next.update_baseline_group_total).toBeUndefined();
    expect(next.total_episodes).toBe(20);
    expect(next.update_baseline_episodes).toBe(10);
    expect(next.update_detected_at).toBe(5000);
    expect(hasPlayRecordUpdate(next)).toBe(true);
  });

  it('重新对齐到另一个分组时重建基线而非误报更新', () => {
    const next = buildRefreshedPlayRecord(
      createRecord({
        index: 3,
        total_episodes: 22,
        group_index: 3,
        group_total: 11,
        group_label: '繁中',
        update_baseline_group_total: 11,
      }),
      createDetail({
        episodes: Array.from({ length: 26 }, (_, index) => `ep-${index}`),
        episode_groups: [
          { label: '国语', count: 13 },
          { label: '简中', count: 13 },
        ],
      }),
      5000,
    );

    expect(next.group_label).toBe('国语');
    expect(next.group_total).toBe(13);
    expect(next.update_baseline_group_total).toBe(13);
    expect(next.update_detected_at).toBeUndefined();
    expect(hasPlayRecordUpdate(next)).toBe(false);
  });
});

describe('refreshMetadataCandidates', () => {
  function createCandidate(key: string): MetadataCandidate<PlayRecord> {
    const item = createRecord({
      group_index: undefined,
      group_total: undefined,
      group_label: undefined,
      index: 6,
      total_episodes: 6,
    });
    return {
      user: 'user',
      key,
      item,
      snapshot: JSON.stringify(item),
      priority: 0,
      checkedAt: 0,
    };
  }

  function createBudget(
    overrides: Partial<MetadataRefreshBudget> = {},
  ): MetadataRefreshBudget {
    return {
      startedAt: Date.now(),
      maxItems: 10,
      timeBudgetMs: 60_000,
      processed: 0,
      ...overrides,
    };
  }

  function createTarget() {
    const saved: Array<{ id: string; next: PlayRecord }> = [];
    const target: MetadataTarget<PlayRecord> = {
      label: '播放记录',
      getTitle: (record) => record.title,
      build: buildRefreshedPlayRecord,
      saveIfUnchanged: async (_user, _source, id, next) => {
        saved.push({ id, next });
        return true;
      },
    };
    return { saved, target };
  }

  const sevenEpisodes = createDetail({
    episodes: Array.from({ length: 7 }, (_, index) => `ep-${index}`),
    episode_groups: undefined,
  });

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([true, false])(
    '关联写回按原始作品键隔离（详情成功=%s）',
    async (success) => {
      const selected = createCandidate('site+Ab1');
      const other = { ...createCandidate('site+ab1'), user: 'other' };
      const { saved, target } = createTarget();
      const save = jest.spyOn(target, 'saveIfUnchanged');
      target.loadRelated = async () => [selected, other];
      const budget = createBudget({ maxItems: 1 });
      await refreshMetadataCandidates(
        [selected, selected],
        budget,
        jest.fn().mockResolvedValue(success ? sevenEpisodes : null),
        target,
      );
      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0].slice(0, 3)).toEqual(['user', 'site', 'Ab1']);
      expect(saved).toHaveLength(1);
      expect(budget.processed).toBe(1);
    },
  );

  it('获取失败的条目在本轮末尾重试一次，成功后记录新集数', async () => {
    const getDetail = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(sevenEpisodes);
    const { saved, target } = createTarget();

    await refreshMetadataCandidates(
      [createCandidate('source+1')],
      createBudget(),
      getDetail,
      target,
    );

    expect(getDetail).toHaveBeenNthCalledWith(
      2,
      'source',
      '1',
      '测试番剧',
      true,
    );
    expect(saved).toHaveLength(1);
    expect(saved[0].next).toMatchObject({
      total_episodes: 7,
      update_baseline_episodes: 6,
    });
    expect(hasPlayRecordUpdate(saved[0].next)).toBe(true);
    expect(saved[0].next.update_detected_at).toEqual(expect.any(Number));
  });

  it('时间预算用尽时不重试，只写入检查时间', async () => {
    const getDetail = jest.fn().mockResolvedValue(null);
    const { saved, target } = createTarget();
    const budget = createBudget();
    getDetail.mockImplementationOnce(async () => {
      budget.startedAt = Date.now() - budget.timeBudgetMs;
      return null;
    });

    await refreshMetadataCandidates(
      [createCandidate('source+1')],
      budget,
      getDetail,
      target,
    );

    expect(getDetail).toHaveBeenCalledTimes(1);
    expect(saved).toHaveLength(1);
    expect(saved[0].next).toMatchObject({ total_episodes: 6 });
    expect(saved[0].next.metadata_checked_at).toEqual(expect.any(Number));
  });
});

it('定时刷新在换组或撤销分组时清除两个消息水位', () => {
  const record = createRecord({
    group_label: '旧组',
    update_message_read_episodes: 22,
    update_message_read_group_total: 11,
  });
  for (const detail of [
    createDetail(),
    createDetail({ episode_groups: undefined }),
  ]) {
    const refreshed = buildRefreshedPlayRecord(record, detail, 2000);
    expect(refreshed.update_message_read_episodes).toBeUndefined();
    expect(refreshed.update_message_read_group_total).toBeUndefined();
  }
});
