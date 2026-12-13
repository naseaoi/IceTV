import {
  classifySourceProbeFailure,
  getSourceProbeFailureLabel,
  SOURCE_PROBE_STARTUP_HOLD_MS,
  SourceProbeDeferredError,
  SourceProbeNetworkError,
} from '@/features/play/lib/sourceProbeRequestPolicy';
import {
  clearMissingEpisodeEntry,
  getFreshProbeInfo,
  getOrProbe,
  getSnapshot,
  holdBackgroundSourceProbes,
  MAX_PROBE_ENTRIES,
  releaseBackgroundSourceProbes,
  resetProbes,
  resolveRequestedProbeEpisodeUrl,
  seedProbeResults,
  writePlayerInfo,
} from '@/features/play/lib/sourceProbeStore';
import { probeVodEpisodeUrl } from '@/features/play/lib/vodProbe';
import { getSourcePlaybackRoute } from '@/lib/proxy-modes';
import { reportSourcePlayOutcome } from '@/lib/source-route-stats.client';
import type { SearchResult } from '@/lib/types';

jest.mock('@/features/play/lib/vodProbe', () => ({
  isEpisodeResolveFailure: jest.fn(() => false),
  probeVodEpisodeUrl: jest.fn(),
}));

jest.mock('@/lib/proxy-modes', () => ({
  getProxyModes: jest.fn(() => Promise.resolve({})),
  getSourcePlaybackRoute: jest.fn(() => ({
    useServerProxy: false,
    directManifest: false,
    allowAutoFallback: true,
  })),
}));

jest.mock('@/lib/source-route-stats.client', () => ({
  reportSourcePlayOutcome: jest.fn(),
  reportSourceRouteStat: jest.fn(),
}));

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

