import {
  fetchDanmakuComments,
  rankCandidatesByEpisode,
  searchDanmakuCandidates,
} from '@/features/play/lib/danmaku/client';
import { buildDanmakuLoadContext } from '@/features/play/lib/danmaku/context';
import {
  clearPersistedEpisodeId,
  getPersistedEpisodeId,
} from '@/features/play/lib/danmaku/episode-storage';
import { loadDanmakuForEpisode } from '@/features/play/lib/danmaku/resolve';
import { DanmakuEpisodeNotFoundError } from '@/features/play/lib/danmaku/types';
import { fetchUserDanmaku } from '@/features/play/lib/danmaku/user-client';
import {
  readDanmakuEpisodeId,
  writeDanmakuEpisodeSearchTitle,
} from '@/lib/local-preferences';

jest.mock('@/features/play/lib/danmaku/client', () => ({
  fetchDanmakuComments: jest.fn(),
  rankCandidatesByEpisode: jest.fn(),
  searchDanmakuCandidates: jest.fn(),
}));

jest.mock('@/features/play/lib/danmaku/user-client', () => ({
  fetchUserDanmaku: jest.fn(),
}));

jest.mock('@/features/play/lib/danmaku/episode-storage', () => ({
  clearPersistedEpisodeId: jest.fn(),
  getPersistedEpisodeId: jest.fn(),
}));

const context = {
  source: 'source-a',
  videoId: 'video-a',
  episodeIndex: 0,
  matchEpisodeIndex: 0,
  searchTitle: '测试影片',
  searchYear: '2026',
};

