import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { ReadableStream } from 'node:stream/web';
import { TextDecoder, TextEncoder } from 'node:util';

if (typeof globalThis.TextDecoder === 'undefined') {
  Object.assign(globalThis, { TextDecoder, TextEncoder });
}

const sseEncoder = new TextEncoder();

function buildSseTextFromSearchBody(body: {
  results?: SearchResult[];
  totalSources?: number;
  failedSources?: string[];
}): string {
  const results = body.results || [];
  const failedSources = body.failedSources || [];
  const sourceKeys = Array.from(
    new Set([...results.map((item) => item.source), ...failedSources]),
  );
  const totalSources =
    typeof body.totalSources === 'number'
      ? body.totalSources
      : sourceKeys.length;
  const events: Record<string, unknown>[] = [
    { type: 'start', totalSources, sources: sourceKeys },
  ];
  const bySource = new Map<string, SearchResult[]>();
  for (const item of results) {
    const list = bySource.get(item.source) ?? [];
    list.push(item);
    bySource.set(item.source, list);
  }
  bySource.forEach((items, source) => {
    events.push({ type: 'source_result', source, results: items });
  });
  for (const source of failedSources) {
    events.push({ type: 'source_error', source });
  }
  events.push({
    type: 'complete',
    totalResults: results.length,
    completedSources: totalSources,
  });
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

function searchSseReply(
  body: {
    results?: SearchResult[];
    totalSources?: number;
    failedSources?: string[];
  },
  ok = true,
): Promise<Response> {
  if (!ok) {
    return Promise.resolve({
      ok: false,
      status: 500,
      body: { cancel: async () => undefined },
    } as unknown as Response);
  }
  const text = buildSseTextFromSearchBody(body);
  return Promise.resolve({
    ok: true,
    status: 200,
    body: null,
    text: async () => text,
  } as unknown as Response);
}

function createControlledSseStream(signal?: AbortSignal) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      signal?.addEventListener(
        'abort',
        () => {
          if (closed) return;
          closed = true;
          try {
            ctrl.error(new DOMException('aborted', 'AbortError'));
          } catch {}
        },
        { once: true },
      );
    },
    cancel() {
      closed = true;
    },
  });
  return {
    response: { ok: true, status: 200, body } as unknown as Response,
    push(event: Record<string, unknown>) {
      if (closed) return;
      controller.enqueue(
        sseEncoder.encode(`data: ${JSON.stringify(event)}\n\n`),
      );
    },
    close() {
      if (closed) return;
      closed = true;
      controller.close();
    },
    error(err: Error) {
      if (closed) return;
      closed = true;
      controller.error(err);
    },
  };
}

import { usePlayInit } from '@/features/play/hooks/usePlayInit';
import type { HistoryRestoreGate } from '@/features/play/hooks/usePlayProgress';
import { saveDetailSnapshot } from '@/features/play/lib/detailSnapshot';
import { peekResolvedLazyEpisodeUrl } from '@/features/play/lib/lazyEpisode';
import {
  getOrProbe,
  getSnapshot,
  releaseBackgroundSourceProbes,
  resetProbes,
} from '@/features/play/lib/sourceProbeStore';
import { getSourceSelectionContext } from '@/features/play/lib/sourceSelectionContext';
import { createVodPlaybackIntent } from '@/features/play/lib/vodPlaybackIntent';
import { probeVodEpisodeUrl } from '@/features/play/lib/vodProbe';
import { buildVodProxyUrl } from '@/features/play/lib/vodProxyUrl';
import { generateStorageKey } from '@/lib/db.client';
import { AUTO_SWITCH_SOURCE_STORAGE_KEY } from '@/lib/local-preferences';
import { PLAY_INTENT_KEY, savePlayIntent } from '@/lib/play-intent';
import { prefetchM3U8 } from '@/lib/player-runtime';
import { getProxyModes, getSourcePlaybackRoute } from '@/lib/proxy-modes';
import {
  isTrustedSourcePlaybackStat,
  readSourcePlaybackStats,
  recordSourcePlaybackSuccess,
} from '@/lib/source-playback-stats';
import { reportSourcePlayOutcome } from '@/lib/source-route-stats.client';
import {
  readSourceWorkFailures,
  recordSourceWorkFailure,
  sourceWorkFailureKey,
} from '@/lib/source-work-failures';
import type { PlayRecord, SearchResult } from '@/lib/types';
import { clearPlaybackWarmups } from '@/lib/video-prefetch';

jest.mock('@/features/play/lib/sourceSelectionContext', () => ({
  getSourceSelectionContext: jest.fn(),
}));

jest.mock('@/features/play/lib/vodProbe', () => ({
  probeVodEpisodeUrl: jest.fn(),
}));

jest.mock('@/lib/player-runtime', () => ({
  prefetchM3U8: jest.fn(),
}));

jest.mock('@/lib/source-route-stats.client', () => ({
  reportSourcePlayOutcome: jest.fn(),
}));

type UsePlayInitParams = Parameters<typeof usePlayInit>[0];
type PlaylistBehavior = 'ok' | 'hang';

const TITLE = '测试剧';
const probeMock = probeVodEpisodeUrl as jest.MockedFunction<
  typeof probeVodEpisodeUrl
>;
const PASSING_PROBE = {
  quality: '1080p',
  loadSpeed: '2.0 MB/s',
  pingTime: 120,
};

function createSource(
  source: string,
  episodeUrl = `https://${source}.example/0.m3u8`,
): SearchResult {
  return {
    id: `${source}-id`,
    title: TITLE,
    poster: '',
    episodes: [episodeUrl],
    episodes_titles: ['第1集'],
    source,
    source_name: source.toUpperCase(),
    year: '2024',
  };
}

function createSeries(source: string, episodeCount: number): SearchResult {
  const episodes = Array.from(
    { length: episodeCount },
    (_, index) => `https://${source}.example/${index}.m3u8`,
  );
  return {
    ...createSource(source),
    episodes,
    episodes_titles: episodes.map((_, index) => `第${index + 1}集`),
  };
}

// 播放记录按登录用户分区，读写前先带上登录态
function signIn() {
  document.cookie = `auth_meta=${encodeURIComponent(
    JSON.stringify({ username: 'tester' }),
  )}`;
}

function createPlayRecords(
  source: SearchResult,
  episodeIndex: number,
): Record<string, PlayRecord> {
  return {
    [generateStorageKey(source.source, source.id)]: {
      title: source.title,
      source_name: source.source_name,
      year: source.year,
      cover: '',
      index: episodeIndex + 1,
      total_episodes: source.episodes.length,
      play_time: 600,
      total_time: 1500,
      save_time: Date.now(),
    },
  };
}

function preparePlayRecord(source: SearchResult, episodeIndex: number) {
  signIn();
  const records = createPlayRecords(source, episodeIndex);
  return records;
}

// 按统计模块自身的判定累积成功记录，测试不复制可信阈值
function markTrusted(sourceKey: string) {
  const isTrusted = () =>
    isTrustedSourcePlaybackStat(readSourcePlaybackStats().get(sourceKey));
  for (let attempt = 0; attempt < 20 && !isTrusted(); attempt += 1) {
    recordSourcePlaybackSuccess(sourceKey, 800);
  }
  expect(isTrusted()).toBe(true);
}

// 与播放器首次请求清单的构造方式一致
function playerPlaylistUrl(sourceKey: string, episodeUrl: string) {
  return buildVodProxyUrl({
    rawUrl: episodeUrl,
    ...getSourcePlaybackRoute(sourceKey, episodeUrl),
    sourceKey,
    playbackRequestMode: 'initial',
  });
}

function installFetch(
  playlists: Record<string, PlaylistBehavior>,
  lazyEpisodeUrls: Record<string, string> = {},
  apiResponses: Record<string, Promise<unknown>> = {},
) {
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname === '/api/playrecords' && url.searchParams.has('title'))
      return Promise.resolve({ ok: true, json: async () => ({}) });
    const target = url.searchParams.get('url') || '';
    if (url.pathname === '/api/search/ws' && '/api/search' in apiResponses) {
      return apiResponses['/api/search'].then((body) =>
        searchSseReply(
          body as {
            results?: SearchResult[];
            totalSources?: number;
            failedSources?: string[];
          },
        ),
      );
    }
    const apiResponse = apiResponses[url.pathname];
    if (apiResponse) {
      return apiResponse.then((body) => ({
        ok: true,
        status: 200,
        json: async () => body,
      }));
    }
    if (url.pathname === '/api/proxy/m3u8' || playlists[url.href]) {
      const behavior = playlists[target || url.href];
      if (behavior === 'ok') {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: async () => '#EXTM3U\n#EXTINF:4.000000,\nseg-0.ts',
        });
      }
      if (behavior === 'hang') {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new Error('aborted')),
            { once: true },
          );
        });
      }
      return Promise.resolve({
        ok: false,
        status: 404,
        body: { cancel: async () => undefined },
      });
    }
    if (url.pathname === '/api/episode-url' && lazyEpisodeUrls[target]) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ url: lazyEpisodeUrls[target] }),
      });
    }
    return Promise.reject(new Error(`unexpected request: ${url.pathname}`));
  }) as unknown as typeof fetch;
}

function playlistRequests(): string[] {
  return (global.fetch as jest.Mock).mock.calls
    .map(([input]) => String(input))
    .filter(
      (url) => url.startsWith('/api/proxy/m3u8?') || /^https?:/.test(url),
    );
}

function apiRequests(pathname: string): string[] {
  return (global.fetch as jest.Mock).mock.calls
    .map(([input]) => String(input))
    .filter(
      (url) =>
        new URL(url, window.location.origin).pathname === pathname &&
        !new URL(url, window.location.origin).searchParams.has('title'),
    );
}

function probeOnly(passingUrls: string[]) {
  probeMock.mockImplementation(async (rawUrl) => {
    if (passingUrls.includes(rawUrl)) return PASSING_PROBE;
    throw new Error('Failed to load playlist');
  });
}

function createHistoryRestoreGate(): HistoryRestoreGate {
  return { playRecords: null, settledKey: '', listeners: new Set() };
}