describe('sourceProbeStore helpers', () => {
  beforeEach(() => {
    releaseBackgroundSourceProbes();
    resetProbes();
    jest.clearAllMocks();
    (
      getSourcePlaybackRoute as jest.MockedFunction<
        typeof getSourcePlaybackRoute
      >
    ).mockReturnValue({
      useServerProxy: false,
      directManifest: false,
      allowAutoFallback: true,
    });
  });

  it.each([false, true])(
    'skips xigua probes even when forced=%s without recording failure',
    async (force) => {
      const source = createSearchResult({ source: 'xigua', episodes: ['ep1'] });
      const probe = jest.fn();
      await getOrProbe(source, { force, probe });
      expect(probe).not.toHaveBeenCalled();
      expect(probeVodEpisodeUrl).not.toHaveBeenCalled();
      expect(getSnapshot().has('xigua-1')).toBe(false);
      const info = writePlayerInfo('xigua-1', {
        quality: '720p',
        loadSpeed: '2 MB/s',
        pingTime: 10,
      });
      await getOrProbe(source, { force, probe });
      expect(getSnapshot().get('xigua-1')?.info).toBe(info);
      expect(probe).not.toHaveBeenCalled();
    },
  );

  it('仅回写画质或显式 undefined 时保留测速速度和延迟', () => {
    const key = 'source-a-1';
    seedProbeResults([
      [key, { quality: '720p', loadSpeed: '2 MB/s', pingTime: 70 }],
    ]);
    expect(writePlayerInfo(key, { quality: '1080p' })).toEqual({
      quality: '1080p',
      loadSpeed: '2 MB/s',
      pingTime: 70,
    });
    const merged = writePlayerInfo(key, {
      quality: '4K',
      loadSpeed: undefined,
      pingTime: undefined,
    });
    expect(merged).toEqual({
      quality: '4K',
      loadSpeed: '2 MB/s',
      pingTime: 70,
    });
    expect(getSnapshot().get(key)?.info).toBe(merged);
  });

  it.each([false, true])(
    '在途测速有历史=%s 时画质回写只继承真实指标，迟到测速保持播放器优先',
    async (hasHistory) => {
      const key = 'source-a-1';
      const previous = { quality: '720p', loadSpeed: '1 MB/s', pingTime: 70 };
      const measured = { quality: '4K', loadSpeed: '3 MB/s', pingTime: 120 };
      if (hasHistory) seedProbeResults([[key, previous]]);
      let finish!: (value: typeof measured) => void;
      const task = getOrProbe(createSearchResult({ episodes: ['ep1'] }), {
        force: hasHistory,
        probe: () =>
          new Promise<typeof measured>((resolve) => {
            finish = resolve;
          }),
      });
      await Promise.resolve();
      expect(getSnapshot().get(key)?.source).toBe('pending');
      expect(getSnapshot().get(key)?.previousInfo).toEqual(
        hasHistory ? previous : undefined,
      );
      const player = writePlayerInfo(key, { quality: '1080p' });
      expect(player.loadSpeed).toBe(hasHistory ? previous.loadSpeed : '未知');
      expect(player.pingTime).toBe(hasHistory ? previous.pingTime : Number.NaN);
      finish(measured);
      await task;
      expect(getSnapshot().get(key)?.source).toBe('player');
      expect(getSnapshot().get(key)?.info).toBe(player);
      expect(player.quality).toBe('1080p');
      expect(player.loadSpeed).not.toBe('测量中...');
      expect(player.pingTime).not.toBe(0);
    },
  );

  it.each(['queued', 'deferred'] as const)(
    '无历史的 %s 条目不把占位指标带入画质回写',
    async (status) => {
      const key = 'source-a-1';
      const task = getOrProbe(createSearchResult({ episodes: ['ep1'] }), {
        probe: async () => {
          throw new SourceProbeDeferredError(2);
        },
      });
      if (status === 'deferred') await task;
      expect(getSnapshot().get(key)?.source).toBe(status);
      expect(getSnapshot().get(key)?.previousInfo).toBeUndefined();
      writePlayerInfo(key, { quality: '1080p' });
      await task;
      const entry = getSnapshot().get(key)!;
      expect(entry.source).toBe('player');
      expect(entry.info.quality).toBe('1080p');
      expect(entry.info.loadSpeed).toBe('未知');
      expect(Number.isFinite(entry.info.pingTime)).toBe(false);
    },
  );

  it('无历史指标时速度为未知、延迟非有限，播放成功不继承旧失败状态', () => {
    const fresh = writePlayerInfo('fresh', { quality: '1080p' });
    expect(fresh.loadSpeed).toBe('未知');
    expect(Number.isFinite(fresh.pingTime)).toBe(false);
    writePlayerInfo('failed', {
      quality: '错误',
      loadSpeed: '未知',
      pingTime: 0,
      hasError: true,
      failureKind: 'timeout',
    });
    const recovered = writePlayerInfo('failed', { quality: '720p' });
    expect(recovered.quality).toBe('720p');
    expect(recovered.hasError).toBeUndefined();
    expect(recovered.failureKind).toBeUndefined();
    expect(Number.isFinite(recovered.pingTime)).toBe(false);
  });

  describe('测速失败冷却', () => {
    const failure = {
      quality: '错误',
      loadSpeed: '未知',
      pingTime: 0,
      hasError: true,
      failureKind: 'unknown' as const,
    };
    const success = { quality: '1080p', loadSpeed: '1 MB/s', pingTime: 20 };
    const source = createSearchResult({ episodes: ['ep1'] });

    let originalFetch: typeof fetch;
    beforeEach(() => {
      jest.useFakeTimers();
      originalFetch = global.fetch;
      global.fetch = jest.fn();
    });
    afterEach(() => {
      jest.useRealTimers();
      global.fetch = originalFetch;
    });

    it('最终失败在三分钟内复用且不续期，到期后重新测速', async () => {
      const probe = jest.mocked(probeVodEpisodeUrl);
      probe.mockRejectedValue(new Error('probe failed'));
      await expect(getOrProbe(source)).resolves.toEqual(failure);
      const timestamp = getSnapshot().get('source-a-1')!.ts;

      jest.advanceTimersByTime(3 * 60_000 - 1);
      await expect(getOrProbe(source)).resolves.toEqual(failure);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(getSnapshot().get('source-a-1')!.ts).toBe(timestamp);
      expect(getFreshProbeInfo('source-a-1')).toEqual(failure);

      jest.advanceTimersByTime(1);
      expect(getFreshProbeInfo('source-a-1')).toBeUndefined();
      probe.mockResolvedValue(success);
      await expect(getOrProbe(source)).resolves.toEqual(success);
      expect(probe).toHaveBeenCalledTimes(2);
    });

    it('force 在失败冷却期内立即重新测速', async () => {
      const probe = jest.mocked(probeVodEpisodeUrl);
      probe.mockRejectedValueOnce(new Error('probe failed'));
      await getOrProbe(source);
      probe.mockResolvedValue(success);
      await expect(getOrProbe(source, { force: true })).resolves.toEqual(
        success,
      );
      expect(probe).toHaveBeenCalledTimes(2);
    });

    it.each(['reject', 'result'])(
      '自定义测速的 %s 失败遵循 identity 匹配',
      async (mode) => {
        const probe = jest.fn();
        if (mode === 'reject')
          probe.mockRejectedValue(new Error('parse failed'));
        else probe.mockResolvedValue(failure);
        const options = { probe, probeIdentity: 'ep1-browser' };
        await getOrProbe(source, options);
        await expect(getOrProbe(source, options)).resolves.toEqual(failure);
        await expect(getOrProbe(source)).resolves.toEqual(failure);
        expect(probe).toHaveBeenCalledTimes(1);

        await getOrProbe(source, { ...options, probeIdentity: 'ep1-server' });
        expect(probe).toHaveBeenCalledTimes(2);
      },
    );

    it('详情无剧集的最终失败保留 identity 并复用', async () => {
      const fetchMock = jest
        .mocked(global.fetch)
        .mockResolvedValue({ ok: false } as Response);
      const emptySource = createSearchResult({});
      const options = { probeIdentity: 'missing-episode' };
      const info = await getOrProbe(emptySource, options);
      expect(info?.hasError).toBe(true);
      await expect(getOrProbe(emptySource, options)).resolves.toEqual(info);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(getSnapshot().get('source-a-1')?.probeIdentity).toBe(
        'missing-episode',
      );
    });

    it.each(['detail', 'vod', 'custom'])(
      '%s 的 AbortError 不缓存，下一次调用重新测速',
      async (stage) => {
        const aborted = new DOMException('播放任务已取消', 'AbortError');
        const probe = jest.fn().mockRejectedValue(aborted);
        const fetchMock = jest.mocked(global.fetch).mockRejectedValue(aborted);
        jest.mocked(probeVodEpisodeUrl).mockRejectedValue(aborted);
        await expect(
          getOrProbe(
            stage === 'detail' ? createSearchResult({}) : source,
            stage === 'custom' ? { probe } : {},
          ),
        ).resolves.toBeUndefined();
        expect(getSnapshot().has('source-a-1')).toBe(false);
        expect(reportSourcePlayOutcome).not.toHaveBeenCalled();

        jest.mocked(probeVodEpisodeUrl).mockResolvedValue(success);
        await expect(getOrProbe(source)).resolves.toEqual(success);
        expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(
          stage === 'vod' ? 2 : 1,
        );
        expect(fetchMock).toHaveBeenCalledTimes(stage === 'detail' ? 1 : 0);
      },
    );

    it('暂缓只遵守 retryAt，结束后立即重测而非进入失败冷却', async () => {
      const probe = jest.mocked(probeVodEpisodeUrl);
      probe.mockRejectedValueOnce(new SourceProbeDeferredError(2));
      await getOrProbe(source);
      expect(getSnapshot().get('source-a-1')?.source).toBe('deferred');
      expect(getFreshProbeInfo('source-a-1')).toBeUndefined();
      await expect(getOrProbe(source)).resolves.toBeUndefined();
      expect(probe).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(2_000);
      probe.mockResolvedValue(success);
      await expect(getOrProbe(source)).resolves.toEqual(success);
      expect(probe).toHaveBeenCalledTimes(2);
    });

    it('播放器结果保留原有优先级和有效期，force 仍可重测', async () => {
      writePlayerInfo('source-a-1', failure);
      const probe = jest.fn().mockResolvedValue(success);
      jest.advanceTimersByTime(3 * 60_000);
      expect(getFreshProbeInfo('source-a-1')).toEqual(failure);
      await expect(getOrProbe(source, { probe })).resolves.toBeUndefined();
      expect(probe).not.toHaveBeenCalled();
      await getOrProbe(source, { probe, force: true });
      expect(probe).toHaveBeenCalledTimes(1);
    });
  });

  it('暂缓期间后台与面板排队，放行后共享两个执行槽', async () => {
    const info = { quality: '1080p', loadSpeed: '1 MB/s', pingTime: 20 };
    const backgroundProbe = jest.fn().mockResolvedValue(info);
    jest.mocked(probeVodEpisodeUrl).mockResolvedValue(info);
    holdBackgroundSourceProbes();
    const background = getOrProbe(createSearchResult({ id: 'background' }), {
      probe: backgroundProbe,
      probeIdentity: 'ep2',
    });
    const panel = getOrProbe(createSearchResult({ episodes: ['ep1'] }));
    await Promise.resolve();
    expect(backgroundProbe).not.toHaveBeenCalled();
    expect(probeVodEpisodeUrl).not.toHaveBeenCalled();
    expect([...getSnapshot().values()].map((entry) => entry.source)).toEqual([
      'queued',
      'queued',
    ]);
    releaseBackgroundSourceProbes();
    await Promise.all([background, panel]);
    expect(backgroundProbe).toHaveBeenCalledTimes(1);
    expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(1);
  });

  it('失败放行后同步开始下一源，已获槽位的后台任务重新排队', async () => {
    const probe = jest.fn().mockResolvedValue({
      quality: '1080p',
      loadSpeed: '1 MB/s',
      pingTime: 20,
    });
    holdBackgroundSourceProbes();
    const task = getOrProbe(createSearchResult({}), { probe });
    releaseBackgroundSourceProbes();
    holdBackgroundSourceProbes();
    await Promise.resolve();
    expect(probe).not.toHaveBeenCalled();
    expect(getSnapshot().get('source-a-1')?.source).toBe('queued');
    releaseBackgroundSourceProbes();
    await task;
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('暂缓上限到达自动放行', async () => {
    jest.useFakeTimers();
    try {
      const probe = jest.fn().mockResolvedValue({
        quality: '1080p',
        loadSpeed: '1 MB/s',
        pingTime: 20,
      });
      holdBackgroundSourceProbes();
      const task = getOrProbe(createSearchResult({}), { probe });
      jest.advanceTimersByTime(SOURCE_PROBE_STARTUP_HOLD_MS - 1);
      await Promise.resolve();
      expect(probe).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      await task;
      expect(probe).toHaveBeenCalledTimes(1);
    } finally {
      releaseBackgroundSourceProbes();
      jest.useRealTimers();
    }
  });

  it('force 提升已排队任务且前台与面板合并时不重复取样', async () => {
    const info = { quality: '1080p', loadSpeed: '1 MB/s', pingTime: 20 };
    let finish!: (value: typeof info) => void;
    const probe = jest.fn(
      () =>
        new Promise<typeof info>((resolve) => {
          finish = resolve;
        }),
    );
    const source = createSearchResult({ episodes: ['ep1', 'ep2'] });
    holdBackgroundSourceProbes();
    const background = getOrProbe(source, { probe, probeIdentity: 'ep2' });
    const forcedPanel = getOrProbe(source, { force: true });
    await Promise.resolve();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(getSnapshot().get('source-a-1')?.source).toBe('pending');
    finish(info);
    await Promise.all([background, forcedPanel]);
    expect(probeVodEpisodeUrl).not.toHaveBeenCalled();
    releaseBackgroundSourceProbes();
  });

  it('异集初始化等待旧任务结束后独立探测，不把面板结果当作目标集证明', async () => {
    const info = { quality: '1080p', loadSpeed: '1 MB/s', pingTime: 20 };
    let finish!: (value: typeof info) => void;
    jest.mocked(probeVodEpisodeUrl).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const source = createSearchResult({ episodes: ['ep1', 'ep2'] });
    const panel = getOrProbe(source);
    const targetProbe = jest.fn().mockResolvedValue(info);
    const foreground = getOrProbe(source, {
      foreground: true,
      probeIdentity: 'ep2',
      probe: targetProbe,
    });
    for (let i = 0; i < 10 && !finish; i++) await Promise.resolve();
    expect(targetProbe).not.toHaveBeenCalled();
    finish(info);
    await Promise.all([panel, foreground]);
    expect(targetProbe).toHaveBeenCalledTimes(1);
  });

  it('预计算结果只补空位并保留最新测量与原始有效期', () => {
    const now = Date.now();
    const info = { quality: '1080p', loadSpeed: '1 MB/s', pingTime: 20 };
    seedProbeResults([['probe', info]], now);
    const snapshot = getSnapshot();
    seedProbeResults([['probe', { ...info, hasError: true }]], now + 1);
    expect(getSnapshot()).toBe(snapshot);
    expect(getFreshProbeInfo('probe', now + 10 * 60_000 - 1)).toEqual(info);
    seedProbeResults([['probe', info]], now + 10 * 60_000);
    expect(getFreshProbeInfo('probe', now + 10 * 60_000)).toBeUndefined();
    expect(getFreshProbeInfo('missing', now)).toBeUndefined();

    writePlayerInfo('player', info);
    const timestamp = getSnapshot().get('player')!.ts;
    seedProbeResults([['player', { ...info, hasError: true }]]);
    expect(getFreshProbeInfo('player', timestamp)).toEqual(info);
    expect(
      getFreshProbeInfo('player', timestamp + 10 * 60_000),
    ).toBeUndefined();
  });

  it('进行中和暂缓状态不把旧测量作为新证据', async () => {
    const info = { quality: '1080p', loadSpeed: '1 MB/s', pingTime: 20 };
    const source = createSearchResult({
      episodes: ['https://example.test/video.m3u8'],
    });
    seedProbeResults([['source-a-1', info]]);
    let rejectProbe!: (error: Error) => void;
    jest.mocked(probeVodEpisodeUrl).mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectProbe = reject;
        }),
    );
    const task = getOrProbe(source, { force: true });
    expect(getSnapshot().get('source-a-1')?.source).toBe('queued');
    expect(getFreshProbeInfo('source-a-1')).toBeUndefined();
    for (let index = 0; index < 10 && !rejectProbe; index += 1) {
      await Promise.resolve();
    }
    expect(getSnapshot().get('source-a-1')?.source).toBe('pending');
    expect(getFreshProbeInfo('source-a-1')).toBeUndefined();
    seedProbeResults([['source-a-1', info]]);
    expect(getSnapshot().get('source-a-1')?.source).toBe('pending');
    rejectProbe(new SourceProbeDeferredError(2));
    await task;
    expect(getSnapshot().get('source-a-1')?.source).toBe('deferred');
    expect(getFreshProbeInfo('source-a-1')).toBeUndefined();
  });

  it('会返回指定集数对应的测速地址', () => {
    const source = createSearchResult({
      episodes: ['ep1', 'ep2', 'ep3'],
    });

    expect(resolveRequestedProbeEpisodeUrl(source, 1)).toBe('ep2');
  });

  it('待测速集不存在时返回 null', () => {
    const source = createSearchResult({
      episodes: ['ep1'],
    });

    expect(resolveRequestedProbeEpisodeUrl(source, null)).toBeNull();
    expect(resolveRequestedProbeEpisodeUrl(source, 3)).toBeNull();
  });

  it('同时最多执行 2 个测速任务', async () => {
    let activeCount = 0;
    let maxActiveCount = 0;
    const releases: Array<() => void> = [];
    const probeMock = probeVodEpisodeUrl as jest.MockedFunction<
      typeof probeVodEpisodeUrl
    >;

    probeMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          activeCount += 1;
          maxActiveCount = Math.max(maxActiveCount, activeCount);
          releases.push(() => {
            activeCount -= 1;
            resolve({
              quality: '1080p',
              loadSpeed: '1 MB/s',
              pingTime: 20,
            });
          });
        }),
    );

    const sources = Array.from({ length: 6 }, (_, index) =>
      createSearchResult({
        id: `${index}`,
        source: `source-${index}`,
        episodes: [`https://example.test/${index}.m3u8`],
      }),
    );
    const tasks = sources.map((source, index) =>
      getOrProbe(
        source,
        index < 2
          ? {
              foreground: true,
              probeIdentity: source.episodes[0],
              probe: () =>
                probeMock(
                  source.episodes[0],
                  {
                    useServerProxy: false,
                    directManifest: true,
                    allowAutoFallback: false,
                  },
                  source.source,
                ),
            }
          : { force: true },
      ),
    );

    for (let index = 0; index < 10 && releases.length < 2; index += 1) {
      await Promise.resolve();
    }

    expect(releases).toHaveLength(2);
    expect(maxActiveCount).toBe(2);
    expect(
      Array.from(getSnapshot().values()).filter(
        (entry) => entry.source === 'pending',
      ),
    ).toHaveLength(2);
    expect(
      Array.from(getSnapshot().values()).filter(
        (entry) => entry.source === 'queued',
      ),
    ).toHaveLength(4);

    for (let batch = 0; batch < 3; batch += 1) {
      releases.splice(0).forEach((release) => release());
      for (let index = 0; index < 20 && releases.length < 2; index += 1) {
        await Promise.resolve();
      }
    }

    expect(maxActiveCount).toBe(2);
    await Promise.all(tasks);
    expect(probeMock).toHaveBeenCalledTimes(6);
    expect(reportSourcePlayOutcome).toHaveBeenCalledTimes(4);
    expect(reportSourcePlayOutcome).toHaveBeenCalledWith('source-2', true, {
      probe: true,
    });
  });

  it('繁忙时保留暂缓状态且不污染源站失败统计', async () => {
    const probeMock = probeVodEpisodeUrl as jest.Mock;
    probeMock.mockRejectedValue(new SourceProbeDeferredError(2));
    const source = createSearchResult({
      episodes: ['https://example.test/video.m3u8'],
    });
    await getOrProbe(source, { force: true });
    expect(getSnapshot().get('source-a-1')).toMatchObject({
      source: 'deferred',
    });
    expect(getSnapshot().get('source-a-1')?.info.hasError).toBeUndefined();
    expect(reportSourcePlayOutcome).not.toHaveBeenCalled();
    await getOrProbe(source, { force: true });
    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it('把检测失败写入源健康统计', async () => {
    const probeMock = probeVodEpisodeUrl as jest.MockedFunction<
      typeof probeVodEpisodeUrl
    >;
    probeMock.mockRejectedValue(new Error('probe failed'));

    await getOrProbe(
      createSearchResult({
        source: 'source-failed',
        episodes: ['https://example.test/failed.m3u8'],
      }),
      { force: true },
    );

    expect(reportSourcePlayOutcome).toHaveBeenCalledWith(
      'source-failed',
      false,
      { probe: true, failure: { stage: 'media', kind: 'unknown' } },
    );
  });

  it.each([
    [undefined, 'unknown'],
    [404, 'notFound'],
  ] as const)('测速详情失败（状态码 %s）时上报 %s', async (status, kind) => {
    const originalFetch = global.fetch;
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: false, status }) as typeof fetch;

    try {
      await getOrProbe(
        createSearchResult({
          source: 'source-empty',
          episodes: [],
        }),
        { force: true },
      );
    } finally {
      global.fetch = originalFetch;
    }

    expect(reportSourcePlayOutcome).toHaveBeenCalledWith(
      'source-empty',
      false,
      { probe: true, failure: { stage: 'detail', kind } },
    );
  });

  it('代理检测成功写入源健康结果', async () => {
    const probeMock = probeVodEpisodeUrl as jest.MockedFunction<
      typeof probeVodEpisodeUrl
    >;
    probeMock.mockResolvedValue({
      quality: '1080p',
      loadSpeed: '1 MB/s',
      pingTime: 20,
    });
    (
      getSourcePlaybackRoute as jest.MockedFunction<
        typeof getSourcePlaybackRoute
      >
    ).mockReturnValue({
      useServerProxy: true,
      directManifest: false,
      allowAutoFallback: false,
    });

    await getOrProbe(
      createSearchResult({
        source: 'source-server',
        episodes: ['https://example.test/server.m3u8'],
      }),
      { force: true },
    );

    expect(reportSourcePlayOutcome).toHaveBeenCalledWith(
      'source-server',
      true,
      { probe: true },
    );
  });
});