describe('loadDanmakuForEpisode outcomes', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    window.localStorage.clear();
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(123);
    (searchDanmakuCandidates as jest.Mock).mockResolvedValue([]);
    (rankCandidatesByEpisode as jest.Mock).mockReturnValue([]);
    (fetchDanmakuComments as jest.Mock).mockResolvedValue([]);
  });

  it.each(['mapping', 'search', 'comments'] as const)(
    '%s 请求期间关闭后停止后续请求，重新开启可完整加载',
    async (stage) => {
      let enabled = true;
      let finish!: () => void;
      const candidate = {
        episodeId: 456,
        animeTitle: '测试影片',
        episodeTitle: '第1集',
      };
      (getPersistedEpisodeId as jest.Mock).mockResolvedValue(null);
      (searchDanmakuCandidates as jest.Mock).mockResolvedValue([candidate]);
      (rankCandidatesByEpisode as jest.Mock).mockReturnValue([
        candidate,
        { ...candidate, episodeId: 789 },
      ]);
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const started = new Promise<void>((resolve) => {
        if (stage === 'mapping') {
          (getPersistedEpisodeId as jest.Mock).mockImplementationOnce(
            async () => {
              resolve();
              await pending;
              return null;
            },
          );
        } else if (stage === 'search') {
          (searchDanmakuCandidates as jest.Mock).mockImplementationOnce(
            async () => {
              resolve();
              await pending;
              return [candidate];
            },
          );
        } else {
          (fetchDanmakuComments as jest.Mock).mockImplementationOnce(
            async () => {
              resolve();
              await pending;
              return [];
            },
          );
        }
      });
      const task = loadDanmakuForEpisode(context, () => enabled);
      await started;
      enabled = false;
      finish();
      expect(await task).toEqual([]);
      expect(fetchDanmakuComments).toHaveBeenCalledTimes(
        stage === 'comments' ? 1 : 0,
      );
      if (stage === 'mapping')
        expect(searchDanmakuCandidates).not.toHaveBeenCalled();
      enabled = true;
      const items = [{ text: '重新开启', time: 1, mode: 0, color: '#fff' }];
      (fetchDanmakuComments as jest.Mock).mockResolvedValue(items);
      expect(await loadDanmakuForEpisode(context, () => enabled)).toEqual(
        items,
      );
    },
  );

  it('reports a comment request failure without clearing its mapping or rejecting plugin startup', async () => {
    (fetchDanmakuComments as jest.Mock).mockRejectedValue(
      new Error('network failure'),
    );
    const onError = jest.fn();
    await expect(
      loadDanmakuForEpisode(context, () => true, { onError }),
    ).resolves.toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(clearPersistedEpisodeId).not.toHaveBeenCalled();
    expect(searchDanmakuCandidates).not.toHaveBeenCalled();
  });

  it('refreshes candidates as well when reloading an unbound episode', async () => {
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(null);
    await loadDanmakuForEpisode(context, () => true, { forceRefresh: true });
    expect(searchDanmakuCandidates).toHaveBeenCalledWith(
      '测试影片',
      undefined,
      { force: true },
    );
  });

  it('reports search failures as errors instead of empty success', async () => {
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(null);
    (searchDanmakuCandidates as jest.Mock).mockRejectedValue(
      new Error('search failed'),
    );
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const onError = jest.fn();
    await expect(
      loadDanmakuForEpisode(context, () => true, { onError }),
    ).resolves.toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
    warning.mockRestore();
  });

  it('keeps no matching episodes distinct from network failures', async () => {
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(null);
    const onError = jest.fn();
    await expect(
      loadDanmakuForEpisode(context, () => true, { onError }),
    ).resolves.toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });

  it('keeps genuinely empty comments distinct from failures', async () => {
    const onError = jest.fn();
    await expect(
      loadDanmakuForEpisode(context, () => true, { onError }),
    ).resolves.toEqual([]);
    expect(clearPersistedEpisodeId).not.toHaveBeenCalled();
    expect(searchDanmakuCandidates).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('keeps successful comments and force-refresh behavior', async () => {
    const items = [{ text: 'test', time: 1, mode: 0, color: '#ffffff' }];
    (fetchDanmakuComments as jest.Mock).mockResolvedValue(items);
    const onError = jest.fn();
    await expect(
      loadDanmakuForEpisode(context, () => true, {
        onError,
        forceRefresh: true,
      }),
    ).resolves.toEqual(items);
    expect(fetchDanmakuComments).toHaveBeenCalledWith(123, undefined, {
      force: true,
      keyword: context.searchTitle,
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it('stops before requesting comments once a newer episode load replaces it', async () => {
    const onError = jest.fn();
    await expect(
      loadDanmakuForEpisode(context, () => true, {
        onError,
        isCurrent: () => false,
      }),
    ).resolves.toEqual([]);
    expect(getPersistedEpisodeId).toHaveBeenCalled();
    expect(fetchDanmakuComments).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('does not load or report failure while disabled', async () => {
    const onError = jest.fn();
    await expect(
      loadDanmakuForEpisode(context, () => false, { onError }),
    ).resolves.toEqual([]);
    expect(getPersistedEpisodeId).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('repairs an expired persisted episode with a fresh search and new comments', async () => {
    const candidate = {
      episodeId: 456,
      animeTitle: '测试影片',
      episodeTitle: '第1集',
    };
    const items = [{ text: 'test', time: 1, mode: 0, color: '#ffffff' }];
    (fetchDanmakuComments as jest.Mock)
      .mockRejectedValueOnce(new DanmakuEpisodeNotFoundError())
      .mockResolvedValueOnce(items);
    (searchDanmakuCandidates as jest.Mock).mockResolvedValue([candidate]);
    (rankCandidatesByEpisode as jest.Mock).mockReturnValue([candidate]);
    const onError = jest.fn();
    await expect(
      loadDanmakuForEpisode(context, () => true, { onError }),
    ).resolves.toEqual(items);
    expect(clearPersistedEpisodeId).toHaveBeenCalledWith(
      'source-a',
      'video-a',
      0,
    );
    expect(searchDanmakuCandidates).toHaveBeenCalledWith(
      '测试影片',
      undefined,
      { force: true },
    );
    expect(fetchDanmakuComments).toHaveBeenLastCalledWith(456, undefined, {
      force: undefined,
      keyword: context.searchTitle,
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it('repairs an expired search candidate even without a persisted mapping', async () => {
    const stale = {
      episodeId: 123,
      animeTitle: '测试影片',
      episodeTitle: '第1集',
    };
    const fresh = { ...stale, episodeId: 456 };
    const items = [{ text: 'test', time: 1, mode: 0, color: '#ffffff' }];
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(null);
    (searchDanmakuCandidates as jest.Mock)
      .mockResolvedValueOnce([stale])
      .mockResolvedValueOnce([fresh]);
    (rankCandidatesByEpisode as jest.Mock).mockImplementation((items) => items);
    (fetchDanmakuComments as jest.Mock)
      .mockRejectedValueOnce(new DanmakuEpisodeNotFoundError())
      .mockResolvedValueOnce(items);

    await expect(loadDanmakuForEpisode(context, () => true)).resolves.toEqual(
      items,
    );

    expect(searchDanmakuCandidates).toHaveBeenCalledTimes(2);
    expect(searchDanmakuCandidates).toHaveBeenLastCalledWith(
      context.searchTitle,
      undefined,
      { force: true },
    );
    expect(fetchDanmakuComments).toHaveBeenCalledTimes(2);
    expect(clearPersistedEpisodeId).not.toHaveBeenCalled();
    expect(readDanmakuEpisodeId('source-a:video-a:0')).toBe(456);
  });

  it('refreshes only once and skips the failed ID returned by the refresh', async () => {
    const stale = {
      episodeId: 123,
      animeTitle: '测试影片',
      episodeTitle: '第1集',
    };
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(null);
    (searchDanmakuCandidates as jest.Mock)
      .mockResolvedValueOnce([stale])
      .mockResolvedValueOnce([stale, { ...stale, episodeId: 456 }]);
    (rankCandidatesByEpisode as jest.Mock).mockImplementation((items) => items);
    (fetchDanmakuComments as jest.Mock).mockRejectedValue(
      new DanmakuEpisodeNotFoundError(),
    );

    await expect(loadDanmakuForEpisode(context, () => true)).resolves.toEqual(
      [],
    );

    expect(searchDanmakuCandidates).toHaveBeenCalledTimes(2);
    expect(fetchDanmakuComments).toHaveBeenCalledTimes(2);
    expect(fetchDanmakuComments).toHaveBeenLastCalledWith(456, undefined, {
      force: undefined,
      keyword: context.searchTitle,
    });
  });

  it('shares the comment attempt budget across the initial and refreshed candidates', async () => {
    const candidates = Array.from({ length: 6 }, (_, index) => ({
      episodeId: index + 1,
      animeTitle: '测试影片',
      episodeTitle: '第1集',
    }));
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(null);
    (searchDanmakuCandidates as jest.Mock)
      .mockResolvedValueOnce(candidates)
      .mockResolvedValueOnce(
        candidates.map((item) => ({ ...item, episodeId: item.episodeId + 10 })),
      );
    (rankCandidatesByEpisode as jest.Mock).mockImplementation((items) => items);
    (fetchDanmakuComments as jest.Mock)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new DanmakuEpisodeNotFoundError())
      .mockResolvedValue([]);

    await loadDanmakuForEpisode(context, () => true);

    expect(searchDanmakuCandidates).toHaveBeenCalledTimes(2);
    expect(fetchDanmakuComments).toHaveBeenCalledTimes(7);
  });

  it('does not restart the search after an invalid candidate if the episode changed', async () => {
    let current = true;
    (fetchDanmakuComments as jest.Mock).mockImplementation(async () => {
      current = false;
      throw new DanmakuEpisodeNotFoundError();
    });

    await loadDanmakuForEpisode(context, () => true, {
      isCurrent: () => current,
    });

    expect(searchDanmakuCandidates).not.toHaveBeenCalled();
    expect(clearPersistedEpisodeId).not.toHaveBeenCalled();
  });

  it('validates manually bound titles using the saved search keyword', async () => {
    writeDanmakuEpisodeSearchTitle('source-a:video-a:0', '手动搜索标题');
    await loadDanmakuForEpisode(context, () => true);
    expect(fetchDanmakuComments).toHaveBeenCalledWith(123, undefined, {
      force: undefined,
      keyword: '手动搜索标题',
    });
  });

  it('线路 2 自动匹配与失效重搜按 matchEpisodeIndex 排名，映射存储与作用域仍用全局 episodeIndex', async () => {
    const stale = {
      episodeId: 301,
      animeTitle: '测试影片',
      episodeTitle: '第3集',
    };
    const fresh = { ...stale, episodeId: 302 };
    const items = [{ text: 'ok', time: 1, mode: 0, color: '#ffffff' }];
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(null);
    (searchDanmakuCandidates as jest.Mock)
      .mockResolvedValueOnce([stale])
      .mockResolvedValueOnce([fresh]);
    (rankCandidatesByEpisode as jest.Mock).mockImplementation((list) => list);
    (fetchDanmakuComments as jest.Mock)
      .mockRejectedValueOnce(new DanmakuEpisodeNotFoundError())
      .mockResolvedValueOnce(items);

    const line2Ep3Context = {
      ...context,
      episodeIndex: 14,
      matchEpisodeIndex: 2,
    };

    await expect(
      loadDanmakuForEpisode(line2Ep3Context, () => true),
    ).resolves.toEqual(items);

    expect(getPersistedEpisodeId).toHaveBeenCalledWith(
      'source-a',
      'video-a',
      14,
    );
    expect(rankCandidatesByEpisode).toHaveBeenNthCalledWith(
      1,
      [stale],
      2,
      '测试影片',
      '2026',
    );
    expect(rankCandidatesByEpisode).toHaveBeenNthCalledWith(
      2,
      [fresh],
      2,
      '测试影片',
      '2026',
    );
    // 持久化与作用域键使用全局索引 14，避免跨线串绑
    expect(readDanmakuEpisodeId('source-a:video-a:14')).toBe(302);
    expect(readDanmakuEpisodeId('source-a:video-a:2')).toBeNull();
  });

  it('季分组与无分组按全局索引匹配（matchEpisodeIndex 与 episodeIndex 一致）', async () => {
    const candidate = {
      episodeId: 401,
      animeTitle: '测试影片',
      episodeTitle: '第5集',
    };
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(null);
    (searchDanmakuCandidates as jest.Mock).mockResolvedValue([candidate]);
    (rankCandidatesByEpisode as jest.Mock).mockReturnValue([candidate]);
    (fetchDanmakuComments as jest.Mock).mockResolvedValue([
      { text: 's2', time: 1, mode: 0, color: '#ffffff' },
    ]);

    await loadDanmakuForEpisode(
      { ...context, episodeIndex: 4, matchEpisodeIndex: 4 },
      () => true,
    );

    expect(rankCandidatesByEpisode).toHaveBeenCalledWith(
      [candidate],
      4,
      '测试影片',
      '2026',
    );
  });
});

describe('buildDanmakuLoadContext', () => {
  it('显式 source、videoId 与 year 优先于 detail，避免 detail.year=unknown 覆盖已知年份', () => {
    const contextFromDetail = buildDanmakuLoadContext({
      detail: {
        id: 'detail-id',
        source: 'detail-src',
        source_name: '详情源',
        title: '详情标题',
        year: 'unknown',
        poster: '',
        episodes: ['u1', 'u2', 'u3', 'u4'],
        episodes_titles: [],
        episode_group_kind: 'lines',
        episode_groups: [
          { label: '线路1', count: 2 },
          { label: '线路2', count: 2 },
        ],
      },
      source: 'explicit-src',
      videoId: 'explicit-id',
      episodeIndex: 2,
      fallbackTitle: '页面标题',
      year: '2024',
    });

    expect(contextFromDetail).toEqual({
      source: 'explicit-src',
      videoId: 'explicit-id',
      episodeIndex: 2,
      matchEpisodeIndex: 0,
      searchTitle: '详情标题',
      searchYear: '2024',
      externalDanmakuEnabled: true,
    });
  });
});

describe('loadDanmakuForEpisode with user danmaku', () => {
  const thirdParty = Array.from({ length: 10 }, (_, index) => ({
    text: `third-${index}`,
    time: index + 1,
    mode: 0 as const,
    color: '#FFFFFF',
  }));

  beforeEach(() => {
    jest.resetAllMocks();
    window.localStorage.clear();
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(123);
    (fetchDanmakuComments as jest.Mock).mockResolvedValue(thirdParty);
    (window as { RUNTIME_CONFIG?: unknown }).RUNTIME_CONFIG = {
      ENABLE_USER_DANMAKU: true,
    };
  });

  afterEach(() => {
    delete (window as { RUNTIME_CONFIG?: unknown }).RUNTIME_CONFIG;
  });

  it.each([false, true])(
    '短剧仅加载站内弹幕并回填发送目标（强制刷新=%s）',
    async (forceRefresh) => {
      const onUserTarget = jest.fn();
      const onError = jest.fn();
      (fetchUserDanmaku as jest.Mock).mockResolvedValue({
        items: [
          {
            id: 'short',
            text: '站内弹幕',
            time: 3,
            mode: 0,
            color: '#ffffff',
            mine: true,
          },
        ],
        limit: 100,
      });
      const items = await loadDanmakuForEpisode(
        { ...context, externalDanmakuEnabled: false },
        () => true,
        { forceRefresh, onUserTarget, onError },
      );
      expect(items).toEqual([
        { text: '站内弹幕', time: 3, mode: 0, color: '#ffffff', border: true },
      ]);
      expect(fetchUserDanmaku).toHaveBeenCalledWith('src:source-a:video-a:0');
      expect(onUserTarget).toHaveBeenCalledWith({
        key: 'src:source-a:video-a:0',
        offset: 0,
        title: context.searchTitle,
        year: context.searchYear,
      });
      expect(getPersistedEpisodeId).not.toHaveBeenCalled();
      expect(clearPersistedEpisodeId).not.toHaveBeenCalled();
      expect(searchDanmakuCandidates).not.toHaveBeenCalled();
      expect(fetchDanmakuComments).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    },
  );

  it.each([
    { external: 'failed', site: 'data', count: 1, failures: 1 },
    { external: 'disabled', site: 'failed', count: 0, failures: 1 },
    { external: 'empty', site: 'empty', count: 0, failures: 0 },
    { external: 'failed', site: 'failed', count: 0, failures: 2 },
    { external: 'data', site: 'failed', count: 10, failures: 1 },
  ])(
    '外部=$external、站内=$site 时保留可用数据并回报失败环节',
    async ({ external, site, count, failures }) => {
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const onError = jest.fn();
      if (external === 'failed') {
        (fetchDanmakuComments as jest.Mock).mockRejectedValue(
          new Error('external'),
        );
      } else if (external === 'empty') {
        (fetchDanmakuComments as jest.Mock).mockResolvedValue([]);
      }
      if (site === 'failed') {
        (fetchUserDanmaku as jest.Mock).mockRejectedValue(new Error('site'));
      } else {
        (fetchUserDanmaku as jest.Mock).mockResolvedValue({
          items:
            site === 'data'
              ? [{ ...thirdParty[0], id: 'user', mine: true }]
              : [],
          limit: 100,
        });
      }
      const items = await loadDanmakuForEpisode(
        { ...context, externalDanmakuEnabled: external !== 'disabled' },
        () => true,
        { onError },
      );
      expect(items).toHaveLength(count);
      expect(onError).toHaveBeenCalledTimes(failures);
      if (external === 'disabled')
        expect(fetchDanmakuComments).not.toHaveBeenCalled();
      warning.mockRestore();
    },
  );

  it('短剧关闭弹幕时跳过站内加载与发送目标回填', async () => {
    const onUserTarget = jest.fn();
    await loadDanmakuForEpisode(
      { ...context, externalDanmakuEnabled: false },
      () => false,
      { onUserTarget },
    );
    expect(fetchUserDanmaku).not.toHaveBeenCalled();
    expect(onUserTarget).not.toHaveBeenCalled();
    expect(getPersistedEpisodeId).not.toHaveBeenCalled();
  });

  it('第三方评论返回前关闭时跳过用户弹幕读取与发送目标回填', async () => {
    let enabled = true;
    (fetchDanmakuComments as jest.Mock).mockImplementationOnce(async () => {
      enabled = false;
      return thirdParty;
    });
    const onUserTarget = jest.fn();
    expect(
      await loadDanmakuForEpisode(context, () => enabled, { onUserTarget }),
    ).toEqual([]);
    expect(fetchUserDanmaku).not.toHaveBeenCalled();
    expect(onUserTarget).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    '用户弹幕在关闭后返回（失败=%s）时丢弃旧结果',
    async (failed) => {
      let enabled = true;
      (fetchUserDanmaku as jest.Mock).mockImplementationOnce(async () => {
        enabled = false;
        if (failed) throw new Error('late response');
        return { items: [], limit: 3000 };
      });
      expect(await loadDanmakuForEpisode(context, () => enabled)).toEqual([]);
    },
  );

  it('targets the matched third-party episode and keeps the total within the episode limit', async () => {
    (fetchUserDanmaku as jest.Mock).mockResolvedValue({
      items: [
        {
          id: 'a',
          time: 2.5,
          text: 'mine',
          mode: 0,
          color: '#ff0000',
          mine: true,
        },
        {
          id: 'b',
          time: 7.5,
          text: 'other',
          mode: 1,
          color: '#ffffff',
          mine: false,
        },
      ],
      limit: 6,
    });
    const onUserTarget = jest.fn();

    const items = await loadDanmakuForEpisode(context, () => true, {
      onUserTarget,
    });

    expect(fetchUserDanmaku).toHaveBeenCalledWith('dandan:123');
    expect(onUserTarget).toHaveBeenCalledWith({
      key: 'dandan:123',
      offset: 0,
      title: context.searchTitle,
      year: context.searchYear,
    });
    expect(items).toHaveLength(6);
    expect(items.map((item) => item.time)).toEqual(
      [...items.map((item) => item.time)].sort((a, b) => a - b),
    );
    expect(items).toContainEqual(
      expect.objectContaining({ text: 'mine', border: true }),
    );
    expect(items).toContainEqual(
      expect.objectContaining({ text: 'other', border: false }),
    );
  });

  it('falls back to the source scope and still shows user danmaku without a third-party match', async () => {
    (getPersistedEpisodeId as jest.Mock).mockResolvedValue(null);
    (searchDanmakuCandidates as jest.Mock).mockResolvedValue([]);
    (rankCandidatesByEpisode as jest.Mock).mockReturnValue([]);
    (fetchUserDanmaku as jest.Mock).mockResolvedValue({
      items: [
        {
          id: 'a',
          time: 3,
          text: 'hello',
          mode: 0,
          color: '#ffffff',
          mine: false,
        },
      ],
      limit: 3000,
    });

    const items = await loadDanmakuForEpisode(context, () => true);

    expect(fetchUserDanmaku).toHaveBeenCalledWith('src:source-a:video-a:0');
    expect(items).toEqual([
      expect.objectContaining({ text: 'hello', time: 3 }),
    ]);
  });

  it('keeps the persisted episode as the target when third-party comments fail', async () => {
    (fetchDanmakuComments as jest.Mock).mockRejectedValue(new Error('down'));
    (fetchUserDanmaku as jest.Mock).mockResolvedValue({
      items: [],
      limit: 3000,
    });
    const onUserTarget = jest.fn();

    await loadDanmakuForEpisode(context, () => true, { onUserTarget });

    expect(onUserTarget).toHaveBeenCalledWith({
      key: 'dandan:123',
      offset: 0,
      title: context.searchTitle,
      year: context.searchYear,
    });
  });

  it('returns third-party danmaku when user danmaku fails to load', async () => {
    (fetchUserDanmaku as jest.Mock).mockRejectedValue(new Error('500'));
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(
      loadDanmakuForEpisode(context, () => true),
    ).resolves.toHaveLength(thirdParty.length);
    warning.mockRestore();
  });

  it('skips user danmaku when the site switch is off', async () => {
    (window as { RUNTIME_CONFIG?: unknown }).RUNTIME_CONFIG = {
      ENABLE_USER_DANMAKU: false,
    };
    const onUserTarget = jest.fn();

    await loadDanmakuForEpisode(context, () => true, { onUserTarget });

    expect(fetchUserDanmaku).not.toHaveBeenCalled();
    expect(onUserTarget).not.toHaveBeenCalled();
  });
});
