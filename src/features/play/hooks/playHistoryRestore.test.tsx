import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type Artplayer from 'artplayer';
import { useEffect, useRef, useState } from 'react';

import { usePlayInit } from '@/features/play/hooks/usePlayInit';
import {
  type HistoryRestoreGate,
  usePlayProgress,
} from '@/features/play/hooks/usePlayProgress';
import { saveDetailSnapshot } from '@/features/play/lib/detailSnapshot';
import type { ResumeMode } from '@/features/play/lib/resumePlayback';
import { createVodPlaybackIntent } from '@/features/play/lib/vodPlaybackIntent';
import { generateStorageKey } from '@/lib/db.client';
import { savePlayIntent } from '@/lib/play-intent';
import { getPlayRecordResumeGroup } from '@/lib/play-records';
import type { EpisodeGroup, PlayRecord, SearchResult } from '@/lib/types';
import { clearPlaybackWarmups } from '@/lib/video-prefetch';

jest.mock('@/features/play/lib/vodProbe', () => ({
  probeVodEpisodeUrl: jest.fn(),
}));

jest.mock('@/lib/player-runtime', () => ({
  prefetchM3U8: jest.fn(),
}));

const TITLE = '碧蓝之海 第三季';
const SOURCE = 'src';
const VIDEO_ID = 'vid';

function episodeUrl(groupIndex: number, episode: number) {
  return `https://src.example/${groupIndex}-${episode}.m3u8`;
}

function createDetail(groupCounts: number[], labels?: string[]): SearchResult {
  const episodes = groupCounts.flatMap((count, groupIndex) =>
    Array.from({ length: count }, (_, index) =>
      episodeUrl(groupIndex, index + 1),
    ),
  );
  const episodeGroups: EpisodeGroup[] | undefined = labels
    ? labels.map((label, index) => ({ label, count: groupCounts[index] }))
    : undefined;
  return {
    id: VIDEO_ID,
    title: TITLE,
    poster: '',
    episodes,
    episodes_titles: episodes.map((_, index) => `${index + 1}`),
    source: SOURCE,
    source_name: '测试源',
    year: '2026',
    episode_groups: episodeGroups,
  };
}

function createSeasons(counts: number[]): SearchResult {
  return {
    ...createDetail(
      counts,
      ['第一季', '第二季', '第三季'].slice(0, counts.length),
    ),
    episode_group_kind: 'seasons',
    episodes_titles: counts.flatMap((count) =>
      Array.from({ length: count }, (_, i) => String(i + 1)),
    ),
  };
}

function createRecord(fields: Partial<PlayRecord>): PlayRecord {
  return {
    title: TITLE,
    source_name: '测试源',
    year: '2026',
    cover: '',
    index: 1,
    total_episodes: 1,
    play_time: 600,
    total_time: 1440,
    save_time: Date.now(),
    ...fields,
  };
}

function signIn() {
  document.cookie = `auth_meta=${encodeURIComponent(
    JSON.stringify({ username: 'tester' }),
  )}`;
}

function installFetch(
  detailResponse: Promise<SearchResult>,
  records: Record<string, PlayRecord> | Promise<Record<string, PlayRecord>>,
) {
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    const url = new URL(String(input), window.location.origin);
    const respond = (body: unknown) => ({
      ok: true,
      status: 200,
      json: async () => body,
    });
    if (url.pathname === '/api/detail') return detailResponse.then(respond);
    if (url.pathname === '/api/search/ws') {
      const sse = [
        { type: 'start', totalSources: 0, sources: [] },
        { type: 'complete', totalResults: 0, completedSources: 0 },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join('');
      return Promise.resolve({
        ok: true,
        status: 200,
        body: null,
        text: async () => sse,
      });
    }
    if (url.pathname === '/api/playrecords') {
      return Promise.resolve(records).then(respond);
    }
    return Promise.reject(new Error(`unexpected request: ${url.pathname}`));
  }) as unknown as typeof fetch;
}