test('共享探测只在最后消费者离开时中止，取消不记源失败', async () => {
  resetProbes();
  releaseBackgroundSourceProbes();
  jest.clearAllMocks();
  const first = new AbortController();
  const second = new AbortController();
  let signal!: AbortSignal;
  const probe = jest.fn((sharedSignal: AbortSignal) => {
    signal = sharedSignal;
    return new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () =>
        reject(new DOMException('cancel', 'AbortError')),
      ),
    );
  });
  const source = createSearchResult({
    source: 'shared-cancel',
    episodes: ['https://cdn.test/1.m3u8'],
  });
  const a = getOrProbe(source, { signal: first.signal, probe });
  const b = getOrProbe(source, { signal: second.signal });
  await Promise.resolve();
  first.abort();
  await a;
  expect(signal.aborted).toBe(false);
  second.abort();
  await b;
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(signal.aborted).toBe(true);
  expect(probe).toHaveBeenCalledTimes(1);
  expect(reportSourcePlayOutcome).not.toHaveBeenCalled();
  expect(getSnapshot().has('shared-cancel-1')).toBe(false);
  const retry = jest.fn().mockResolvedValue({
    quality: '1080p',
    loadSpeed: '1 MB/s',
    pingTime: 20,
  });
  await getOrProbe(source, { probe: retry });
  expect(retry).toHaveBeenCalledTimes(1);
});