// 传 null 时不带聚合分组，走搜索接口取候选源
function setupHook(
  aggregateGroup: SearchResult[] | null,
  overrides: Partial<UsePlayInitParams> = {},
) {
  if (aggregateGroup) {
    sessionStorage.setItem('aggregate_group', JSON.stringify(aggregateGroup));
  }
  const params: UsePlayInitParams = {
    playbackIntentRef: { current: createVodPlaybackIntent() },
    currentSource: '',
    currentId: '',
    currentSourceRef: { current: '' },
    currentIdRef: { current: '' },
    playbackStartedSourceRef: { current: null },
    videoTitle: TITLE,
    searchTitle: TITLE,
    searchType: '',
    needPreferRef: { current: true },
    videoTitleRef: { current: TITLE },
    videoYearRef: { current: '' },
    currentEpisodeIndex: 0,
    optimizationEnabled: true,
    historyRestoreGateRef: { current: createHistoryRestoreGate() },
    setLoading: jest.fn(),
    setLoadingStage: jest.fn(),
    setLoadingMessage: jest.fn(),
    setError: jest.fn(),
    setDetail: jest.fn(),
    setCurrentSource: jest.fn(),
    setCurrentId: jest.fn(),
    setVideoTitle: jest.fn(),
    setVideoYear: jest.fn(),
    setVideoCover: jest.fn(),
    setVideoDoubanId: jest.fn(),
    setCurrentEpisodeIndex: jest.fn(),
    setNeedPrefer: jest.fn(),
    setAvailableSources: jest.fn(),
    setSourceSearchLoading: jest.fn(),
    setSourceSearchError: jest.fn(),
    setPrecomputedVideoInfo: jest.fn(),
    setSourceRecommendation: jest.fn(),
    ...overrides,
  };
  const { rerender } = renderHook(() => usePlayInit(params));
  rerenderLatestHook = rerender;
  return params;
}

let rerenderLatestHook: () => void = () => undefined;

// 模拟页面提交当前源后同步 ref，起播和换源都走这一步
function setPageCurrentSource(params: UsePlayInitParams, source: SearchResult) {
  params.currentSourceRef.current = source.source;
  params.currentIdRef.current = source.id;
}

// 模拟页面确认该源真实起播
function setPagePlaybackStarted(
  params: UsePlayInitParams,
  source: SearchResult,
) {
  params.playbackStartedSourceRef.current = {
    source: source.source,
    id: source.id,
  };
}

const originalFetch = global.fetch;

beforeEach(() => {
  releaseBackgroundSourceProbes();
  resetProbes();
  (getSourceSelectionContext as jest.Mock).mockClear();
  (getSourceSelectionContext as jest.Mock).mockResolvedValue({
    proxyModes: {},
    healthTiers: {},
  });
  jest.useFakeTimers();
  clearPlaybackWarmups();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, '', `/play?title=${TITLE}`);
  probeMock.mockReset();
  (prefetchM3U8 as jest.Mock).mockClear();
  (reportSourcePlayOutcome as jest.Mock).mockClear();
});

afterEach(() => {
  cleanup();
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
  global.fetch = originalFetch;
});

describe('按需加载简繁匹配', () => {
  it.each(['aggregate', 'search'])(
    '%s 候选保留简繁兼容与原标题',
    async (entry) => {
      const source = { ...createSource('traditional'), title: '海賊王' };
      installFetch(
        {},
        {},
        {
          '/api/search': Promise.resolve({ results: [source] }),
          '/api/detail': Promise.resolve(source),
        },
      );
      const params = setupHook(entry === 'aggregate' ? [source] : null, {
        videoTitle: '海贼王',
        searchTitle: '海贼王',
        videoTitleRef: { current: '海贼王' },
        optimizationEnabled: false,
      });
      await waitFor(() =>
        expect(params.setDetail).toHaveBeenCalledWith(source),
      );
      expect(params.setError).not.toHaveBeenCalled();
    },
  );
});