// 按 usePlayPageState 的方式持有状态并在提交后同步 ref，把初始化与历史恢复接在一起
function usePlayPageHarness(autoNext = true) {
  const [currentSource, setCurrentSource] = useState(SOURCE);
  const [currentId, setCurrentId] = useState(VIDEO_ID);
  const [detail, setDetail] = useState<SearchResult | null>(null);
  const [currentEpisodeIndex, setCurrentEpisodeIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const artPlayerRef = useRef<Artplayer | null>(null);
  const stableCurrentTimeRef = useRef(0);
  const resumeTimeRef = useRef<number | null>(null);
  const playbackRequestModeRef = useRef('initial');
  const playbackIntentRef = useRef(createVodPlaybackIntent());
  const clearTargetEpisodeProgressRef = useRef(false);
  const [noop] = useState(() => jest.fn());

  const currentSourceRef = useRef(currentSource);
  const currentIdRef = useRef(currentId);
  const detailRef = useRef(detail);
  const currentEpisodeIndexRef = useRef(currentEpisodeIndex);
  const videoTitleRef = useRef(TITLE);
  const videoYearRef = useRef('2026');
  const historyRestoreGateRef = useRef<HistoryRestoreGate>({
    playRecords: null,
    settledKey: '',
    listeners: new Set(),
  });

  useEffect(() => {
    currentSourceRef.current = currentSource;
    currentIdRef.current = currentId;
    detailRef.current = detail;
    currentEpisodeIndexRef.current = currentEpisodeIndex;
  }, [currentSource, currentId, detail, currentEpisodeIndex]);

  usePlayInit({
    playbackIntentRef,
    currentSource,
    currentId,
    currentSourceRef,
    currentIdRef,
    playbackStartedSourceRef: useRef(null),
    videoTitle: TITLE,
    searchTitle: TITLE,
    searchType: '',
    needPreferRef: useRef(false),
    videoTitleRef,
    videoYearRef,
    currentEpisodeIndex,
    optimizationEnabled: true,
    historyRestoreGateRef,
    setLoading,
    setLoadingStage: noop,
    setLoadingMessage: noop,
    setError: noop,
    setDetail,
    setCurrentSource,
    setCurrentId,
    setVideoTitle: noop,
    setVideoYear: noop,
    setVideoCover: noop,
    setVideoDoubanId: noop,
    setCurrentEpisodeIndex,
    setNeedPrefer: noop,
    setAvailableSources: noop,
    setSourceSearchLoading: noop,
    setSourceSearchError: noop,
    setPrecomputedVideoInfo: noop,
    setSourceRecommendation: noop,
  });

  const progress = usePlayProgress({
    autoPlayNextEnabledRef: useRef(autoNext),
    artPlayerRef,
    currentSourceRef,
    currentIdRef,
    videoTitleRef,
    detailRef,
    currentEpisodeIndexRef,
    resumeTimeRef,
    resumeModeRef: useRef<ResumeMode>(null),
    allowAutoResumeRef: useRef(true),
    stableCurrentTimeRef,
    clearTargetEpisodeProgressRef,
    saveStateRef: useRef({
      inFlight: false,
      pending: new Map(),
      lastSavedFingerprint: null,
    }),
    lastSaveTimeRef: useRef(0),
    saveIntervalRef: useRef(null),
    wakeLockRef: useRef(null),
    historyRestoreGateRef,
    searchTitle: TITLE,
    currentSource,
    currentId,
    currentEpisodeIndex,
    detail,
    setCurrentEpisodeIndex,
    cleanupPlayer: noop,
  });

  return {
    detail,
    currentEpisodeIndex,
    loading,
    progress,
    clearTargetEpisodeProgressRef,
    artPlayerRef,
    stableCurrentTimeRef,
    resumeTimeRef,
    playbackRequestModeRef,
    historyRestoreGateRef,
    setCurrentEpisodeIndex,
  };
}

describe('晚到历史记录决策', () => {
  for (const autoNext of [false, true]) {
    for (const finished of [false, true]) {
      for (const sameEpisode of [false, true]) {
        it(`连播 ${autoNext} / 看完 ${finished} / 同集 ${sameEpisode}`, async () => {
          let resolveRecords!: (records: Record<string, PlayRecord>) => void;
          installFetch(
            Promise.resolve(createDetail([4])),
            new Promise((resolve) => {
              resolveRecords = resolve;
            }),
          );
          const { result } = renderHook(() => usePlayPageHarness(autoNext));
          await waitFor(() => expect(result.current.loading).toBe(false), {
            timeout: 3000,
          });
          const player = {
            currentTime: 3,
            duration: 1440,
            pause: jest.fn(),
            notice: { show: '' },
          };
          result.current.artPlayerRef.current = player as unknown as Artplayer;
          const targetIndex = sameEpisode ? 0 : 1;
          const time = finished ? 1438 : 600;
          await act(async () => {
            resolveRecords({
              [generateStorageKey(SOURCE, VIDEO_ID)]: createRecord({
                index: targetIndex + 1,
                total_episodes: 4,
                play_time: time,
                episode_progress: [
                  {
                    k: `n:${targetIndex + 2}`,
                    t: 300,
                    d: 1440,
                    at: Date.now(),
                  },
                ],
              }),
            });
          });
          const advance = finished && autoNext;
          expect(result.current.currentEpisodeIndex).toBe(
            targetIndex + (advance ? 1 : 0),
          );
          expect(result.current.progress.startStateRef.current.parked).toBe(
            finished && !autoNext,
          );
          if (sameEpisode && !advance) {
            expect(player.currentTime).toBe(time);
            expect(player.pause).toHaveBeenCalledTimes(finished ? 1 : 0);
          } else {
            expect(result.current.resumeTimeRef.current).toBe(
              advance ? 300 : time,
            );
            expect(result.current.clearTargetEpisodeProgressRef.current).toBe(
              true,
            );
          }
        });
      }
    }
  }
});

const originalFetch = global.fetch;

beforeEach(() => {
  clearPlaybackWarmups();
  localStorage.clear();
  sessionStorage.clear();
  signIn();
  window.history.replaceState(
    {},
    '',
    `/play?source=${SOURCE}&id=${VIDEO_ID}&title=${encodeURIComponent(TITLE)}`,
  );
});

afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});