test('排队探测取消后不占执行槽、不发请求', async () => {
  resetProbes();
  holdBackgroundSourceProbes();
  const controller = new AbortController();
  const probe = jest.fn();
  const task = getOrProbe(createSearchResult({ source: 'queued-cancel' }), {
    signal: controller.signal,
    probe,
  });
  controller.abort();
  await task;
  releaseBackgroundSourceProbes();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(probe).not.toHaveBeenCalled();
  expect(getSnapshot().has('queued-cancel-1')).toBe(false);
});

test('特殊源 episodes 为空时先拉详情再算目标集，第 2 集测速成功', async () => {
  resetProbes();
  releaseBackgroundSourceProbes();
  jest.clearAllMocks();
  const originalFetch = global.fetch;
  const info = { quality: '1080p', loadSpeed: '2 MB/s', pingTime: 120 };
  jest.mocked(probeVodEpisodeUrl).mockResolvedValue(info);
  const fullDetail: SearchResult = {
    id: 'giri-1',
    title: 'test',
    poster: '',
    episodes: ['https://cdn.example/ep1.m3u8', 'https://cdn.example/ep2.m3u8'],
    episodes_titles: ['第1集', '第2集'],
    source: 'giri',
    source_name: 'Giri',
    year: '2026',
  };
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => fullDetail,
  }) as unknown as typeof fetch;

  const onDetailFetched = jest.fn();
  try {
    const result = await getOrProbe(
      { ...fullDetail, episodes: [], episodes_titles: [] },
      {
        resolveEpisodeIndex: (resolved) =>
          resolved.episodes.length > 1 ? 1 : null,
        onDetailFetched,
      },
    );
    expect(result).toEqual(info);
    expect(onDetailFetched).toHaveBeenCalledWith(fullDetail);
    expect(probeVodEpisodeUrl).toHaveBeenCalledWith(
      'https://cdn.example/ep2.m3u8',
      expect.anything(),
      'giri',
      expect.any(AbortSignal),
    );
    expect(getSnapshot().get('giri-giri-1')?.episodeIndex).toBe(1);
    expect(reportSourcePlayOutcome).toHaveBeenCalledWith('giri', true, {
      probe: true,
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test('候选源缺当前集写入 missingEpisode 且不上报 outcome、不进入失败冷却', async () => {
  resetProbes();
  releaseBackgroundSourceProbes();
  jest.clearAllMocks();
  const source: SearchResult = {
    id: 'short-1',
    title: 'test',
    poster: '',
    episodes: ['https://cdn.example/ep1.m3u8'],
    episodes_titles: ['第1集'],
    source: 'short-source',
    source_name: 'Short',
    year: '2026',
  };

  const result = await getOrProbe(source, {
    resolveEpisodeIndex: () => null,
  });

  expect(result).toMatchObject({ missingEpisode: true });
  expect(result?.hasError).toBeUndefined();
  expect(reportSourcePlayOutcome).not.toHaveBeenCalled();
  expect(getFreshProbeInfo('short-source-short-1')).toBeUndefined();
  expect(getSnapshot().get('short-source-short-1')?.episodeIndex).toBeNull();
});

test('取消或跳过时恢复原有效 probe / player 条目而不是删除', async () => {
  resetProbes();
  releaseBackgroundSourceProbes();
  jest.clearAllMocks();
  const oldInfo = { quality: '1080p', loadSpeed: '2 MB/s', pingTime: 100 };
  const source: SearchResult = {
    id: 'restore-1',
    title: 'test',
    poster: '',
    episodes: ['https://cdn.example/ep1.m3u8'],
    episodes_titles: ['1'],
    source: 'restore-source',
    source_name: 'Restore',
    year: '2026',
  };

  // 1) player 条目 force 进入 queued（并发槽满）后取消，恢复原 player 条目
  writePlayerInfo('restore-source-restore-1', oldInfo);
  const playerTs = getSnapshot().get('restore-source-restore-1')!.ts;
  const releaseBlockers: Array<() => void> = [];
  const blockerTasks = ['b1', 'b2'].map((id) =>
    getOrProbe(
      { ...source, id, source: `blocker-${id}` },
      {
        probe: () =>
          new Promise<typeof oldInfo>((resolve) => {
            releaseBlockers.push(() => resolve(oldInfo));
          }),
      },
    ),
  );
  await Promise.resolve();

  const queuedController = new AbortController();
  const queuedProbe = jest.fn();
  const queuedTask = getOrProbe(source, {
    force: true,
    signal: queuedController.signal,
    probe: queuedProbe,
  });
  expect(getSnapshot().get('restore-source-restore-1')?.source).toBe('queued');
  queuedController.abort();
  await queuedTask;
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(queuedProbe).not.toHaveBeenCalled();
  expect(getSnapshot().get('restore-source-restore-1')).toMatchObject({
    source: 'player',
    info: oldInfo,
    ts: playerTs,
  });
  releaseBlockers.forEach((fn) => fn());
  await Promise.all(blockerTasks);

  // 2) player 条目 force 进入 pending 后取消，恢复原 player 条目
  const pendingController = new AbortController();
  const pendingProbe = jest.fn(
    (signal: AbortSignal) =>
      new Promise<typeof oldInfo>((_, reject) => {
        signal.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      }),
  );
  const pendingTask = getOrProbe(source, {
    force: true,
    signal: pendingController.signal,
    probe: pendingProbe,
  });
  for (let i = 0; i < 10 && pendingProbe.mock.calls.length === 0; i++) {
    await Promise.resolve();
  }
  expect(getSnapshot().get('restore-source-restore-1')?.source).toBe('pending');
  pendingController.abort();
  await pendingTask;
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(getSnapshot().get('restore-source-restore-1')).toMatchObject({
    source: 'player',
    info: oldInfo,
    ts: playerTs,
  });

  // 3) probe 条目重测被跳过时恢复原 probe 条目
  resetProbes();
  seedProbeResults([['restore-source-restore-1', oldInfo]]);
  const probeTs = getSnapshot().get('restore-source-restore-1')!.ts;
  await getOrProbe(source, {
    force: true,
    shouldSkip: () => true,
    probe: jest.fn(),
  });
  expect(getSnapshot().get('restore-source-restore-1')).toMatchObject({
    source: 'probe',
    info: oldInfo,
    ts: probeTs,
  });
});

test('shouldSkip 多消费者语义：仅所有消费者都要求跳过时才跳过', async () => {
  resetProbes();
  holdBackgroundSourceProbes();
  jest.clearAllMocks();
  const info = { quality: '1080p', loadSpeed: '3 MB/s', pingTime: 80 };
  const source: SearchResult = {
    id: 'skip-1',
    title: 'test',
    poster: '',
    episodes: ['https://cdn.example/ep1.m3u8'],
    episodes_titles: ['1'],
    source: 'skip-source',
    source_name: 'Skip',
    year: '2026',
  };
  const probe = jest.fn().mockResolvedValue(info);

  // 消费者 A 要求跳过，消费者 B 不带 shouldSkip -> 仍应执行
  const a = getOrProbe(source, { shouldSkip: () => true, probe });
  const b = getOrProbe(source);
  releaseBackgroundSourceProbes();
  await expect(Promise.all([a, b])).resolves.toEqual([info, info]);
  expect(probe).toHaveBeenCalledTimes(1);

  // 两个消费者都要求跳过 -> 跳过
  resetProbes();
  holdBackgroundSourceProbes();
  probe.mockClear();
  const c = getOrProbe(source, { shouldSkip: () => true, probe });
  const d = getOrProbe(source, { shouldSkip: () => true });
  releaseBackgroundSourceProbes();
  await expect(Promise.all([c, d])).resolves.toEqual([undefined, undefined]);
  expect(probe).not.toHaveBeenCalled();

  // 消费者 E 不跳过，消费者 F 要求跳过；E 取消后只剩 F -> 跳过
  resetProbes();
  holdBackgroundSourceProbes();
  probe.mockClear();
  const controllerE = new AbortController();
  const e = getOrProbe(source, {
    signal: controllerE.signal,
    shouldSkip: () => false,
    probe,
  });
  const f = getOrProbe(source, { shouldSkip: () => true });
  controllerE.abort();
  await e;
  releaseBackgroundSourceProbes();
  await expect(f).resolves.toBeUndefined();
  expect(probe).not.toHaveBeenCalled();
});

test('条目数超过上限按 LRU 淘汰，且不淘汰在途或排队条目', async () => {
  resetProbes();
  releaseBackgroundSourceProbes();
  jest.clearAllMocks();
  const info = { quality: '1080p', loadSpeed: '1 MB/s', pingTime: 50 };

  let finishPending!: (value: typeof info) => void;
  const pendingSource: SearchResult = {
    id: 'inflight',
    title: 'test',
    poster: '',
    episodes: ['https://cdn.example/1.m3u8'],
    episodes_titles: ['1'],
    source: 'lru-active',
    source_name: 'Active',
    year: '2026',
  };
  const pendingTask = getOrProbe(pendingSource, {
    probe: () =>
      new Promise((resolve) => {
        finishPending = resolve;
      }),
  });
  await Promise.resolve();

  const entries: Array<[string, typeof info]> = [];
  for (let i = 0; i < MAX_PROBE_ENTRIES; i += 1) {
    entries.push([`k-${i}`, info]);
  }
  seedProbeResults(entries);

  // 读取 k-1 提升活跃度，使 k-2 成为更老的条目
  expect(getFreshProbeInfo('k-1')).toEqual(info);
  seedProbeResults([['k-extra', info]]);

  const snapshot = getSnapshot();
  expect(snapshot.size).toBe(MAX_PROBE_ENTRIES);
  expect(snapshot.has('lru-active-inflight')).toBe(true);
  expect(snapshot.has('k-1')).toBe(true);
  expect(snapshot.has('k-0')).toBe(false);
  expect(snapshot.has('k-2')).toBe(false);

  finishPending(info);
  await pendingTask;
});

test('player 条目过期后允许非 force 重测', async () => {
  jest.useFakeTimers();
  try {
    resetProbes();
    releaseBackgroundSourceProbes();
    jest.clearAllMocks();
    const oldInfo = { quality: '720p', loadSpeed: '500 KB/s', pingTime: 200 };
    const newInfo = { quality: '1080p', loadSpeed: '3 MB/s', pingTime: 60 };
    const source: SearchResult = {
      id: 'exp-1',
      title: 'test',
      poster: '',
      episodes: ['https://cdn.example/ep1.m3u8'],
      episodes_titles: ['1'],
      source: 'exp-player',
      source_name: 'Player',
      year: '2026',
    };
    writePlayerInfo('exp-player-exp-1', oldInfo);
    const probe = jest.fn().mockResolvedValue(newInfo);

    jest.advanceTimersByTime(10 * 60_000 - 1);
    await expect(getOrProbe(source, { probe })).resolves.toBeUndefined();
    expect(probe).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    await expect(getOrProbe(source, { probe })).resolves.toEqual(newInfo);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(getSnapshot().get('exp-player-exp-1')?.source).toBe('probe');
  } finally {
    jest.useRealTimers();
  }
});

test('首轮 signal 中止后同步再次 getOrProbe，接管未中止任务并完成检测且条目不被删', async () => {
  resetProbes();
  releaseBackgroundSourceProbes();
  jest.clearAllMocks();
  const info = { quality: '1080p', loadSpeed: '2 MB/s', pingTime: 90 };
  let observedSignal!: AbortSignal;
  let finish!: (value: typeof info) => void;
  const probe = jest.fn((signal: AbortSignal) => {
    observedSignal = signal;
    return new Promise<typeof info>((resolve, reject) => {
      finish = resolve;
      signal.addEventListener('abort', () =>
        reject(new DOMException('aborted', 'AbortError')),
      );
    });
  });
  const source: SearchResult = {
    id: 'strict-1',
    title: 'test',
    poster: '',
    episodes: ['https://cdn.example/ep1.m3u8'],
    episodes_titles: ['1'],
    source: 'strict-source',
    source_name: 'Strict',
    year: '2026',
  };

  const first = new AbortController();
  const second = new AbortController();
  const task1 = getOrProbe(source, { signal: first.signal, probe });
  // 模拟 StrictMode：cleanup 同步 abort，随后 remount 在微任务前同步再次 getOrProbe
  first.abort();
  const task2 = getOrProbe(source, { signal: second.signal, probe });

  await task1;
  for (let i = 0; i < 10 && !finish; i += 1) {
    await Promise.resolve();
  }
  expect(observedSignal.aborted).toBe(false);
  expect(probe).toHaveBeenCalledTimes(1);
  finish(info);
  await expect(task2).resolves.toEqual(info);
  expect(getSnapshot().get('strict-source-strict-1')).toMatchObject({
    source: 'probe',
    info,
  });
});

test('missingEpisode 条目重测遇暂缓时不保留 missingEpisode，且可被 clearMissingEpisodeEntry 清除', async () => {
  resetProbes();
  releaseBackgroundSourceProbes();
  jest.clearAllMocks();
  const bdzy: SearchResult = {
    id: '1111',
    title: '葬送的芙莉莲',
    poster: '',
    episodes: ['https://cdn.example/bd-6.m3u8'],
    episodes_titles: ['第06集'],
    source: 'bdzy',
    source_name: '百度资源',
    year: '2023',
  };

  await getOrProbe(bdzy, { resolveEpisodeIndex: () => null });
  expect(getSnapshot().get('bdzy-1111')?.info.missingEpisode).toBe(true);

  jest
    .mocked(probeVodEpisodeUrl)
    .mockRejectedValueOnce(new SourceProbeDeferredError(8));
  await getOrProbe(bdzy, { resolveEpisodeIndex: () => 0 });
  const deferredEntry = getSnapshot().get('bdzy-1111');
  expect(deferredEntry?.source).toBe('deferred');
  expect(deferredEntry?.info.missingEpisode).toBeUndefined();
  expect(deferredEntry?.previousInfo).toBeUndefined();

  resetProbes();
  await getOrProbe(bdzy, { resolveEpisodeIndex: () => null });
  clearMissingEpisodeEntry('bdzy-1111');
  expect(getSnapshot().has('bdzy-1111')).toBe(false);
});

it.each([
  [new Error('Timeout loading playlist'), 'timeout', '超时'],
  [new Error('request timed out'), 'timeout', '超时'],
  [{ name: 'TimeoutError' }, 'timeout', '超时'],
  [new Error('Failed to load playlist: 401'), 'forbidden', '拒绝访问'],
  [
    new Error(
      'Error getting video resolution: Failed to load first segment: 403',
    ),
    'forbidden',
    '拒绝访问',
  ],
  [{ status: 404 }, 'notFound', '资源不存在'],
  [new Error('Failed to load mp4 sample: 410'), 'notFound', '资源不存在'],
  [new TypeError('Failed to fetch'), 'network', '无法连接'],
  [new SourceProbeNetworkError('socket closed'), 'network', '无法连接'],
  [new Error('DNS lookup failed'), 'network', '无法连接'],
  [new Error('CORS request blocked'), 'network', '无法连接'],
  [new Error('Invalid m3u8 playlist'), 'invalid', '无法解析'],
  [
    new SourceProbeNetworkError('Invalid segment content type'),
    'invalid',
    '无法解析',
  ],
  [new Error('Missing media segment url'), 'invalid', '无法解析'],
  [new Error('Empty mp4 response'), 'invalid', '无法解析'],
  [new SyntaxError('Unexpected token'), 'invalid', '无法解析'],
  [new Error('播放地址解析失败'), 'invalid', '无法解析'],
  [new Error('Unknown problem'), 'unknown', '检测失败'],
  [
    new SourceProbeNetworkError('Upstream returned 503'),
    'serverError',
    '源站出错',
  ],
  [new Error('Unsupported codec: hevc segment'), 'decode', '无法解码'],
  [new TypeError('Invalid argument'), 'unknown', '检测失败'],
  [{ status: 500, message: '播放地址解析失败' }, 'serverError', '源站出错'],
  [null, 'unknown', '检测失败'],
])('已有错误 %p 映射为 %s', (error, kind, label) => {
  expect(classifySourceProbeFailure(error)).toBe(kind);
  expect(getSourceProbeFailureLabel(classifySourceProbeFailure(error))).toBe(
    label,
  );
});

it.each(['vod', 'custom'])('%s 测速把失败类别写入共享结果', async (path) => {
  resetProbes();
  const source = createSearchResult({ episodes: ['ep1'] });
  const error = new Error('Failed to load playlist: 403');
  jest.mocked(probeVodEpisodeUrl).mockReset().mockRejectedValue(error);
  const result = await getOrProbe(
    source,
    path === 'custom'
      ? {
          probe: async () => {
            throw error;
          },
        }
      : {},
  );
  expect(result).toMatchObject({ hasError: true, failureKind: 'forbidden' });
  expect(getSnapshot().get('source-a-1')?.info).toBe(result);
});

it('播放器回写保留类别，旧的无类别失败按未知展示，成功替换失败', () => {
  const base = { quality: '未知', loadSpeed: '未知', pingTime: 0 };
  writePlayerInfo('player-result', {
    ...base,
    hasError: true,
    failureKind: 'timeout',
  });
  expect(getSnapshot().get('player-result')?.info.failureKind).toBe('timeout');
  writePlayerInfo('player-result', { ...base, hasError: true });
  expect(getSnapshot().get('player-result')?.info.failureKind).toBe('unknown');
  expect(getSourceProbeFailureLabel()).toBe('检测失败');
  writePlayerInfo('player-result', base);
  expect(getSnapshot().get('player-result')?.info.hasError).toBeUndefined();
});