describe('首次搜索截止时间', () => {
  it.each(['results', 'empty', 'timeout'])(
    '固定源先起播，后台候选 %s 结束前保持搜索状态',
    async (outcome) => {
      const source = createSource('fixed');
      let release!: (value: unknown) => void;
      const search = new Promise((resolve) => {
        release = resolve;
      });
      installFetch(
        {},
        {},
        {
          '/api/detail': Promise.resolve(source),
          '/api/search': search,
        },
      );
      const params = setupHook(null, {
        currentSource: source.source,
        currentId: source.id,
        needPreferRef: { current: false },
        optimizationEnabled: false,
      });
      await waitFor(() =>
        expect(params.setDetail).toHaveBeenCalledWith(source),
      );
      expect(params.setSourceSearchLoading).toHaveBeenLastCalledWith(true);
      await act(async () => {
        if (outcome === 'timeout') jest.advanceTimersByTime(30_000);
        else
          release({
            results: outcome === 'results' ? [createSource('other')] : [],
          });
      });
      expect(params.setSourceSearchLoading).toHaveBeenLastCalledWith(false);
      if (outcome === 'timeout') {
        expect(params.setSourceSearchError).toHaveBeenCalledWith(
          '播放源搜索失败',
        );
      }
    },
  );

  it.each(['candidate', 'new-intent'])(
    '固定源详情失败等待候选，%s 时按当前意图决定起播',
    async (outcome) => {
      const candidate = createSource('fallback');
      let release!: (value: unknown) => void;
      installFetch(
        {},
        {},
        {
          '/api/detail': Promise.resolve({ episodes: [] }),
          '/api/search': new Promise((resolve) => {
            release = resolve;
          }),
        },
      );
      const params = setupHook(null, {
        currentSource: 'failed',
        currentId: 'failed-id',
        needPreferRef: { current: false },
        optimizationEnabled: false,
      });
      await waitFor(() =>
        expect(params.setSourceSearchLoading).toHaveBeenLastCalledWith(true),
      );
      expect(params.setError).not.toHaveBeenCalled();
      expect(params.setDetail).not.toHaveBeenCalled();
      if (outcome === 'new-intent')
        params.playbackIntentRef.current = createVodPlaybackIntent();
      await act(async () => release({ results: [candidate] }));
      if (outcome === 'candidate') {
        await waitFor(() =>
          expect(params.setDetail).toHaveBeenCalledWith(candidate),
        );
        expect(params.playbackIntentRef.current.attempts).toBe(1);
      } else {
        expect(params.setDetail).not.toHaveBeenCalled();
        expect(params.playbackIntentRef.current.attempts).toBe(0);
      }
      expect(params.setError).not.toHaveBeenCalled();
    },
  );
  it.each(['headers', 'body'])(
    'quick %s 悬挂后中止并回退完整搜索',
    async (phase) => {
      const source = createSource('search-fallback');
      let quickSignal: AbortSignal | undefined;
      global.fetch = jest.fn((input, init) => {
        const url = new URL(String(input), window.location.origin);
        if (url.pathname === '/api/search/quick') {
          quickSignal = init?.signal as AbortSignal;
          const hanging = new Promise(() => undefined);
          return phase === 'headers'
            ? hanging
            : Promise.resolve({ ok: true, json: () => hanging });
        }
        if (url.pathname === '/api/search/ws')
          return searchSseReply({ results: [source] });
        return Promise.resolve({ ok: true, json: async () => ({}) });
      }) as unknown as typeof fetch;
      const params = setupHook(null);
      await act(async () => {
        for (let i = 0; i < 30; i += 1) await Promise.resolve();
        jest.advanceTimersByTime(30_000);
      });
      expect(quickSignal?.aborted).toBe(true);
      expect(apiRequests('/api/search/ws')).toHaveLength(1);
      expect(params.setDetail).toHaveBeenCalledWith(source);
    },
  );

  it('完整搜索正文悬挂后中止并结束加载', async () => {
    let searchSignal: AbortSignal | undefined;
    global.fetch = jest.fn((input, init) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === '/api/search/ws') {
        searchSignal = init?.signal as AbortSignal;
        return Promise.resolve({
          ok: true,
          status: 200,
          body: null,
          text: () => new Promise(() => undefined),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    }) as unknown as typeof fetch;
    const params = setupHook(null, { optimizationEnabled: false });
    await act(async () => {
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
      jest.advanceTimersByTime(30_001);
    });
    expect(searchSignal?.aborted).toBe(true);
    expect(params.setError).toHaveBeenCalledWith('播放源搜索失败');
    expect(params.setLoading).toHaveBeenLastCalledWith(false);
  });
});

describe('usePlayInit 线路偏好', () => {
  const relay = createSource('relay');
  const direct = createSource('direct');
  const poor = createSource('poor');

  beforeEach(() => {
    (getSourceSelectionContext as jest.Mock).mockResolvedValue({
      proxyModes: { relay: 'server', direct: 'auto', poor: 'browser' },
      healthTiers: { relay: 'good', direct: 'good', poor: 'poor' },
    });
    installFetch({});
  });

  it('首播前台在途登记到 store，面板不重复测同源且剩余候选先排队', async () => {
    const a = createSource('race-a');
    const b = createSource('race-b');
    const c = createSource('race-c');
    let finishA!: (value: typeof PASSING_PROBE) => void;
    let finishB!: (value: typeof PASSING_PROBE) => void;
    probeMock.mockImplementation((url) => {
      if (url === a.episodes[0])
        return new Promise((resolve) => {
          finishA = resolve;
        });
      if (url === b.episodes[0])
        return new Promise((resolve) => {
          finishB = resolve;
        });
      return Promise.resolve(PASSING_PROBE);
    });
    const params = setupHook([a, b, c]);
    await waitFor(() => expect(probeMock).toHaveBeenCalledTimes(2));
    expect(getSnapshot().get(`${b.source}-${b.id}`)?.source).toBe('pending');
    const panel = getOrProbe(b);
    expect(probeMock).toHaveBeenCalledTimes(2);
    await act(async () => finishA(PASSING_PROBE));
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith(a.source),
    );
    expect(getSnapshot().get(`${c.source}-${c.id}`)?.source).toBe('queued');
    expect(probeMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      finishB(PASSING_PROBE);
      await panel;
    });
    expect(probeMock).toHaveBeenCalledTimes(2);
    await act(async () => releaseBackgroundSourceProbes());
    expect(probeMock).toHaveBeenCalledTimes(3);
  });

  it('同等级先等直连测速，失败后才以前台中转候选起播', async () => {
    let rejectDirect!: (error: Error) => void;
    probeMock.mockImplementation((url) =>
      url === direct.episodes[0]
        ? new Promise((_resolve, reject) => {
            rejectDirect = reject;
          })
        : Promise.resolve(PASSING_PROBE),
    );
    const params = setupHook([relay, direct]);
    await waitFor(() => expect(probeMock).toHaveBeenCalledTimes(1));
    expect(probeMock.mock.calls[0][0]).toBe(direct.episodes[0]);
    expect(params.setCurrentSource).not.toHaveBeenCalled();
    await act(async () => rejectDirect(new Error('unavailable')));
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('relay'),
    );
  });

  it('直连成功后中转只作后台备选，不抢占选择', async () => {
    probeOnly([relay.episodes[0], direct.episodes[0]]);
    const params = setupHook([relay, direct]);
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('direct'),
    );
    expect(params.setCurrentSource).toHaveBeenCalledTimes(1);
  });

  it('后台更快的同等级中转不产生优于当前直连的推荐', async () => {
    markTrusted(direct.source);
    markTrusted(relay.source);
    installFetch({ [direct.episodes[0]]: 'ok' });
    probeMock.mockImplementation(async (url) => ({
      ...PASSING_PROBE,
      loadSpeed: url === relay.episodes[0] ? '9 MB/s' : '200 KB/s',
    }));
    const params = setupHook([relay, direct]);
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('direct'),
    );
    (params.setSourceRecommendation as jest.Mock).mockClear();
    await act(async () => {
      jest.advanceTimersByTime(5_000);
    });
    expect(probeMock).toHaveBeenCalledTimes(2);
    expect(params.setSourceRecommendation).not.toHaveBeenCalled();
  });

  it('较差等级的直连不越过中转，关闭测速时也遵循', async () => {
    const params = setupHook([poor, relay], { optimizationEnabled: false });
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('relay'),
    );
  });

  it.each([true, false])(
    '起播决策前排后失败作品，测速开关为 %s',
    async (optimizationEnabled) => {
      recordSourceWorkFailure(direct.source, direct.id);
      markTrusted(direct.source);
      probeOnly([relay.episodes[0], direct.episodes[0]]);
      const params = setupHook([direct, relay], { optimizationEnabled });
      await waitFor(() =>
        expect(params.setCurrentSource).toHaveBeenCalledWith('relay'),
      );
      expect(params.setCurrentSource).toHaveBeenCalledTimes(1);
      if (optimizationEnabled)
        expect(probeMock.mock.calls[0][0]).toBe(relay.episodes[0]);
    },
  );

  it('quick 命中失败作品时先完成候选决策再起播', async () => {
    recordSourceWorkFailure(direct.source, direct.id);
    probeOnly([relay.episodes[0], direct.episodes[0]]);
    installFetch(
      {},
      {},
      {
        '/api/search/quick': Promise.resolve({
          detail: direct,
          sources: [direct, relay],
        }),
        '/api/search': Promise.resolve({ results: [direct, relay] }),
      },
    );
    const params = setupHook(null);
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('relay'),
    );
    expect(params.setCurrentSource).toHaveBeenCalledTimes(1);
  });

  it('quick 的失败作品仍保留为完整搜索为空时的单候选', async () => {
    recordSourceWorkFailure(direct.source, direct.id);
    installFetch(
      {},
      {},
      {
        '/api/search/quick': Promise.resolve({ detail: direct }),
        '/api/search': Promise.resolve({ results: [] }),
      },
    );
    const params = setupHook(null);
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('direct'),
    );
    expect(probeMock).not.toHaveBeenCalled();
  });

  it('显式固定源仍使用近期失败过的作品', async () => {
    recordSourceWorkFailure(direct.source, direct.id);
    window.history.replaceState(
      {},
      '',
      `/play?source=${direct.source}&id=${direct.id}`,
    );
    installFetch({}, {}, { '/api/detail': Promise.resolve(direct) });
    const params = setupHook([direct, relay], {
      currentSource: direct.source,
      currentId: direct.id,
      needPreferRef: { current: false },
    });
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('direct'),
    );
    expect(probeMock).not.toHaveBeenCalled();
  });

  it('有中转线路时仍走 quick，由服务端竞速决定起播源', async () => {
    installFetch(
      {},
      {},
      {
        '/api/search/quick': Promise.resolve({
          detail: direct,
          sources: [relay, direct],
        }),
        '/api/search': Promise.resolve({ results: [relay, direct] }),
      },
    );
    const params = setupHook(null);
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('direct'),
    );
    expect(apiRequests('/api/search/quick')).toHaveLength(1);
    expect(probeMock).not.toHaveBeenCalled();
  });

  it('quick 起播后后台核对完整详情，剧集变化时替换', async () => {
    const fullDetail = createSeries('direct', 2);
    installFetch(
      {},
      {},
      {
        '/api/search/quick': Promise.resolve({
          detail: direct,
          sources: [direct],
        }),
        '/api/search': Promise.resolve({ results: [direct] }),
        '/api/detail': Promise.resolve(fullDetail),
      },
    );
    const params = setupHook(null);
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('direct'),
    );
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    await waitFor(() =>
      expect(apiRequests('/api/detail')).toEqual([
        '/api/detail?source=direct&id=direct-id',
      ]),
    );
    await waitFor(() => {
      const updates = (params.setDetail as jest.Mock).mock.calls
        .map(([update]) =>
          typeof update === 'function' ? update(direct) : update,
        )
        .filter(Boolean);
      expect(updates.at(-1)?.episodes).toHaveLength(2);
    });
  });

  it('指定中转源的直达与续播入口保留原选择', async () => {
    installFetch(
      {},
      {},
      {
        '/api/detail': Promise.resolve(relay),
        '/api/search': Promise.resolve({ results: [relay, direct] }),
      },
    );
    const params = setupHook(null, {
      currentSource: relay.source,
      currentId: relay.id,
      needPreferRef: { current: false },
    });
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('relay'),
    );
    expect(probeMock).not.toHaveBeenCalled();
    expect(getSourceSelectionContext).not.toHaveBeenCalled();
  });

  it.each([null, { episodes: [] }])(
    '快速详情不可用 %j 时仅请求一次，使用搜索补齐结果',
    async (detail) => {
      installFetch(
        {},
        {},
        {
          '/api/detail': Promise.resolve(
            detail ? { ...relay, ...detail } : null,
          ),
          '/api/search': Promise.resolve({ results: [relay] }),
          '/api/playrecords': Promise.resolve({}),
        },
      );
      const params = setupHook(null, {
        currentSource: relay.source,
        currentId: relay.id,
        needPreferRef: { current: false },
      });
      await waitFor(() =>
        expect(params.setDetail).toHaveBeenCalledWith(
          expect.objectContaining({ episodes: relay.episodes }),
        ),
      );
      expect(apiRequests('/api/detail')).toHaveLength(1);
    },
  );

  it('初始化退出释放探测消费者并中止底层任务', async () => {
    let signal!: AbortSignal;
    probeMock.mockImplementation((_url, _route, _source, probeSignal) => {
      signal = probeSignal!;
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () =>
          reject(new DOMException('cancel', 'AbortError')),
        ),
      );
    });
    setupHook([relay, direct]);
    await act(async () => {
      for (let i = 0; i < 30; i++) await Promise.resolve();
    });
    expect(signal).toBeDefined();
    cleanup();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(signal.aborted).toBe(true);
    expect(
      Array.from(getSnapshot().values()).some((entry) => entry.info.hasError),
    ).toBe(false);
  });

  it('只有一个候选时不等选源上下文直接起播', async () => {
    jest
      .mocked(getSourceSelectionContext)
      .mockReturnValue(new Promise(() => undefined));
    const params = setupHook([relay]);
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('relay'),
    );
  });

  it('多个候选仍等选源上下文后再排序', async () => {
    let resolveContext: (
      value: Awaited<ReturnType<typeof getSourceSelectionContext>>,
    ) => void = () => undefined;
    jest.mocked(getSourceSelectionContext).mockReturnValue(
      new Promise((resolve) => {
        resolveContext = resolve;
      }),
    );
    const params = setupHook([poor, relay], { optimizationEnabled: false });
    await act(async () => {
      jest.advanceTimersByTime(1_000);
      await Promise.resolve();
    });
    expect(params.setCurrentSource).not.toHaveBeenCalled();

    await act(async () => {
      resolveContext({ proxyModes: {}, healthTiers: {} });
    });
    await waitFor(() => expect(params.setCurrentSource).toHaveBeenCalled());
  });
});