describe('起播恢复决策', () => {
  async function setup({
    autoNext = true,
    knownCount = 7,
    count = 7,
    index = 6,
    duration = 1440,
    nextTime = 0,
  }: {
    autoNext?: boolean;
    knownCount?: number;
    count?: number;
    index?: number;
    duration?: number;
    nextTime?: number;
  } = {}) {
    saveDetailSnapshot(SOURCE, VIDEO_ID, createDetail([count]));
    savePlayIntent({
      source: SOURCE,
      id: VIDEO_ID,
      episodeIndex: index,
      resumeTime: 1438,
      recordDuration: duration,
      knownEpisodeCount: knownCount,
    });
    let resolveDetail!: (detail: SearchResult) => void;
    installFetch(
      new Promise((resolve) => {
        resolveDetail = resolve;
      }),
      {
        [generateStorageKey(SOURCE, VIDEO_ID)]: createRecord({
          episode_progress: nextTime
            ? [{ k: 'n:8', t: nextTime, d: 1440, at: Date.now() }]
            : [],
        }),
      },
    );
    const hook = renderHook(() => usePlayPageHarness(autoNext));
    await waitFor(() => expect(hook.result.current.detail).not.toBeNull());
    return {
      ...hook,
      refresh: async (count: number) => {
        await act(async () => resolveDetail(createDetail([count])));
      },
    };
  }

  it('自动连播开启且已有下一集时，在媒体加载前决定下一集', async () => {
    const { result } = await setup({ count: 8, knownCount: 8 });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.currentEpisodeIndex).toBe(7);
    expect(result.current.resumeTimeRef.current).toBe(0);
  });

  it('季末恢复先读下一季首集的独立进度，详情刷新尚未返回也能起播', async () => {
    saveDetailSnapshot(SOURCE, VIDEO_ID, createSeasons([2, 2]));
    savePlayIntent({
      source: SOURCE,
      id: VIDEO_ID,
      episodeIndex: 1,
      groupLabel: '第一季',
      groupIndex: 2,
      groupTotal: 2,
      resumeTime: 1438,
      recordDuration: 1440,
      knownEpisodeCount: 2,
    });
    installFetch(new Promise(() => {}), {
      [generateStorageKey(SOURCE, VIDEO_ID)]: createRecord({
        episode_progress: [
          { k: 'g:第一季|n:1', t: 120, d: 1440, at: Date.now() },
          { k: 'g:第二季|n:1', t: 300, d: 1440, at: Date.now() },
        ],
      }),
    });
    const { result } = renderHook(() => usePlayPageHarness(true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.currentEpisodeIndex).toBe(2);
    expect(result.current.resumeTimeRef.current).toBe(300);
  });

  it('记录已知本季 3 集时等详情补齐第 3 集，优先于下一季首集', async () => {
    saveDetailSnapshot(SOURCE, VIDEO_ID, createSeasons([2, 2]));
    let resolveDetail!: (detail: SearchResult) => void;
    installFetch(
      new Promise((resolve) => {
        resolveDetail = resolve;
      }),
      {
        [generateStorageKey(SOURCE, VIDEO_ID)]: createRecord({
          index: 2,
          group_label: '第一季',
          group_index: 2,
          group_total: 3,
          total_episodes: 5,
          play_time: 1438,
          episode_progress: [
            { k: 'g:第一季|n:3', t: 120, d: 1440, at: Date.now() },
            { k: 'g:第二季|n:1', t: 300, d: 1440, at: Date.now() },
          ],
        }),
      },
    );
    const { result } = renderHook(() => usePlayPageHarness());
    await waitFor(() => expect(result.current.detail).not.toBeNull());
    expect(result.current.loading).toBe(true);
    await act(async () => resolveDetail(createSeasons([3, 2])));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.currentEpisodeIndex).toBe(2);
    expect(result.current.resumeTimeRef.current).toBe(120);
  });

  it.each([
    ['跨季推进', 3, 5, 300, false],
    ['同季推进', 2, 4, 240, false],
    ['本季新增下一集', 1, 2, 120, false],
    ['跨季推进且详情尚未渲染', 3, 5, 300, true],
  ] as const)(
    '等待进度时详情先返回：%s 按新集身份起播',
    async (_, index, expectedIndex, time, sameBatch) => {
      const snapshot = createSeasons([2, 2, 2]);
      saveDetailSnapshot(SOURCE, VIDEO_ID, snapshot);
      savePlayIntent({
        source: SOURCE,
        id: VIDEO_ID,
        episodeIndex: index,
        groupLabel: snapshot.episode_groups?.[Math.floor(index / 2)].label,
        groupIndex: (index % 2) + 1,
        groupTotal: 2,
        resumeTime: 1438,
        recordDuration: 1440,
        knownEpisodeCount: 2,
      });
      let resolveDetail!: (detail: SearchResult) => void;
      let resolveRecords!: (records: Record<string, PlayRecord>) => void;
      installFetch(
        new Promise((resolve) => {
          resolveDetail = resolve;
        }),
        new Promise((resolve) => {
          resolveRecords = resolve;
        }),
      );
      const { result } = renderHook(() => usePlayPageHarness());
      await waitFor(() =>
        expect(
          (global.fetch as jest.Mock).mock.calls.some(([url]) =>
            String(url).includes('/api/playrecords'),
          ),
        ).toBe(true),
      );
      const refresh = async () => {
        resolveDetail(createSeasons([3, 2, 2]));
        await result.current.historyRestoreGateRef.current.detailRefresh
          ?.promise;
      };
      if (!sameBatch) {
        await act(refresh);
        expect(result.current.detail?.episodes).toHaveLength(7);
      }
      expect(result.current.loading).toBe(true);
      await act(async () => {
        if (sameBatch) await refresh();
        resolveRecords({
          [generateStorageKey(SOURCE, VIDEO_ID)]: createRecord({
            episode_progress: [
              { k: 'g:第一季|n:3', t: 120, d: 1440, at: Date.now() },
              { k: 'g:第二季|n:1', t: 180, d: 1440, at: Date.now() },
              { k: 'g:第二季|n:2', t: 240, d: 1440, at: Date.now() },
              { k: 'g:第三季|n:1', t: 300, d: 1440, at: Date.now() },
            ],
          }),
        });
      });
      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current.currentEpisodeIndex).toBe(expectedIndex);
      expect(result.current.resumeTimeRef.current).toBe(time);
    },
  );

  it('详情过期时保持加载，刷新后再从下一集起播', async () => {
    const { result, refresh } = await setup({ knownCount: 28 });
    expect(result.current.loading).toBe(true);
    await refresh(28);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.currentEpisodeIndex).toBe(7);
  });

  it.each([
    [300, 300],
    [1438, 0],
  ])('自动推进采用下一集进度 %s → %s', async (nextTime, expected) => {
    const { result } = await setup({
      count: 8,
      knownCount: 8,
      nextTime,
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.currentEpisodeIndex).toBe(7);
    expect(result.current.resumeTimeRef.current).toBe(expected);
  });

  it('记录缺时长时由实际时长兜底，仍经过同一起播决策', async () => {
    const { result } = await setup({ autoNext: false, duration: 0 });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(
      result.current.progress.startStateRef.current.pendingDuration,
    ).not.toBeNull();
    await act(async () => {
      result.current.progress.resolveStartDuration(1440);
    });
    expect(result.current.progress.startStateRef.current.parked).toBe(true);
    expect(result.current.resumeTimeRef.current).toBe(1438);
  });

  it('过期详情等待超时后停住，迟到详情不再自动跳集', async () => {
    jest.useFakeTimers();
    try {
      const { result, refresh } = await setup({ knownCount: 28 });
      await act(async () => {
        jest.advanceTimersByTime(5100);
      });
      expect(result.current.loading).toBe(false);
      expect(result.current.progress.startStateRef.current.parked).toBe(true);
      await refresh(28);
      expect(result.current.currentEpisodeIndex).toBe(6);
      expect(result.current.progress.startStateRef.current.parked).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('关闭连播时停在结尾，不写进度与 checkpoint；迟到详情只保留选择机会', async () => {
    const { result, refresh } = await setup({
      autoNext: false,
      knownCount: 28,
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.progress.startStateRef.current.parked).toBe(true);
    expect(result.current.resumeTimeRef.current).toBe(1438);
    result.current.artPlayerRef.current = {
      currentTime: 1438,
      duration: 1440,
    } as Artplayer;
    result.current.stableCurrentTimeRef.current = 1438;
    result.current.clearTargetEpisodeProgressRef.current = false;
    const before = sessionStorage.length;
    await act(async () => {
      await result.current.progress.saveCurrentPlayProgress(true);
      result.current.progress.savePlaybackCheckpoint();
    });
    expect(sessionStorage.length).toBe(before);
    expect(
      (global.fetch as jest.Mock).mock.calls.some(
        ([, options]) => options?.method === 'POST',
      ),
    ).toBe(false);
    await refresh(28);
    expect(result.current.currentEpisodeIndex).toBe(6);
    expect(result.current.progress.startStateRef.current.parked).toBe(true);
    result.current.artPlayerRef.current = null;
  });
});

// 源站从 10 集更新到 11 集：本地详情快照仍是旧集数，后台回源的新详情在历史恢复之后才到
describe.each([
  {
    kind: '普通源',
    staleDetail: createDetail([10]),
    freshDetail: createDetail([11]),
    record: createRecord({ index: 10, total_episodes: 10 }),
    expectedUrl: episodeUrl(0, 10),
  },
  {
    kind: '分组源（记录仍是 10/10）',
    staleDetail: createDetail([10, 10], ['繁中', '简中']),
    freshDetail: createDetail([11, 11], ['繁中', '简中']),
    record: createRecord({
      index: 20,
      total_episodes: 20,
      group_index: 10,
      group_total: 10,
      group_label: '简中',
    }),
    expectedUrl: episodeUrl(1, 10),
  },
  {
    kind: '分组源（记录已刷新为 10/11）',
    staleDetail: createDetail([10, 10], ['繁中', '简中']),
    freshDetail: createDetail([11, 11], ['繁中', '简中']),
    record: createRecord({
      index: 21,
      total_episodes: 22,
      group_index: 10,
      group_total: 11,
      group_label: '简中',
    }),
    expectedUrl: episodeUrl(1, 10),
  },
])('$kind 看完第 10 集后源站更新到 11 集', (scenario) => {
  async function playAndRefreshDetail(withIntent: boolean) {
    const records = {
      [generateStorageKey(SOURCE, VIDEO_ID)]: scenario.record,
    };
    saveDetailSnapshot(SOURCE, VIDEO_ID, scenario.staleDetail);
    if (withIntent) {
      // 与继续观看卡片的传参一致
      const resumeGroup = getPlayRecordResumeGroup(scenario.record);
      savePlayIntent({
        source: SOURCE,
        id: VIDEO_ID,
        episodeIndex: Math.max(0, scenario.record.index - 1),
        resumeTime: scenario.record.play_time,
        groupLabel: resumeGroup?.label,
        groupIndex: resumeGroup?.index,
        groupTotal: resumeGroup?.total,
      });
    }

    let resolveDetail!: (detail: SearchResult) => void;
    installFetch(
      new Promise((resolve) => {
        resolveDetail = resolve;
      }),
      records,
    );

    const { result } = renderHook(() => usePlayPageHarness());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const current = () =>
      result.current.detail?.episodes[result.current.currentEpisodeIndex];
    expect(current()).toBe(scenario.expectedUrl);

    await act(async () => {
      resolveDetail(scenario.freshDetail);
    });
    await waitFor(() =>
      expect(result.current.detail?.episodes).toHaveLength(
        scenario.freshDetail.episodes.length,
      ),
    );
    return current();
  }

  it('首页点击继续观看仍播第 10 集', async () => {
    await expect(playAndRefreshDetail(true)).resolves.toBe(
      scenario.expectedUrl,
    );
  });

  it('直接打开播放页按播放记录仍恢复到第 10 集', async () => {
    await expect(playAndRefreshDetail(false)).resolves.toBe(
      scenario.expectedUrl,
    );
  });
});