describe('usePlayInit 常用源直接起播', () => {
  const trusted = createSource('a');
  const other = createSource('b');

  it('直连可信候选验证原始清单，备选预取携带跳过标记', async () => {
    markTrusted('a');
    jest.mocked(getSourceSelectionContext).mockResolvedValue({
      proxyModes: { a: 'browser', b: 'browser' },
      healthTiers: {},
    });
    installFetch({ [trusted.episodes[0]]: 'ok' });
    const params = setupHook([other, trusted]);
    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('a'),
    );
    expect(global.fetch).toHaveBeenCalledWith(
      trusted.episodes[0],
      expect.any(Object),
    );
    expect(playlistRequests()).toEqual([trusted.episodes[0]]);
    expect(prefetchM3U8).toHaveBeenCalledWith(other.episodes[0], {
      useServerProxy: false,
      directManifest: true,
      allowAutoFallback: false,
    });
  });

  it('目标集清单不可用时回到常规测速并选测通的源', async () => {
    markTrusted('a');
    installFetch({});
    probeOnly([other.episodes[0]]);

    const params = setupHook([other, trusted]);

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('b'),
    );
    expect(params.setCurrentSource).toHaveBeenCalledTimes(1);
    expect(playlistRequests()).toEqual([
      playerPlaylistUrl('a', trusted.episodes[0]),
    ]);
    expect(probeMock.mock.calls.map(([url]) => url).sort()).toEqual([
      trusted.episodes[0],
      other.episodes[0],
    ]);
  });

  it('清单检查到时限即放弃直接起播', async () => {
    markTrusted('a');
    installFetch({ [trusted.episodes[0]]: 'hang' });
    probeOnly([other.episodes[0]]);

    const params = setupHook([other, trusted]);

    await waitFor(() => expect(playlistRequests()).toHaveLength(1));
    expect(probeMock).not.toHaveBeenCalled();
    jest.advanceTimersByTime(3_000);

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('b'),
    );
    expect(params.setCurrentSource).toHaveBeenCalledTimes(1);
  });

  it('目标集清单可用时直接起播，测速推迟到后台', async () => {
    markTrusted('a');
    installFetch({ [trusted.episodes[0]]: 'ok' });
    probeOnly([trusted.episodes[0], other.episodes[0]]);

    const params = setupHook([other, trusted]);

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('a'),
    );
    expect(playlistRequests()).toEqual([
      playerPlaylistUrl('a', trusted.episodes[0]),
    ]);
    expect(probeMock).not.toHaveBeenCalled();
    expect(prefetchM3U8).toHaveBeenCalledWith(
      playerPlaylistUrl('b', other.episodes[0]),
      expect.objectContaining({ directManifest: true }),
    );

    jest.runOnlyPendingTimers();

    await waitFor(() => expect(probeMock).toHaveBeenCalledTimes(2));
    expect(probeMock.mock.calls.map(([url]) => url)).toEqual([
      trusted.episodes[0],
      other.episodes[0],
    ]);
    expect(params.setSourceRecommendation).not.toHaveBeenCalledWith(
      expect.objectContaining({ sourceName: 'B' }),
    );
  });

  it('直接起播后后台测出当前源失败时推荐测通的源，不自动换源', async () => {
    markTrusted('a');
    installFetch({ [trusted.episodes[0]]: 'ok' });
    probeOnly([other.episodes[0]]);

    const params = setupHook([other, trusted]);

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('a'),
    );
    setPageCurrentSource(params, trusted);
    jest.runOnlyPendingTimers();

    await waitFor(() =>
      expect(params.setSourceRecommendation).toHaveBeenCalledWith({
        source: other.source,
        id: other.id,
        title: other.title,
        sourceName: 'B',
        quality: PASSING_PROBE.quality,
        loadSpeed: PASSING_PROBE.loadSpeed,
      }),
    );
    expect(params.setCurrentSource).toHaveBeenCalledTimes(1);
    expect(params.setCurrentId).toHaveBeenCalledTimes(1);
    expect(params.setDetail).toHaveBeenCalledTimes(1);
    expect(params.setDetail).toHaveBeenCalledWith(trusted);
  });

  it('直接起播的源测速失败但页面已换到测通的源时，不推荐正在播的源', async () => {
    markTrusted('a');
    installFetch({ [trusted.episodes[0]]: 'ok' });
    probeOnly([other.episodes[0]]);

    const params = setupHook([other, trusted]);

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('a'),
    );
    setPageCurrentSource(params, other);
    jest.runOnlyPendingTimers();

    await waitFor(() =>
      expect(params.setPrecomputedVideoInfo).toHaveBeenCalledTimes(2),
    );
    expect(params.setSourceRecommendation).not.toHaveBeenCalledWith(
      expect.objectContaining({ sourceName: 'B' }),
    );
  });

  it('页面从直接起播的源换走后，它测速最优也不推荐换回', async () => {
    markTrusted('a');
    installFetch({ [trusted.episodes[0]]: 'ok' });
    probeMock.mockImplementation(async (rawUrl) =>
      rawUrl === trusted.episodes[0]
        ? PASSING_PROBE
        : { quality: '480p', loadSpeed: '200 KB/s', pingTime: 900 },
    );

    const params = setupHook([other, trusted]);

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('a'),
    );
    setPageCurrentSource(params, other);
    jest.runOnlyPendingTimers();

    await waitFor(() =>
      expect(params.setPrecomputedVideoInfo).toHaveBeenCalledTimes(2),
    );
    expect(params.setSourceRecommendation).not.toHaveBeenCalledWith(
      expect.objectContaining({ sourceName: 'A' }),
    );
  });

  it('当前源已真实起播时后台测速跳过它，其他候选照常测', async () => {
    markTrusted('a');
    installFetch({ [trusted.episodes[0]]: 'ok' });
    probeOnly([other.episodes[0]]);

    const params = setupHook([other, trusted]);

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('a'),
    );
    setPageCurrentSource(params, trusted);
    setPagePlaybackStarted(params, trusted);
    jest.runOnlyPendingTimers();

    await waitFor(() =>
      expect(params.setPrecomputedVideoInfo).toHaveBeenCalledTimes(1),
    );
    expect(probeMock.mock.calls.map(([url]) => url)).toEqual([
      other.episodes[0],
    ]);
    expect(params.setSourceRecommendation).not.toHaveBeenCalledWith(
      expect.objectContaining({ sourceName: 'B' }),
    );
  });

  it('页面已从起播的源换到还没起播的源时，两个源都照常测速', async () => {
    markTrusted('a');
    installFetch({ [trusted.episodes[0]]: 'ok' });
    probeOnly([trusted.episodes[0], other.episodes[0]]);

    const params = setupHook([other, trusted]);

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('a'),
    );
    setPageCurrentSource(params, trusted);
    setPagePlaybackStarted(params, trusted);
    setPageCurrentSource(params, other);
    jest.runOnlyPendingTimers();

    await waitFor(() => expect(probeMock).toHaveBeenCalledTimes(2));
    expect(probeMock.mock.calls.map(([url]) => url)).toEqual([
      trusted.episodes[0],
      other.episodes[0],
    ]);
  });

  it('逐集解析的常用源在检查内解析地址，起播可直接取用解析结果', async () => {
    const lazyUrl = 'icetv-lazy://xgcartoon/video/demo/ep-1.html';
    const resolvedUrl = 'https://cdn.xigua.example/demo/index.m3u8';
    const lazySource = createSource('xigua', lazyUrl);
    markTrusted('xigua');
    installFetch({ [resolvedUrl]: 'ok' }, { [lazyUrl]: resolvedUrl });

    const params = setupHook([other, lazySource]);

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('xigua'),
    );
    expect(playlistRequests()).toEqual([
      playerPlaylistUrl('xigua', resolvedUrl),
    ]);
    expect(peekResolvedLazyEpisodeUrl('xigua', lazyUrl)).toBe(resolvedUrl);
    expect(probeMock).not.toHaveBeenCalled();
  });
});

describe('usePlayInit 按续播的集测速', () => {
  afterEach(() => {
    document.cookie = 'auth_meta=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  it('常用源按已返回网络记录的续播集检查清单，备选预取和后台测速沿用这一集', async () => {
    const trusted = createSeries('a', 3);
    const other = createSeries('b', 3);
    markTrusted('a');
    const records = preparePlayRecord(trusted, 2);
    installFetch(
      { [trusted.episodes[2]]: 'ok' },
      {},
      { '/api/playrecords': Promise.resolve(records) },
    );
    probeOnly([trusted.episodes[2], other.episodes[2]]);

    let releaseContext!: () => void;
    jest.mocked(getSourceSelectionContext).mockReturnValueOnce(
      new Promise((resolve) => {
        releaseContext = () => resolve({ proxyModes: {}, healthTiers: {} });
      }),
    );
    const params = setupHook([other, trusted]);
    // 候选记录先返回，再放行原本就需要等待的选源上下文。
    await act(async () => {});
    await act(async () => releaseContext());

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('a'),
    );
    expect(playlistRequests()).toEqual([
      playerPlaylistUrl('a', trusted.episodes[2]),
    ]);
    expect(prefetchM3U8).toHaveBeenCalledWith(
      playerPlaylistUrl('b', other.episodes[2]),
      expect.objectContaining({ directManifest: true }),
    );

    jest.runOnlyPendingTimers();

    await waitFor(() => expect(probeMock).toHaveBeenCalledTimes(2));
    expect(probeMock.mock.calls.map(([url]) => url)).toEqual([
      trusted.episodes[2],
      other.episodes[2],
    ]);
  });

  it('常规测速时各源按自己续播的集测，选中后备选预取沿用选中源的集', async () => {
    const resumed = createSeries('a', 3);
    const fresh = createSeries('b', 3);
    const records = preparePlayRecord(resumed, 1);
    installFetch({}, {}, { '/api/playrecords': Promise.resolve(records) });
    probeOnly([resumed.episodes[1], fresh.episodes[0]]);

    let releaseContext!: () => void;
    jest.mocked(getSourceSelectionContext).mockReturnValueOnce(
      new Promise((resolve) => {
        releaseContext = () => resolve({ proxyModes: {}, healthTiers: {} });
      }),
    );
    const params = setupHook([resumed, fresh]);
    // 候选记录先返回，再放行原本就需要等待的选源上下文。
    await act(async () => {});
    await act(async () => releaseContext());

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('a'),
    );
    expect(probeMock.mock.calls.map(([url]) => url)).toEqual([
      resumed.episodes[1],
      fresh.episodes[0],
    ]);
    expect(prefetchM3U8).toHaveBeenCalledWith(
      playerPlaylistUrl('b', fresh.episodes[1]),
      expect.objectContaining({ directManifest: true }),
    );
  });

  it('播放记录在测速前到达时按续播的集测速，不依赖本地缓存', async () => {
    const resumed = createSeries('a', 3);
    const fresh = createSeries('b', 3);
    signIn();
    let resolveSearch!: (body: unknown) => void;
    let resolvePlayRecords!: (body: unknown) => void;
    let resolveProxyModes!: (body: unknown) => void;
    installFetch(
      {},
      {},
      {
        '/api/playrecords': new Promise((resolve) => {
          resolvePlayRecords = resolve;
        }),
        '/api/search': new Promise((resolve) => {
          resolveSearch = resolve;
        }),
        '/api/proxy-modes': new Promise((resolve) => {
          resolveProxyModes = resolve;
        }),
      },
    );
    probeOnly([resumed.episodes[2], fresh.episodes[0]]);

    (getSourceSelectionContext as jest.Mock).mockImplementationOnce(
      async () => ({
        proxyModes: await getProxyModes(),
        healthTiers: {},
      }),
    );
    const params = setupHook(null);
    expect(apiRequests('/api/playrecords')).toHaveLength(0);
    await act(async () => {
      resolveSearch({ results: [resumed, fresh] });
    });
    await waitFor(() =>
      expect(apiRequests('/api/playrecords')).toHaveLength(1),
    );
    expect(
      new URL(
        apiRequests('/api/playrecords')[0],
        window.location.origin,
      ).searchParams.getAll('keys'),
    ).toEqual(['a+a-id', 'b+b-id']);
    // 候选键确定后读取记录；先到的结果供测速使用，测速仍不等待记录。
    await waitFor(() =>
      expect(apiRequests('/api/proxy-modes')).toHaveLength(1),
    );
    await act(async () => {
      resolvePlayRecords(createPlayRecords(resumed, 2));
    });
    expect(probeMock).not.toHaveBeenCalled();
    await act(async () => {
      resolveProxyModes({});
    });

    await waitFor(() =>
      expect(params.setCurrentSource).toHaveBeenCalledWith('a'),
    );
    expect(probeMock.mock.calls.map(([url]) => url)).toEqual([
      resumed.episodes[2],
      fresh.episodes[0],
    ]);
    expect(apiRequests('/api/playrecords')).toHaveLength(1);
  });
});

describe('usePlayInit 起播等历史恢复', () => {
  afterEach(() => {
    document.cookie = 'auth_meta=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  it('历史恢复一直不放行时到上限才按当前集起播', async () => {
    const series = createSeries('a', 3);
    installFetch({});

    const params = setupHook([series]);

    await act(async () => undefined);
    expect(params.setDetail).toHaveBeenCalledWith(series);
    expect(params.setLoading).not.toHaveBeenCalledWith(false);

    await act(async () => {
      jest.advanceTimersByTime(999);
    });
    expect(params.setLoading).not.toHaveBeenCalledWith(false);

    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(params.setLoading).toHaveBeenLastCalledWith(false);
    expect(params.setCurrentEpisodeIndex).not.toHaveBeenCalled();
  });

  it('选源路径提前发出的播放记录请求交给历史恢复复用，放行后收回', async () => {
    const series = createSeries('a', 3);
    const records = createPlayRecords(series, 2);
    signIn();
    installFetch({}, {}, { '/api/playrecords': Promise.resolve(records) });

    const params = setupHook([series]);
    const gate = params.historyRestoreGateRef.current;

    await act(async () => undefined);
    expect(params.setDetail).toHaveBeenCalledWith(series);
    expect(gate.playRecords).not.toBeNull();
    await expect(gate.playRecords).resolves.toEqual(records);
    expect(apiRequests('/api/playrecords')).toHaveLength(1);

    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(params.setLoading).toHaveBeenLastCalledWith(false);
    expect(gate.playRecords).toBeNull();
  });
});

describe('usePlayInit 直达入口读取播放记录', () => {
  afterEach(() => {
    document.cookie = 'auth_meta=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  function setupDirectHook(series: SearchResult) {
    return setupHook(null, {
      currentSource: series.source,
      currentId: series.id,
      currentSourceRef: { current: series.source },
      currentIdRef: { current: series.id },
      needPreferRef: { current: false },
    });
  }

  it('keeps server source order when merging previously fetched details', async () => {
    const good = createSource('good');
    const poor = createSource('poor');
    installFetch(
      {},
      {},
      {
        '/api/detail': Promise.resolve(poor),
        '/api/playrecords': Promise.resolve({}),
        '/api/search': Promise.resolve({ results: [good, poor] }),
      },
    );
    const params = setupDirectHook(poor);
    await waitFor(() =>
      expect(params.setSourceSearchLoading).toHaveBeenLastCalledWith(false),
    );
    const updates = (params.setAvailableSources as jest.Mock).mock.calls
      .map(([update]) => update)
      .filter((update) => typeof update === 'function');
    const merged = updates.reduce(
      (acc: SearchResult[], update: (prev: SearchResult[]) => SearchResult[]) =>
        update(acc),
      [poor],
    );
    expect(merged.map((item: SearchResult) => item.source)).toEqual([
      'good',
      'poor',
    ]);
    expect(merged[1]).toBe(poor);
  });

  it('没有播放意图时与详情请求并行读取播放记录，起播交给历史恢复复用', async () => {
    const series = createSeries('direct-a', 3);
    const records = createPlayRecords(series, 2);
    let resolveDetail: (detail: SearchResult) => void = () => undefined;
    signIn();
    installFetch(
      {},
      {},
      {
        '/api/detail': new Promise<SearchResult>((resolve) => {
          resolveDetail = resolve;
        }),
        '/api/playrecords': Promise.resolve(records),
        '/api/search': Promise.resolve({ results: [] }),
      },
    );

    const params = setupDirectHook(series);

    expect(params.setDetail).not.toHaveBeenCalled();
    expect(apiRequests('/api/playrecords')).toHaveLength(1);

    await act(async () => {
      resolveDetail(series);
    });

    await act(async () => undefined);
    expect(params.setDetail).toHaveBeenCalledWith(series);
    await expect(
      params.historyRestoreGateRef.current.playRecords,
    ).resolves.toEqual(records);
    expect(apiRequests('/api/playrecords')).toHaveLength(1);
  });

  it('起播后换源同步了地址和当前源，页面重渲染不会重新初始化', async () => {
    const series = createSeries('direct-c', 3);
    signIn();
    installFetch(
      {},
      {},
      {
        '/api/detail': Promise.resolve(series),
        '/api/search': Promise.resolve({ results: [] }),
      },
    );

    const params = setupDirectHook(series);
    await waitFor(() => expect(params.setDetail).toHaveBeenCalledWith(series));
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(params.setLoading).toHaveBeenLastCalledWith(false);
    expect(window.location.pathname).toBe(
      `/play/${series.source}/${series.id}`,
    );
    const detailRequestCount = apiRequests('/api/detail').length;
    const searchRequestCount = apiRequests('/api/search/ws').length;

    window.history.replaceState(
      window.history.state,
      '',
      '/play?source=other&id=other-id',
    );
    params.currentSource = 'other';
    params.currentId = 'other-id';
    params.currentSourceRef.current = 'other';
    params.currentIdRef.current = 'other-id';
    rerenderLatestHook();
    await act(async () => {
      await Promise.resolve();
    });

    expect(apiRequests('/api/detail')).toHaveLength(detailRequestCount);
    expect(apiRequests('/api/search/ws')).toHaveLength(searchRequestCount);
    expect(params.setLoading).not.toHaveBeenLastCalledWith(true);
    expect(params.setCurrentSource).toHaveBeenCalledTimes(1);
  });

  it('带匹配的播放意图时不读播放记录，也不消费意图', async () => {
    const series = createSeries('direct-b', 3);
    signIn();
    savePlayIntent({
      source: series.source,
      id: series.id,
      episodeIndex: 2,
      resumeTime: 30,
    });
    installFetch(
      {},
      {},
      {
        '/api/detail': Promise.resolve(series),
        '/api/search': Promise.resolve({ results: [] }),
      },
    );

    const params = setupDirectHook(series);

    await waitFor(() => expect(params.setDetail).toHaveBeenCalledWith(series));
    expect(apiRequests('/api/playrecords')).toHaveLength(0);
    expect(params.historyRestoreGateRef.current.playRecords).toBeNull();
    expect(sessionStorage.getItem(PLAY_INTENT_KEY)).not.toBeNull();
  });
});

describe('入口恢复与失效源回退', () => {
  function reply(value: unknown, ok = true) {
    return Promise.resolve({
      ok,
      status: ok ? 200 : 500,
      json: async () => value,
    });
  }

  it.each([1, 8])(
    '原源失效保留可用集号 %i，清除跨源时间并同步地址',
    async (index) => {
      const candidate = createSeries('fallback', 3);
      savePlayIntent({
        source: 'removed',
        id: 'old',
        episodeIndex: index,
        resumeTime: 110,
      });
      global.fetch = jest.fn((input) =>
        String(input).startsWith('/api/detail')
          ? reply(null, false)
          : String(input).startsWith('/api/search/ws')
            ? searchSseReply({ results: [candidate] })
            : reply({}),
      ) as unknown as typeof fetch;
      const notice = jest.fn();
      const params = setupHook(null, {
        currentSource: 'removed',
        currentId: 'old',
        needPreferRef: { current: false },
        optimizationEnabled: false,
        onSourceUnavailable: notice,
      });
      await waitFor(() =>
        expect(params.setDetail).toHaveBeenCalledWith(candidate),
      );
      expect(
        JSON.parse(sessionStorage.getItem(PLAY_INTENT_KEY)!),
      ).toMatchObject({
        source: candidate.source,
        episodeIndex: index < 3 ? index : 0,
        resumeTime: 0,
      });
      expect(notice).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe(
        `/play/${candidate.source}/${candidate.id}`,
      );
      expect(params.setError).not.toHaveBeenCalled();
    },
  );

  function searchQueries(): string[] {
    return (global.fetch as jest.Mock).mock.calls
      .map(([input]) => new URL(String(input), window.location.origin))
      .filter((url) => url.pathname === '/api/search/ws')
      .map((url) => url.searchParams.get('q') || '');
  }

  const shortUrlEntry = () => ({
    videoTitle: '',
    searchTitle: '',
    videoTitleRef: { current: '' },
    needPreferRef: { current: false },
    optimizationEnabled: false,
  });

  it('短地址不带标题时按详情标题搜索候选源', async () => {
    const series = { ...createSeries('direct-s', 3), title: '详情标题' };
    global.fetch = jest.fn((input) => {
      const url = String(input);
      if (url.startsWith('/api/detail')) return reply(series);
      if (url.startsWith('/api/playrecords')) return reply({});
      if (url.startsWith('/api/search/ws'))
        return searchSseReply({ results: [] });
      return reply({});
    }) as unknown as typeof fetch;
    const params = setupHook(null, {
      ...shortUrlEntry(),
      currentSource: series.source,
      currentId: series.id,
    });
    await waitFor(() => expect(params.setDetail).toHaveBeenCalledWith(series));
    await waitFor(() => expect(searchQueries()).toEqual(['详情标题']));
  });

  it('短地址的原源失效时按本人播放记录的标题转搜其他源', async () => {
    signIn();
    const candidate = { ...createSeries('fallback', 3), title: '记录标题' };
    global.fetch = jest.fn((input) => {
      const url = String(input);
      if (url.startsWith('/api/detail')) return reply(null, false);
      if (url.startsWith('/api/playrecords')) {
        return reply({
          'removed+old': { title: '记录标题', year: '2024', index: 1 },
        });
      }
      if (url.startsWith('/api/search/ws'))
        return searchSseReply({ results: [candidate] });
      return reply({});
    }) as unknown as typeof fetch;
    const params = setupHook(null, {
      ...shortUrlEntry(),
      currentSource: 'removed',
      currentId: 'old',
      onSourceUnavailable: jest.fn(),
    });
    await waitFor(() =>
      expect(params.setDetail).toHaveBeenCalledWith(candidate),
    );
    expect(searchQueries()).toEqual(['记录标题']);
  });

  it('短地址的原源失效且无记录时直接报未找到，不发空搜索', async () => {
    global.fetch = jest.fn((input) =>
      String(input).startsWith('/api/playrecords')
        ? reply({})
        : reply(null, false),
    ) as unknown as typeof fetch;
    const params = setupHook(null, {
      ...shortUrlEntry(),
      currentSource: 'removed',
      currentId: 'old',
    });
    await waitFor(() =>
      expect(params.setError).toHaveBeenCalledWith('未找到匹配结果'),
    );
    expect(searchQueries()).toEqual([]);
  });

  it('原源无记录时不写跨源意图，按候选自己的播放记录恢复', async () => {
    signIn();
    const candidate = createSeries('fallback', 3);
    const candidateRecords = {
      'fallback+fallback-id': { index: 2, play_time: 151 },
    };
    global.fetch = jest.fn((input) => {
      const url = String(input);
      if (url.startsWith('/api/detail')) return reply(null, false);
      if (url.startsWith('/api/playrecords')) return reply(candidateRecords);
      if (url.startsWith('/api/search/ws'))
        return searchSseReply({ results: [candidate] });
      return reply({});
    }) as unknown as typeof fetch;
    const notice = jest.fn();
    const params = setupHook(null, {
      currentSource: 'removed',
      currentId: 'old',
      needPreferRef: { current: false },
      optimizationEnabled: false,
      onSourceUnavailable: notice,
    });
    await waitFor(() =>
      expect(params.setDetail).toHaveBeenCalledWith(candidate),
    );
    expect(sessionStorage.getItem(PLAY_INTENT_KEY)).toBeNull();
    expect(notice).toHaveBeenCalledTimes(1);
    await expect(
      params.historyRestoreGateRef.current.playRecords,
    ).resolves.toMatchObject(candidateRecords);
  });

  it('原源不可用换到备选源时，按集号对齐、多线路单集电影回第 1 集、备选源缺集回第 1 集', async () => {
    signIn();
    // 场景 1：正常按集号对齐（原源记录在第 2 集，目标源首项为特别篇 -> 映射到下标 2）
    const targetWithSp: SearchResult = {
      ...createSeries('fallback', 4),
      episodes_titles: ['特别篇', '第1集', '第2集', '第3集'],
    };
    global.fetch = jest.fn((input) => {
      const url = String(input);
      if (url.startsWith('/api/detail')) return reply(null, false);
      if (url.startsWith('/api/playrecords')) {
        return reply({
          'removed+old': { title: '测试剧', year: '2024', index: 2 },
        });
      }
      if (url.startsWith('/api/search/ws'))
        return searchSseReply({ results: [targetWithSp] });
      return reply({});
    }) as unknown as typeof fetch;

    const firstParams = setupHook(null, {
      currentSource: 'removed',
      currentId: 'old',
      needPreferRef: { current: false },
      optimizationEnabled: false,
      onSourceUnavailable: jest.fn(),
    });
    await waitFor(() =>
      expect(firstParams.setDetail).toHaveBeenCalledWith(targetWithSp),
    );
    expect(firstParams.setCurrentEpisodeIndex).toHaveBeenCalledWith(2);

    // 场景 2：多线路单集电影停在线路 2（group_total === 1, index: 2）-> 落到备选源第 1 集（下标 0）
    cleanup();
    sessionStorage.clear();
    const movieFallback = createSeries('fallback2', 3);
    global.fetch = jest.fn((input) => {
      const url = String(input);
      if (url.startsWith('/api/detail')) return reply(null, false);
      if (url.startsWith('/api/playrecords')) {
        return reply({
          'removed+old': {
            title: '测试剧',
            year: '2024',
            index: 2,
            group_index: 1,
            group_total: 1,
          },
        });
      }
      if (url.startsWith('/api/search/ws'))
        return searchSseReply({ results: [movieFallback] });
      return reply({});
    }) as unknown as typeof fetch;

    const secondParams = setupHook(null, {
      currentSource: 'removed',
      currentId: 'old',
      needPreferRef: { current: false },
      optimizationEnabled: false,
      onSourceUnavailable: jest.fn(),
    });
    await waitFor(() =>
      expect(secondParams.setDetail).toHaveBeenCalledWith(movieFallback),
    );
    expect(secondParams.setCurrentEpisodeIndex).toHaveBeenCalledWith(0);

    // 场景 3：备选源明确缺该集（仅有第 1、2、4、5 集，记录在第 3 集）-> preserveProgress 为 false，回到第 1 集（下标 0）
    cleanup();
    sessionStorage.clear();
    const missingEpTarget: SearchResult = {
      ...createSeries('fallback3', 4),
      episodes_titles: ['第1集', '第2集', '第4集', '第5集'],
    };
    global.fetch = jest.fn((input) => {
      const url = String(input);
      if (url.startsWith('/api/detail')) return reply(null, false);
      if (url.startsWith('/api/playrecords')) {
        return reply({
          'removed+old': { title: '测试剧', year: '2024', index: 3 },
        });
      }
      if (url.startsWith('/api/search/ws'))
        return searchSseReply({ results: [missingEpTarget] });
      return reply({});
    }) as unknown as typeof fetch;

    const thirdParams = setupHook(null, {
      currentSource: 'removed',
      currentId: 'old',
      needPreferRef: { current: false },
      optimizationEnabled: false,
      onSourceUnavailable: jest.fn(),
    });
    await waitFor(() =>
      expect(thirdParams.setDetail).toHaveBeenCalledWith(missingEpTarget),
    );
    expect(thirdParams.setCurrentEpisodeIndex).toHaveBeenCalledWith(0);
  });

  it.each([
    [
      { results: [], totalSources: 2, failedSources: ['a', 'b'] },
      true,
      '播放源搜索失败',
    ],
    [{ results: [] }, false, '播放源搜索失败'],
    [
      { results: [], totalSources: 2, failedSources: [] },
      true,
      '未找到匹配结果',
    ],
  ])('区分失败与空结果 %#', async (body, ok, message) => {
    global.fetch = jest.fn((input) =>
      String(input).startsWith('/api/playrecords')
        ? reply({})
        : String(input).startsWith('/api/search/ws')
          ? searchSseReply(
              body as {
                results?: SearchResult[];
                totalSources?: number;
                failedSources?: string[];
              },
              ok as boolean,
            )
          : reply(body, ok as boolean),
    ) as unknown as typeof fetch;
    const params = setupHook(null, { optimizationEnabled: false });
    await waitFor(() => expect(params.setError).toHaveBeenCalledWith(message));
  });

  it('标题历史命中优先于已返回的 quick，按历史源交接集数和时间', async () => {
    const history = createSeries('history', 3);
    const quick = createSource('quick');
    let finishHistory!: (value: unknown) => void;
    const historyReply = new Promise((resolve) => {
      finishHistory = resolve;
    });
    global.fetch = jest.fn((input) => {
      const url = String(input);
      if (url.startsWith('/api/playrecords?title='))
        return historyReply.then((body) => ({
          ok: true,
          json: async () => body,
        }));
      if (url.startsWith('/api/search/quick')) return reply({ detail: quick });
      if (url.startsWith('/api/detail')) return reply(history);
      if (url.startsWith('/api/search/ws'))
        return searchSseReply({ results: [history, quick] });
      return reply({});
    }) as unknown as typeof fetch;
    const params = setupHook(null);
    expect(apiRequests('/api/search/quick')).toHaveLength(1);
    await act(async () => finishHistory(createPlayRecords(history, 1)));
    await waitFor(() => expect(params.setDetail).toHaveBeenCalledWith(history));
    expect(params.setDetail).not.toHaveBeenCalledWith(quick);
    expect(JSON.parse(sessionStorage.getItem(PLAY_INTENT_KEY)!)).toMatchObject({
      source: 'history',
      episodeIndex: 1,
      resumeTime: 600,
    });
  });

  it('标题历史超时后使用并发 quick，迟到历史不覆盖起播', async () => {
    const quick = createSource('quick-timeout');
    let finishHistory!: (value: unknown) => void;
    global.fetch = jest.fn((input) => {
      const url = String(input);
      if (url.startsWith('/api/playrecords?title='))
        return new Promise((resolve) => {
          finishHistory = resolve;
        });
      if (url.startsWith('/api/search/quick')) return reply({ detail: quick });
      if (url.startsWith('/api/detail')) return reply(quick);
      if (url.startsWith('/api/search/ws'))
        return searchSseReply({ results: [quick] });
      return reply({});
    }) as unknown as typeof fetch;
    const params = setupHook(null);
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => expect(params.setDetail).toHaveBeenCalledWith(quick));
    await act(async () =>
      finishHistory({
        ok: true,
        json: async () => createPlayRecords(createSeries('late', 3), 1),
      }),
    );
    expect(params.setDetail).toHaveBeenCalledTimes(1);
  });

  describe('详情接口失败立即按源级失败处理', () => {
    const createEmptyEpisodesSource = (source: string): SearchResult => ({
      ...createSource(source),
      episodes: [],
      episodes_titles: [],
    });

    it.each([
      [404, 'notFound'],
      [500, 'serverError'],
    ] as const)(
      '首选源详情返回 %s 时仅上报一次 %s 并切换至下一候选源',
      async (status, kind) => {
        const consoleError = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const consoleWarn = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const broken = createEmptyEpisodesSource('olevod');
        const backup = createEmptyEpisodesSource('backup');
        const backupDetail = createSeries('backup', 2);

        global.fetch = jest.fn((input) => {
          const url = new URL(String(input), window.location.origin);
          if (url.pathname === '/api/playrecords') return reply({});
          if (url.pathname === '/api/detail') {
            if (url.searchParams.get('source') === 'olevod') {
              return Promise.resolve({ ok: false, status });
            }
            return reply(backupDetail);
          }
          return reply({ results: [] });
        }) as unknown as typeof fetch;

        const params = setupHook([broken, backup], {
          optimizationEnabled: false,
        });

        await waitFor(() =>
          expect(params.setDetail).toHaveBeenCalledWith(backupDetail),
        );
        expect(params.setError).not.toHaveBeenCalled();
        if (status === 404) expect(consoleError).not.toHaveBeenCalled();
        expect(reportSourcePlayOutcome).toHaveBeenCalledTimes(1);
        expect(reportSourcePlayOutcome).toHaveBeenCalledWith('olevod', false, {
          failure: { stage: 'detail', kind },
        });
        expect(readSourceWorkFailures()).toContain(
          sourceWorkFailureKey(broken.source, broken.id),
        );
        expect(params.playbackIntentRef.current.attempts).toBe(1);
        consoleError.mockRestore();
        consoleWarn.mockRestore();
      },
    );

    it.each([404, 504])(
      '固定源详情返回 %s 时仅临时失败可回退搜索结果中的旧懒地址剧集',
      async (status) => {
        const original = createSource('stale', 'icetv-lazy://test/stale/0');
        const backup = createSource('backup');
        global.fetch = jest.fn((input) => {
          const url = new URL(String(input), window.location.origin);
          if (url.pathname === '/api/playrecords') return reply({});
          if (url.pathname === '/api/detail') {
            return Promise.resolve({ ok: false, status });
          }
          if (url.pathname === '/api/search/ws') {
            return searchSseReply({ results: [original, backup] });
          }
          return reply({});
        }) as unknown as typeof fetch;

        const params = setupHook(null, {
          currentSource: original.source,
          currentId: original.id,
          needPreferRef: { current: false },
          optimizationEnabled: false,
        });
        await waitFor(() =>
          expect(params.setDetail).toHaveBeenCalledWith(
            status === 404 ? backup : original,
          ),
        );
        expect(params.setDetail).toHaveBeenCalledTimes(1);
        if (status === 404) {
          expect(reportSourcePlayOutcome).toHaveBeenCalledWith('stale', false, {
            failure: { stage: 'detail', kind: 'notFound' },
          });
          expect(params.playbackIntentRef.current.attempts).toBe(1);
        } else {
          expect(reportSourcePlayOutcome).not.toHaveBeenCalled();
          expect(params.playbackIntentRef.current.attempts).toBe(0);
        }
      },
    );

    it('多候选连续详情失败达到换源上限后立即报错，不放行空剧集', async () => {
      const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const consoleWarn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const sources = ['s1', 's2', 's3', 's4', 's5'].map(
        createEmptyEpisodesSource,
      );

      global.fetch = jest.fn((input) => {
        const url = new URL(String(input), window.location.origin);
        if (url.pathname === '/api/playrecords') return reply({});
        if (url.pathname === '/api/detail') {
          return reply({ error: '获取视频详情失败' }, false);
        }
        return reply({ results: [] });
      }) as unknown as typeof fetch;

      const params = setupHook(sources, { optimizationEnabled: false });

      await waitFor(() =>
        expect(params.setError).toHaveBeenCalledWith('当前源加载失败'),
      );
      expect(params.setLoading).toHaveBeenCalledWith(false);
      expect(params.setDetail).not.toHaveBeenCalled();
      expect(apiRequests('/api/detail')).toHaveLength(4);
      expect(params.playbackIntentRef.current.attempts).toBe(3);
      expect(reportSourcePlayOutcome).toHaveBeenCalledTimes(4);
      consoleError.mockRestore();
      consoleWarn.mockRestore();
    });

    it('关闭自动换源时首选源详情失败不切换其他源，立即报当前源加载失败', async () => {
      const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'false');
      const broken = createEmptyEpisodesSource('olevod');
      const backup = createSeries('backup', 2);

      global.fetch = jest.fn((input) => {
        const url = new URL(String(input), window.location.origin);
        if (url.pathname === '/api/playrecords') return reply({});
        if (url.pathname === '/api/detail') {
          return reply({ error: '获取视频详情失败' }, false);
        }
        return reply({ results: [] });
      }) as unknown as typeof fetch;

      const params = setupHook([broken, backup], {
        optimizationEnabled: false,
      });

      await waitFor(() =>
        expect(params.setError).toHaveBeenCalledWith('当前源加载失败'),
      );
      expect(params.setLoading).toHaveBeenCalledWith(false);
      expect(params.setDetail).not.toHaveBeenCalled();
      expect(reportSourcePlayOutcome).toHaveBeenCalledWith('olevod', false, {
        failure: { stage: 'detail', kind: 'serverError' },
      });
      expect(params.playbackIntentRef.current.attempts).toBe(0);
      consoleError.mockRestore();
    });

    it('固定单源聚合条目详情失败时立即报当前源加载失败，不放行空剧集', async () => {
      const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const broken = createEmptyEpisodesSource('olevod');

      global.fetch = jest.fn((input) => {
        const url = new URL(String(input), window.location.origin);
        if (url.pathname === '/api/playrecords') return reply({});
        if (url.pathname === '/api/detail') {
          return reply({ error: '获取视频详情失败' }, false);
        }
        return reply({ results: [] });
      }) as unknown as typeof fetch;

      const params = setupHook([broken], {
        currentSource: broken.source,
        currentId: broken.id,
        needPreferRef: { current: false },
        optimizationEnabled: false,
      });

      await waitFor(() =>
        expect(params.setError).toHaveBeenCalledWith('当前源加载失败'),
      );
      expect(params.setLoading).toHaveBeenCalledWith(false);
      expect(params.setDetail).not.toHaveBeenCalled();
      expect(reportSourcePlayOutcome).toHaveBeenCalledTimes(1);
      expect(reportSourcePlayOutcome).toHaveBeenCalledWith('olevod', false, {
        failure: { stage: 'detail', kind: 'serverError' },
      });
      consoleError.mockRestore();
    });

    it('短地址直链原源详情失败且无记录时上报源健康失败并立即报未找到', async () => {
      const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      global.fetch = jest.fn((input) =>
        String(input).startsWith('/api/playrecords')
          ? reply({})
          : reply({ error: '获取视频详情失败' }, false),
      ) as unknown as typeof fetch;

      const params = setupHook(null, {
        ...shortUrlEntry(),
        currentSource: 'olevod',
        currentId: '46008',
      });

      await waitFor(() =>
        expect(params.setError).toHaveBeenCalledWith('未找到匹配结果'),
      );
      expect(params.setLoading).toHaveBeenCalledWith(false);
      expect(reportSourcePlayOutcome).toHaveBeenCalledWith('olevod', false, {
        failure: { stage: 'detail', kind: 'serverError' },
      });
      expect(readSourceWorkFailures()).toContain(
        sourceWorkFailureKey('olevod', '46008'),
      );
      consoleError.mockRestore();
    });

    it.each([429, 503])(
      '详情返回资源限流 %s 时不记源失败、不换源，直接提示稍后重试',
      async (status) => {
        const broken = createEmptyEpisodesSource('olevod');
        const backup = createSeries('backup', 2);

        global.fetch = jest.fn((input) => {
          const url = new URL(String(input), window.location.origin);
          if (url.pathname === '/api/playrecords') return reply({});
          if (url.pathname === '/api/detail') {
            return Promise.resolve({
              ok: false,
              status,
              headers: {
                get: (name: string) =>
                  name === 'x-icetv-resource-limited' ? '1' : null,
              },
              json: async () => ({ error: '服务器繁忙' }),
            });
          }
          return reply({ results: [] });
        }) as unknown as typeof fetch;

        const params = setupHook([broken, backup], {
          optimizationEnabled: false,
        });

        await waitFor(() =>
          expect(params.setError).toHaveBeenCalledWith(
            '本站资源暂时受限，请稍后重试',
          ),
        );
        expect(params.setLoading).toHaveBeenCalledWith(false);
        expect(params.setDetail).not.toHaveBeenCalled();
        expect(reportSourcePlayOutcome).not.toHaveBeenCalled();
        expect(readSourceWorkFailures().size).toBe(0);
      },
    );
  });
});

describe('流式增量搜索与提前决策', () => {
  afterEach(() => {
    document.cookie = 'auth_meta=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  async function flushMicrotasks() {
    for (let i = 0; i < 25; i += 1) {
      await Promise.resolve();
    }
  }

  function trackAvailableSources(params: UsePlayInitParams) {
    let current: SearchResult[] = [];
    (params.setAvailableSources as jest.Mock).mockImplementation((update) => {
      current = typeof update === 'function' ? update(current) : update;
    });
    return () => current;
  }

  it('标题入口首个匹配到达后留 1500ms 收集更多候选，期满即决策；迟到候选只补充列表且不改已选源', async () => {
    const fast = createSource('fast');
    const mid = createSource('mid');
    const late = createSource('late');
    let stream!: ReturnType<typeof createControlledSseStream>;
    global.fetch = jest.fn((input, init) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === '/api/search/ws') {
        stream = createControlledSseStream(init?.signal ?? undefined);
        return Promise.resolve(stream.response);
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    }) as unknown as typeof fetch;

    const params = setupHook(null, { optimizationEnabled: false });
    const getSources = trackAvailableSources(params);
    await act(async () => {
      await flushMicrotasks();
    });

    // start 顺序：late 排最前，其次 mid、fast；但到达顺序相反
    await act(async () => {
      stream.push({
        type: 'start',
        totalSources: 3,
        sources: ['late', 'mid', 'fast'],
      });
      stream.push({
        type: 'source_result',
        source: 'fast',
        results: [fast],
      });
      await flushMicrotasks();
    });

    // 首批立即写入列表，但未满 1500ms 不决策
    expect(getSources().map((s) => s.source)).toEqual(['fast']);
    expect(params.setDetail).not.toHaveBeenCalled();

    // 500ms 后 mid 到达（仍在 1500ms 窗口内），且同档排序中 mid 在 fast 之前
    await act(async () => {
      jest.advanceTimersByTime(500);
      stream.push({
        type: 'source_result',
        source: 'mid',
        results: [mid],
      });
      await flushMicrotasks();
    });
    // 合并节流：尚未到 200ms 节流期
    expect(getSources().map((s) => s.source)).toEqual(['fast']);

    await act(async () => {
      jest.advanceTimersByTime(200);
      await flushMicrotasks();
    });
    expect(getSources().map((s) => s.source)).toEqual(['mid', 'fast']);
    expect(params.setDetail).not.toHaveBeenCalled();

    // 满 1500ms（再推进 800ms）进入决策：同档按服务端顺序选 mid，而非先到的 fast
    await act(async () => {
      jest.advanceTimersByTime(800);
      await flushMicrotasks();
    });
    expect(params.setDetail).toHaveBeenCalledTimes(1);
    expect(params.setDetail).toHaveBeenCalledWith(mid);
    expect(params.setCurrentSource).toHaveBeenCalledWith('mid');
    // 搜索尚未结束，sourceSearchLoading 仍为 true
    expect(params.setSourceSearchLoading).toHaveBeenLastCalledWith(true);

    // 决策后迟到的 late 到达并完成搜索：补充进 availableSources 且排在最前，但不改已选源
    await act(async () => {
      stream.push({
        type: 'source_result',
        source: 'late',
        results: [late],
      });
      stream.push({
        type: 'complete',
        totalResults: 3,
        completedSources: 3,
      });
      stream.close();
      await flushMicrotasks();
    });
    expect(getSources().map((s) => s.source)).toEqual(['late', 'mid', 'fast']);
    expect(params.setDetail).toHaveBeenCalledTimes(1);
    expect(params.setCurrentSource).toHaveBeenCalledTimes(1);
    expect(params.setSourceSearchLoading).toHaveBeenLastCalledWith(false);
  });

  it('快照后台核对晚于搜索完成时保留服务端源序和新详情', async () => {
    const first = createSource('first');
    const original = createSource('snapshot');
    const fresh = createSeries('snapshot', 2);
    saveDetailSnapshot(original.source, original.id, original);
    let finish!: (detail: SearchResult) => void;
    installFetch(
      {},
      {},
      {
        '/api/detail': new Promise<SearchResult>((resolve) => {
          finish = resolve;
        }),
        '/api/search': Promise.resolve({ results: [first, original] }),
      },
    );
    const params = setupHook(null, {
      currentSource: original.source,
      currentId: original.id,
      needPreferRef: { current: false },
    });
    const getSources = trackAvailableSources(params);
    await act(flushMicrotasks);
    expect(params.setSourceSearchLoading).toHaveBeenLastCalledWith(false);
    await act(async () => {
      finish(fresh);
      await flushMicrotasks();
    });
    expect(getSources()).toEqual([first, fresh]);
  });

  it('决策后拉取完整详情改用合并写入，不丢弃期间迟到的候选', async () => {
    const emptyFast: SearchResult = {
      ...createSource('fast'),
      episodes: [],
      episodes_titles: [],
    };
    const fastDetail = createSeries('fast', 2);
    const late = createSource('late');
    let stream!: ReturnType<typeof createControlledSseStream>;
    let resolveDetail!: (value: SearchResult) => void;

    global.fetch = jest.fn((input, init) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === '/api/search/ws') {
        stream = createControlledSseStream(init?.signal ?? undefined);
        return Promise.resolve(stream.response);
      }
      if (url.pathname === '/api/detail') {
        return new Promise((resolve) => {
          resolveDetail = (detail) =>
            resolve({ ok: true, status: 200, json: async () => detail });
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    }) as unknown as typeof fetch;

    const params = setupHook(null, { optimizationEnabled: false });
    const getSources = trackAvailableSources(params);
    await act(async () => {
      await flushMicrotasks();
    });

    await act(async () => {
      stream.push({
        type: 'start',
        totalSources: 2,
        sources: ['fast', 'late'],
      });
      stream.push({
        type: 'source_result',
        source: 'fast',
        results: [emptyFast],
      });
      await flushMicrotasks();
      jest.advanceTimersByTime(1_500);
      await flushMicrotasks();
    });

    // 正在等待 fast 详情时 late 到达
    await act(async () => {
      stream.push({
        type: 'source_result',
        source: 'late',
        results: [late],
      });
      stream.push({ type: 'complete', totalResults: 2, completedSources: 2 });
      stream.close();
      await flushMicrotasks();
    });
    expect(getSources().map((s) => s.source)).toEqual(['fast', 'late']);

    // fast 详情返回并合并，不能丢掉 late
    await act(async () => {
      resolveDetail(fastDetail);
      await flushMicrotasks();
    });
    expect(getSources().map((s) => s.source)).toEqual(['fast', 'late']);
    expect(getSources()[0].episodes).toHaveLength(2);
  });

  it.each(['stale', 'empty', 'title'])(
    '首批候选详情不可用（%s）时等迟到的可用源，等待不消耗换源次数',
    async (mode) => {
      const origin = createSource('broken');
      const backup = createSeries('backup', 3);
      const records = createPlayRecords(backup, 2);
      signIn();
      const stream = createControlledSseStream();
      global.fetch = jest.fn((input) => {
        const url = new URL(String(input), window.location.origin);
        if (url.pathname === '/api/detail') {
          return Promise.resolve({ ok: false, status: 404 });
        }
        if (url.pathname === '/api/search/ws')
          return Promise.resolve(stream.response);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () =>
            url.searchParams
              .getAll('keys')
              .includes(generateStorageKey(backup.source, backup.id))
              ? records
              : {},
        });
      }) as unknown as typeof fetch;
      const params = setupHook(null, {
        optimizationEnabled: false,
        ...(mode === 'title'
          ? {}
          : {
              currentSource: origin.source,
              currentId: origin.id,
              needPreferRef: { current: false },
            }),
      });
      await act(async () => {
        await flushMicrotasks();
        stream.push({ type: 'start', sources: ['broken', 'backup', 'slow'] });
        stream.push({
          type: 'source_result',
          source: 'broken',
          results: [
            mode === 'stale'
              ? origin
              : { ...origin, episodes: [], episodes_titles: [] },
          ],
        });
        await flushMicrotasks();
        jest.advanceTimersByTime(1_500);
        await flushMicrotasks();
      });
      expect(params.setError).not.toHaveBeenCalled();
      expect(params.playbackIntentRef.current.attempts).toBe(0);
      await act(async () => {
        stream.push({
          type: 'source_result',
          source: 'backup',
          results: [backup],
        });
        await flushMicrotasks();
      });
      expect(params.setDetail).toHaveBeenCalledWith(backup);
      expect(params.playbackIntentRef.current.attempts).toBe(1);
      expect(reportSourcePlayOutcome).toHaveBeenCalledTimes(1);
      expect(params.setSourceSearchLoading).toHaveBeenLastCalledWith(true);
      await expect(
        params.historyRestoreGateRef.current.playRecords,
      ).resolves.toEqual(records);
      stream.close();
    },
  );

  it('指定源详情失败时，快源先到不提前误换源，等到原源结果返回后使用原源', async () => {
    const original = createSource('origin');
    const backup = createSource('backup');
    let stream!: ReturnType<typeof createControlledSseStream>;
    global.fetch = jest.fn((input, init) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === '/api/detail') {
        return Promise.resolve({ ok: false, status: 504 });
      }
      if (url.pathname === '/api/search/ws') {
        stream = createControlledSseStream(init?.signal ?? undefined);
        return Promise.resolve(stream.response);
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    }) as unknown as typeof fetch;

    const notice = jest.fn();
    const params = setupHook(null, {
      currentSource: original.source,
      currentId: original.id,
      needPreferRef: { current: false },
      optimizationEnabled: false,
      onSourceUnavailable: notice,
    });
    await act(async () => {
      await flushMicrotasks();
    });

    // 快源先到并经过 3000ms（超过 1500ms），但原源尚未返回事件，禁止提前换源
    await act(async () => {
      stream.push({
        type: 'start',
        totalSources: 2,
        sources: ['backup', 'origin'],
      });
      stream.push({
        type: 'source_result',
        source: 'backup',
        results: [backup],
      });
      await flushMicrotasks();
      jest.advanceTimersByTime(3_000);
      await flushMicrotasks();
    });
    expect(params.setDetail).not.toHaveBeenCalled();

    // 原源返回自身结果后立即采用原源起播，不触发原源不可用提示
    await act(async () => {
      stream.push({
        type: 'source_result',
        source: 'origin',
        results: [original],
      });
      await flushMicrotasks();
    });
    expect(params.setDetail).toHaveBeenCalledWith(original);
    expect(notice).not.toHaveBeenCalled();
  });

  it('指定源详情失败时，收到原源失败事件后才切换到备选源', async () => {
    const backup = createSource('backup');
    let stream!: ReturnType<typeof createControlledSseStream>;
    global.fetch = jest.fn((input, init) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === '/api/detail') {
        return Promise.resolve({ ok: false, status: 504 });
      }
      if (url.pathname === '/api/search/ws') {
        stream = createControlledSseStream(init?.signal ?? undefined);
        return Promise.resolve(stream.response);
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    }) as unknown as typeof fetch;

    const notice = jest.fn();
    const params = setupHook(null, {
      currentSource: 'origin',
      currentId: 'origin-id',
      needPreferRef: { current: false },
      optimizationEnabled: false,
      onSourceUnavailable: notice,
    });
    await act(async () => {
      await flushMicrotasks();
    });

    await act(async () => {
      stream.push({
        type: 'start',
        totalSources: 3,
        sources: ['backup', 'origin', 'slow'],
      });
      stream.push({
        type: 'source_result',
        source: 'backup',
        results: [backup],
      });
      await flushMicrotasks();
      jest.advanceTimersByTime(2_000);
      await flushMicrotasks();
    });
    expect(params.setDetail).not.toHaveBeenCalled();

    await act(async () => {
      stream.push({ type: 'source_error', source: 'origin' });
      await flushMicrotasks();
    });
    expect(params.setDetail).toHaveBeenCalledWith(backup);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(params.setSourceSearchLoading).toHaveBeenLastCalledWith(true);
  });

  it('连接未收到 complete 断流：有匹配结果保留并按结束处理，无结果按搜索失败处理', async () => {
    const fast = createSource('fast');
    let stream!: ReturnType<typeof createControlledSseStream>;
    global.fetch = jest.fn((input, init) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === '/api/search/ws') {
        stream = createControlledSseStream(init?.signal ?? undefined);
        return Promise.resolve(stream.response);
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    }) as unknown as typeof fetch;

    // 情况 1：已有结果时断流
    const withResults = setupHook(null, { optimizationEnabled: false });
    await act(async () => {
      await flushMicrotasks();
      stream.push({
        type: 'start',
        totalSources: 2,
        sources: ['fast', 'slow'],
      });
      stream.push({ type: 'source_result', source: 'fast', results: [fast] });
      stream.close();
      await flushMicrotasks();
    });
    expect(withResults.setDetail).toHaveBeenCalledWith(fast);
    expect(withResults.setError).not.toHaveBeenCalled();
    expect(withResults.setSourceSearchError).not.toHaveBeenCalledWith(
      '播放源搜索失败',
    );
    expect(withResults.setSourceSearchLoading).toHaveBeenLastCalledWith(false);

    cleanup();

    // 情况 2：无结果时断流
    const withoutResults = setupHook(null, { optimizationEnabled: false });
    await act(async () => {
      await flushMicrotasks();
      stream.push({
        type: 'start',
        totalSources: 2,
        sources: ['fast', 'slow'],
      });
      stream.error(new TypeError('stream dropped'));
      await flushMicrotasks();
    });
    expect(withoutResults.setDetail).not.toHaveBeenCalled();
    expect(withoutResults.setError).toHaveBeenCalledWith('播放源搜索失败');
    expect(withoutResults.setSourceSearchLoading).toHaveBeenLastCalledWith(
      false,
    );
  });
});
