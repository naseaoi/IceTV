import { act, renderHook, waitFor } from '@testing-library/react';
import type Artplayer from 'artplayer';
import { type SetStateAction, useEffect, useState } from 'react';

import type {
  PlaybackRequestMode,
  VideoQualityInfo,
} from '@/features/play/hooks/usePlayPageState';
import { useSkipConfig } from '@/features/play/hooks/useSkipConfig';
import { useSourceSwitch } from '@/features/play/hooks/useSourceSwitch';
import { AUTO_SOURCE_SWITCH_MAX_ATTEMPTS } from '@/features/play/lib/autoSourceSwitchPolicy';
import { resolveLazyEpisodeUrl } from '@/features/play/lib/lazyEpisode';
import {
  getSnapshot,
  holdBackgroundSourceProbes,
  resetProbes,
  writePlayerInfo,
} from '@/features/play/lib/sourceProbeStore';
import {
  createVodPlaybackIntent,
  reportVodPlaybackOutcome,
} from '@/features/play/lib/vodPlaybackIntent';
import { resolveVodStartupTimeouts } from '@/features/play/lib/vodSourcePlaybackPolicy';
import {
  deletePlayRecord,
  deleteSkipConfig,
  getFreshSkipConfig,
  getSkipConfig,
  saveSkipConfig,
} from '@/lib/db.client';
import {
  AUTO_SWITCH_SOURCE_STORAGE_KEY,
  readDanmakuEpisodeId,
  readDanmakuEpisodeSearchTitle,
  writeDanmakuEpisodeId,
  writeDanmakuEpisodeSearchTitle,
} from '@/lib/local-preferences';
import { readPlayReturnTo } from '@/lib/navigation-return';
import type { ManagedVideoElement } from '@/lib/player-runtime';
import {
  readSourcePlaybackStats,
  recordSourcePlaybackSuccess,
} from '@/lib/source-playback-stats';
import { reportSourcePlayOutcome } from '@/lib/source-route-stats.client';
import {
  readSourceWorkFailures,
  recordSourceWorkFailure,
  sourceWorkFailureKey,
} from '@/lib/source-work-failures';
import type { SearchResult } from '@/lib/types';

jest.mock('@/features/play/lib/sourceProbeStore', () => ({
  ...jest.requireActual('@/features/play/lib/sourceProbeStore'),
  holdBackgroundSourceProbes: jest.fn(),
}));

jest.mock('@/lib/source-route-stats.client', () => ({
  reportSourcePlayOutcome: jest.fn(),
}));

jest.mock('@/lib/db.client', () => ({
  deletePlayRecord: jest.fn(),
  deleteSkipConfig: jest.fn(),
  getFreshSkipConfig: jest.fn(),
  getSkipConfig: jest.fn(),
  saveSkipConfig: jest.fn(),
  subscribeToDataUpdates: () => () => undefined,
}));

jest.mock('@/lib/play-intent', () => ({
  savePlayIntent: jest.fn(),
}));

type MockSelectionContext = {
  proxyModes: Record<string, string>;
  healthTiers: Record<string, string>;
};
let mockSelectionContext: MockSelectionContext = {
  proxyModes: {},
  healthTiers: {},
};

jest.mock('@/features/play/lib/sourceSelectionContext', () => ({
  peekSourceSelectionContext: () => mockSelectionContext,
}));

const mockGetVodRuntimeSourceUrl = jest.fn<string | null, [HTMLVideoElement]>(
  () => null,
);

jest.mock('@/features/play/lib/vodHlsRuntime', () => ({
  getVodRuntimeSourceUrl: (video: HTMLVideoElement) =>
    mockGetVodRuntimeSourceUrl(video),
}));

type UseSourceSwitchOptions = Parameters<typeof useSourceSwitch>[0];

const THREE_EPISODES = ['第1集', '第2集', '第3集'];

function createSource(source: string, episodeTitles: string[]): SearchResult {
  return {
    id: `${source}-id`,
    title: '测试剧',
    poster: '',
    episodes: episodeTitles.map(
      (_, index) => `https://${source}.example/${index}.m3u8`,
    ),
    episodes_titles: episodeTitles,
    source,
    source_name: source.toUpperCase(),
    year: '2024',
  };
}

// 懒解析候选的剧集结构以详情为准，换源仍先等详情；用于覆盖等待详情窗口内的行为
function createLazySource(
  source: string,
  episodeTitles: string[],
): SearchResult {
  return {
    ...createSource(source, episodeTitles),
    episodes: episodeTitles.map(
      (_, index) => `icetv-lazy://test/${source}/${index}`,
    ),
  };
}

// 第一个为当前源，其余为需要先等详情的懒解析候选
function createWaitingSources(keys: string[]): SearchResult[] {
  return keys.map((key, index) =>
    index === 0
      ? createSource(key, THREE_EPISODES)
      : createLazySource(key, THREE_EPISODES),
  );
}

function info(loadSpeed: string): VideoQualityInfo {
  return { quality: '1080p', loadSpeed, pingTime: 100 };
}

function createLoadingVideo() {
  const video = document.createElement('video') as ManagedVideoElement;
  const pause = jest.fn();
  const runtimeCleanup = jest.fn();
  const stopLoad = jest.fn();
  video.pause = pause;
  video.__icetvHlsCleanup = runtimeCleanup;
  video.hls = { stopLoad } as unknown as ManagedVideoElement['hls'];
  return { video, pause, runtimeCleanup, stopLoad };
}

function setupSourceSwitchOptions({
  availableSources,
  fullDetails = {},
  videoInfo = new Map(),
  video = null,
  playerCurrentTime = 0,
  videoUrl = '',
}: {
  availableSources: SearchResult[];
  fullDetails?: Record<string, SearchResult>;
  videoInfo?: ReadonlyMap<string, VideoQualityInfo>;
  video?: HTMLVideoElement | null;
  playerCurrentTime?: number;
  videoUrl?: string;
}) {
  const [current] = availableSources;
  const currentSourceRef = { current: current.source };
  const currentIdRef = { current: current.id };
  const detailRef = { current: current as SearchResult | null };
  const player = video
    ? {
        video,
        currentTime: playerCurrentTime,
        notice: { show: '' },
        pause: jest.fn(),
      }
    : null;

  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    const key = `${url.searchParams.get('source')}-${url.searchParams.get('id')}`;
    const detail =
      fullDetails[key] ??
      availableSources.find((item) => `${item.source}-${item.id}` === key);
    return { ok: true, json: async () => detail } as Response;
  });

  const options: UseSourceSwitchOptions = {
    availableSources,
    sourceSearchLoading: false,
    precomputedVideoInfo: videoInfo,
    currentEpisodeIndex: 2,
    artPlayerRef: { current: player as unknown as Artplayer | null },
    currentSourceRef,
    currentIdRef,
    detailRef,
    currentEpisodeIndexRef: { current: 2 },
    skipConfigRef: {
      current: { enable: false, intro_time: 0, outro_time: 0 },
    },
    resumeTimeRef: { current: null },
    resumeModeRef: { current: null },
    stableCurrentTimeRef: { current: 0 },
    clearTargetEpisodeProgressRef: { current: false },
    sourceSwitchEpisodeAnchorRef: { current: null },
    playbackRequestModeRef: { current: 'initial' as PlaybackRequestMode },
    playbackIntentRef: { current: createVodPlaybackIntent() },
    pendingSourceSwitchCleanupRef: { current: null },
    sourceChangeRequestIdRef: { current: 0 },
    videoUrlRef: { current: videoUrl },
    setError: jest.fn(),
    setVideoUrl: jest.fn(),
    setVideoTitle: jest.fn(),
    setVideoYear: jest.fn(),
    setVideoCover: jest.fn(),
    setVideoDoubanId: jest.fn(),
    setCurrentSource: jest.fn((value: SetStateAction<string>) => {
      if (typeof value === 'string') currentSourceRef.current = value;
    }),
    setCurrentId: jest.fn((value: SetStateAction<string>) => {
      if (typeof value === 'string') currentIdRef.current = value;
    }),
    setDetail: jest.fn((value: SetStateAction<SearchResult | null>) => {
      if (typeof value !== 'function') detailRef.current = value;
    }),
    setCurrentEpisodeIndex: jest.fn(),
    setAvailableSources: jest.fn(),
    setIsVideoLoading: jest.fn(),
    setVideoLoadingStage: jest.fn(),
    setVideoLoadingAttempt: jest.fn(),
    setPlaybackRetryNonce: jest.fn(),
    setRealtimeLoadSpeed: jest.fn(),
    setSourceSearchError: jest.fn(),
    cleanupPlayer: jest.fn(),
    registerSkipConfigMigration: jest.fn().mockResolvedValue(true),
    onPlaybackStartFailed: jest.fn(),
  };

  return { options, player };
}

function setupHook(input: Parameters<typeof setupSourceSwitchOptions>[0]) {
  const { options, player } = setupSourceSwitchOptions(input);
  const { result, rerender, unmount } = renderHook(() =>
    useSourceSwitch(options),
  );
  return { result, rerender, unmount, options, player };
}

function setupSkipConfigIntegration() {
  const availableSources = ['a', 'b', 'c'].map((source) =>
    createSource(source, THREE_EPISODES),
  );
  const { options } = setupSourceSwitchOptions({ availableSources });
  const persisted = new Map<string, typeof options.skipConfigRef.current>();
  jest
    .mocked(getSkipConfig)
    .mockReset()
    .mockImplementation(async (source) => persisted.get(source) ?? null);
  jest
    .mocked(getFreshSkipConfig)
    .mockReset()
    .mockImplementation(async (source) => persisted.get(source) ?? null);
  jest
    .mocked(saveSkipConfig)
    .mockReset()
    .mockImplementation(async (source, _id, config) => {
      persisted.set(source, config);
    });
  jest
    .mocked(deleteSkipConfig)
    .mockReset()
    .mockImplementation(async (source) => {
      persisted.delete(source);
    });

  const { result } = renderHook(() => {
    const [currentSource, setCurrentSource] = useState('a');
    const [currentId, setCurrentId] = useState('a-id');
    const [, setSkipConfig] = useState(options.skipConfigRef.current);
    useEffect(() => {
      options.currentSourceRef.current = currentSource;
      options.currentIdRef.current = currentId;
    }, [currentSource, currentId]);
    const skip = useSkipConfig({
      currentSource,
      currentId,
      currentSourceRef: options.currentSourceRef,
      currentIdRef: options.currentIdRef,
      skipConfigRef: options.skipConfigRef,
      artPlayerRef: options.artPlayerRef,
      setSkipConfig,
    });
    return {
      ...skip,
      ...useSourceSwitch({
        ...options,
        ...skip,
        setCurrentSource,
        setCurrentId,
      }),
    };
  });
  return { result, options, persisted };
}

function fetchedDetailUrls(): string[] {
  return (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url));
}

// 挂起下一次详情请求，模拟等待新源详情的窗口；返回值用于放行
function holdNextDetailFetch(): () => void {
  const fetchMock = global.fetch as jest.Mock;
  const respond = fetchMock.getMockImplementation();
  let release: () => void = () => undefined;
  fetchMock.mockImplementationOnce(
    (...args: unknown[]) =>
      new Promise((resolve) => {
        release = () => resolve(respond?.(...args));
      }),
  );
  return () => release();
}

// 下一次详情请求一直不返回，直到被中止；返回值读取请求收到的中止信号
function hangNextDetailFetch(): () => AbortSignal | undefined {
  const fetchMock = global.fetch as jest.Mock;
  let signal: AbortSignal | undefined;
  fetchMock.mockImplementationOnce(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        signal = init?.signal ?? undefined;
        signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError')),
        );
      }),
  );
  return () => signal;
}

describe('useSourceSwitch 自动换源', () => {
  it.each([false, true])(
    '手动/自动换源 %s 等待详情时仅更新展示目标，提交才更新业务身份',
    async (auto) => {
      const { result, options } = setupHook({
        availableSources: createWaitingSources(['a', 'b']),
      });
      const release = holdNextDetailFetch();
      let task: Promise<void>;
      act(() => {
        task = result.current.handleSourceChange('b', 'b-id', '测试剧', {
          auto,
        });
      });
      expect(result.current.sourceSwitchTarget).toEqual({
        source: 'b',
        id: 'b-id',
        status: 'loading',
      });
      expect(options.currentSourceRef.current).toBe('a');
      expect(options.setCurrentSource).not.toHaveBeenCalled();
      await act(async () => {
        release();
        await task!;
      });
      expect(options.currentSourceRef.current).toBe('b');
      expect(result.current.sourceSwitchTarget).toBeNull();
    },
  );

  it('详情请求失败的状态和共享失败结果归目标，旧源身份保持', async () => {
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createSource('b', []),
      ],
    });
    jest
      .mocked(global.fetch)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    expect(options.currentSourceRef.current).toBe('a');
    expect(result.current.sourceSwitchTarget).toEqual({
      source: 'b',
      id: 'b-id',
      status: 'failed',
    });
    expect(getSnapshot().get('b-b-id')?.info).toMatchObject({
      hasError: true,
      failureKind: 'network',
    });
    expect(getSnapshot().has('a-a-id')).toBe(false);
  });

  it.each([429, 503])(
    '懒解析 HTTP %s 资源暂缓超过起播窗口仍不计失败',
    async (status) => {
      jest.useFakeTimers();
      try {
        for (const mode of ['disabled', 'enabled', 'empty'] as const) {
          resetProbes();
          jest.mocked(reportSourcePlayOutcome).mockClear();
          localStorage.clear();
          localStorage.setItem(
            AUTO_SWITCH_SOURCE_STORAGE_KEY,
            String(mode !== 'disabled'),
          );
          const sources =
            mode === 'empty'
              ? [createSource('a', THREE_EPISODES)]
              : createWaitingSources(['a', 'b']);
          const { result, options, unmount } = setupHook({
            availableSources: sources,
          });
          const success = {
            quality: '1080p',
            loadSpeed: '1 MB/s',
            pingTime: 20,
          };
          writePlayerInfo('a-a-id', success);
          jest.mocked(global.fetch).mockResolvedValueOnce({
            ok: false,
            status,
            headers: {
              get: (key: string) =>
                key === 'x-icetv-resource-limited' ? '1' : null,
            },
            json: async () => ({ error: '服务器繁忙' }),
          } as unknown as Response);
          const error = await resolveLazyEpisodeUrl(
            'a',
            `icetv-lazy://test/a/quota-${status}-${mode}`,
          ).catch((error: unknown) => error);
          expect(error).toMatchObject({ status, resourceLimited: true });
          const intent = result.current.playbackIntentRef.current;
          act(() =>
            result.current.handleEpisodeUrlResolveFailed(intent, error),
          );
          expect(options.setIsVideoLoading).toHaveBeenLastCalledWith(false);
          expect(options.setError).toHaveBeenLastCalledWith(
            '服务器繁忙，请稍后重试',
          );
          expect(result.current.sourceSwitchTarget).toEqual({
            source: 'a',
            id: 'a-id',
            status: 'deferred',
          });
          const windowMs =
            resolveVodStartupTimeouts('a', undefined, undefined).totalMs + 1;
          const lateTimeout = jest.fn(() =>
            result.current.handleLoadingTimeout(intent),
          );
          setTimeout(lateTimeout, windowMs);
          act(() => {
            jest.advanceTimersByTime(windowMs);
          });
          expect(lateTimeout).toHaveReturnedWith(true);
          act(() => {
            expect(
              result.current.handlePlaybackRecoveryExhausted(
                'late-error',
                'unknown',
                intent,
              ),
            ).toBe(true);
          });
          expect(getSnapshot().get('a-a-id')?.info).toEqual(success);
          expect(readSourceWorkFailures().size).toBe(0);
          expect(reportSourcePlayOutcome).not.toHaveBeenCalled();
          expect(options.onPlaybackStartFailed).not.toHaveBeenCalled();
          expect(options.setCurrentSource).not.toHaveBeenCalled();
          expect(global.fetch).toHaveBeenCalledTimes(1);
          expect(intent.attempts).toBe(0);
          unmount();
        }
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('资源暂缓后的显式重试清除守卫，新意图的真实超时正常计失败', () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'false');
    const { result } = setupHook({
      availableSources: [createSource('a', THREE_EPISODES)],
    });
    const oldIntent = result.current.playbackIntentRef.current;
    act(() =>
      result.current.handleEpisodeUrlResolveFailed(oldIntent, {
        resourceLimited: true,
      }),
    );
    act(() => {
      result.current.resetAutoSourceSwitch();
      result.current.restartCurrentPlayback();
    });
    expect(result.current.sourceSwitchTarget).toBeNull();
    act(() => {
      expect(result.current.handleLoadingTimeout(oldIntent)).toBe(false);
    });
    expect(getSnapshot().has('a-a-id')).toBe(false);
    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(false);
    });
    expect(getSnapshot().get('a-a-id')?.info).toMatchObject({
      hasError: true,
      failureKind: 'timeout',
    });
    expect(reportSourcePlayOutcome).toHaveBeenCalledTimes(1);
  });

  it.each(['disabled', 'empty', 'exhausted'])(
    '未被接管的起播超时 %s 写入当前源 timeout',
    (mode) => {
      localStorage.setItem(
        AUTO_SWITCH_SOURCE_STORAGE_KEY,
        String(mode !== 'disabled'),
      );
      const { result } = setupHook({
        availableSources: [createSource('a', THREE_EPISODES)],
      });
      if (mode === 'exhausted')
        result.current.playbackIntentRef.current.attempts =
          AUTO_SOURCE_SWITCH_MAX_ATTEMPTS;
      act(() => {
        expect(result.current.handleLoadingTimeout()).toBe(false);
      });
      expect(getSnapshot().get('a-a-id')?.info).toMatchObject({
        hasError: true,
        failureKind: 'timeout',
      });
    },
  );

  it.each(['fatal', 'timeout', 'resolve'])(
    '候选搜索未结束时 %s 失败先等待，候选到达后按现有排序换源',
    async (failure) => {
      localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
      const { video, runtimeCleanup } = createLoadingVideo();
      const { result, options, rerender } = setupHook({
        availableSources: [createSource('a', THREE_EPISODES)],
        video,
      });
      options.sourceSearchLoading = true;
      rerender();
      act(() => {
        if (failure === 'timeout') {
          expect(result.current.handleLoadingTimeout()).toBe(true);
        } else if (failure === 'resolve') {
          result.current.handleEpisodeUrlResolveFailed();
        } else {
          expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
            true,
          );
        }
      });
      expect(options.setVideoLoadingStage).toHaveBeenLastCalledWith(
        'sourceChanging',
      );
      expect(options.setIsVideoLoading).toHaveBeenLastCalledWith(true);
      expect(options.setError).toHaveBeenLastCalledWith(null);
      expect(runtimeCleanup).toHaveBeenCalledTimes(1);
      expect(options.playbackIntentRef.current.attempts).toBe(0);
      expect(global.fetch).not.toHaveBeenCalled();
      // 旧源的后续错误和页面计时器均保持等待，不重复记起播失败。
      expect(result.current.handleLoadingTimeout()).toBe(true);
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
      expect(options.onPlaybackStartFailed).toHaveBeenCalledTimes(1);

      mockSelectionContext = {
        proxyModes: { b: 'server', c: 'browser' },
        healthTiers: { b: 'stable', c: 'stable' },
      };
      options.availableSources = ['a', 'b', 'c'].map((key) =>
        createSource(key, THREE_EPISODES),
      );
      options.sourceSearchLoading = false;
      rerender();
      await waitFor(() =>
        expect(options.setCurrentSource).toHaveBeenCalledWith('c'),
      );
      expect(options.playbackIntentRef.current.attempts).toBe(1);
      expect(options.setError).not.toHaveBeenCalledWith('当前源加载失败');
    },
  );

  it('候选搜索完成仍无可用目标时结束等待并显示失败', () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options, rerender } = setupHook({
      availableSources: [createSource('a', THREE_EPISODES)],
    });
    options.sourceSearchLoading = true;
    rerender();
    act(() => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
    });
    options.sourceSearchLoading = false;
    rerender();
    expect(options.setIsVideoLoading).toHaveBeenLastCalledWith(false);
    expect(options.setError).toHaveBeenLastCalledWith('当前源加载失败');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(options.playbackIntentRef.current.attempts).toBe(0);
  });

  it('慢源未返回时自动换源直接使用已到达的快源，候选用尽后等新候选到达继续换源', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const sourceA = createSource('a', THREE_EPISODES);
    const fastB = createSource('fast-b', THREE_EPISODES);
    const slowC = createSource('slow-c', THREE_EPISODES);

    const { result, options, rerender } = setupHook({
      availableSources: [sourceA, fastB],
    });
    options.sourceSearchLoading = true;
    rerender();

    // 慢源仍在搜，但 fast-b 已到，直接切换而不必等搜索结束
    await act(async () => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
    });
    await waitFor(() =>
      expect(options.setCurrentSource).toHaveBeenCalledWith('fast-b'),
    );
    expect(options.playbackIntentRef.current.attempts).toBe(1);

    // fast-b 也失败，当前候选用尽但搜索仍在进行：进入等待，不占名额也不报错
    act(() => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
    });
    expect(options.playbackIntentRef.current.attempts).toBe(1);
    expect(options.setError).not.toHaveBeenCalledWith('当前源加载失败');

    // 慢源 slow-c 到达（即使搜索仍未结束），自动继续换到 slow-c
    options.availableSources = [sourceA, fastB, slowC];
    rerender();
    await waitFor(() =>
      expect(options.setCurrentSource).toHaveBeenCalledWith('slow-c'),
    );
    expect(options.playbackIntentRef.current.attempts).toBe(2);
  });

  it.each(['disabled', 'exhausted'])(
    '%s 时候选仍在搜索也立即交回失败，不登记等待',
    (state) => {
      localStorage.setItem(
        AUTO_SWITCH_SOURCE_STORAGE_KEY,
        String(state !== 'disabled'),
      );
      const { result, options, rerender } = setupHook({
        availableSources: [createSource('a', THREE_EPISODES)],
      });
      options.sourceSearchLoading = true;
      if (state === 'exhausted')
        options.playbackIntentRef.current.attempts =
          AUTO_SOURCE_SWITCH_MAX_ATTEMPTS;
      rerender();
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        false,
      );
      expect(options.setIsVideoLoading).not.toHaveBeenCalled();
      options.availableSources.push(createSource('b', THREE_EPISODES));
      options.sourceSearchLoading = false;
      rerender();
      expect(options.setCurrentSource).not.toHaveBeenCalled();
      expect(global.fetch).not.toHaveBeenCalled();
    },
  );

  it.each(['manual', 'retry', 'episode', 'unmount'])(
    '等待中 %s 操作使旧等待失效',
    async (action) => {
      localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
      const { result, options, rerender, unmount } = setupHook({
        availableSources: [createSource('a', THREE_EPISODES)],
      });
      options.sourceSearchLoading = true;
      rerender();
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
      const oldIntent = options.playbackIntentRef.current;
      if (action === 'manual') {
        // 手动候选先加入列表，搜索还未触发下一次渲染。
        options.availableSources.push(createSource('manual', THREE_EPISODES));
        await act(async () =>
          result.current.handleSourceChange('manual', 'manual-id', '测试剧'),
        );
      } else if (action === 'unmount') {
        unmount();
      } else {
        act(() => {
          result.current.resetAutoSourceSwitch();
          if (action === 'retry') result.current.restartCurrentPlayback();
          else options.currentEpisodeIndexRef.current = 1;
        });
      }
      expect(options.playbackIntentRef.current).not.toBe(oldIntent);
      jest.mocked(options.setCurrentSource).mockClear();
      jest.mocked(options.setError).mockClear();
      options.availableSources = [createSource('b', THREE_EPISODES)];
      options.sourceSearchLoading = false;
      if (action !== 'unmount') rerender();
      expect(options.setCurrentSource).not.toHaveBeenCalled();
      expect(options.setError).not.toHaveBeenCalled();
      expect(options.playbackIntentRef.current.attempts).toBe(0);
    },
  );
  it('仅提交新源时登记迁移，进度保存后等待迁移再清理旧配置', async () => {
    const sources = createWaitingSources(['a', 'b']);
    const { result, options } = setupHook({ availableSources: sources });
    const config = { enable: true, intro_time: 15, outro_time: -20 };
    options.skipConfigRef.current = config;
    let resolve!: (saved: boolean) => void;
    jest.mocked(options.registerSkipConfigMigration).mockReturnValueOnce(
      new Promise<boolean>((done) => {
        resolve = done;
      }),
    );
    jest.mocked(deletePlayRecord).mockClear();
    jest.mocked(deleteSkipConfig).mockClear();
    const release = holdNextDetailFetch();
    let switching!: Promise<void>;
    act(() => {
      switching = result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    expect(options.registerSkipConfigMigration).not.toHaveBeenCalled();
    release();
    await switching;
    expect(options.registerSkipConfigMigration).toHaveBeenCalledWith(
      'b',
      'b-id',
      config,
    );
    expect(deletePlayRecord).not.toHaveBeenCalled();
    await result.current.finalizePendingSourceSwitchCleanup('a', 'a-id');
    expect(deletePlayRecord).not.toHaveBeenCalled();
    const cleanup = result.current.finalizePendingSourceSwitchCleanup(
      'b',
      'b-id',
    );
    await Promise.resolve();
    expect(deletePlayRecord).not.toHaveBeenCalled();
    expect(deleteSkipConfig).not.toHaveBeenCalled();
    resolve(true);
    await cleanup;
    expect(deletePlayRecord).not.toHaveBeenCalled();
    expect(deleteSkipConfig).toHaveBeenCalledWith('a', 'a-id');
  });

  it('等待详情期间取消换源时不登记迁移', async () => {
    const { result, options } = setupHook({
      availableSources: createWaitingSources(['a', 'b']),
    });
    const release = holdNextDetailFetch();
    let switching!: Promise<void>;
    act(() => {
      switching = result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    act(() => {
      result.current.resetAutoSourceSwitch();
    });
    release();
    await switching;
    expect(options.registerSkipConfigMigration).not.toHaveBeenCalled();
    expect(options.pendingSourceSwitchCleanupRef.current).toBeNull();
  });

  it('候选缺目标集而回退旧源时不登记迁移', async () => {
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createLazySource('b', ['第1集']),
      ],
    });
    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    expect(options.registerSkipConfigMigration).not.toHaveBeenCalled();
    expect(options.currentSourceRef.current).toBe('a');
    expect(options.pendingSourceSwitchCleanupRef.current).toBeNull();
  });
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetProbes();
    localStorage.clear();
    jest.mocked(reportSourcePlayOutcome).mockClear();
    mockSelectionContext = { proxyModes: {}, healthTiers: {} };
    mockGetVodRuntimeSourceUrl.mockReset();
    mockGetVodRuntimeSourceUrl.mockReturnValue(null);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  describe('换源跳过配置迁移', () => {
    const config = { enable: true, intro_time: 15, outro_time: -20 };

    it('连续换源时不把中间源的过期缓存当作持久化配置', async () => {
      const { result, options, persisted } = setupSkipConfigIntegration();
      await act(async () => result.current.handleSkipConfigChange(config));
      jest.mocked(getSkipConfig).mockResolvedValueOnce({
        enable: false,
        intro_time: 0,
        outro_time: 0,
      });
      let finishRead!: (value: null) => void;
      jest.mocked(getFreshSkipConfig).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRead = resolve;
          }),
      );
      await act(async () =>
        result.current.handleSourceChange('b', 'b-id', '测试剧'),
      );
      const abandonedCleanup =
        result.current.finalizePendingSourceSwitchCleanup('b', 'b-id');
      await act(async () => {});
      expect(deleteSkipConfig).not.toHaveBeenCalled();
      await act(async () =>
        result.current.handleSourceChange('c', 'c-id', '测试剧'),
      );
      await act(async () => {
        finishRead(null);
        await abandonedCleanup;
      });
      expect(options.skipConfigRef.current).toEqual(config);
      expect(persisted.get('c')).toEqual(config);
      expect(persisted.get('a')).toEqual(config);
      expect(saveSkipConfig).not.toHaveBeenCalledWith(
        'b',
        'b-id',
        expect.anything(),
      );
    });

    it.each([true, false])(
      '换源后立即切集，旧配置等待迁移完成（成功=%s）',
      async (success) => {
        const { result, options, persisted } = setupSkipConfigIntegration();
        await act(async () => result.current.handleSkipConfigChange(config));
        let finishWrite!: () => void;
        jest.mocked(saveSkipConfig).mockImplementationOnce(
          (source, _id, value) =>
            new Promise((resolve, reject) => {
              finishWrite = () => {
                if (success) {
                  persisted.set(source, value);
                  resolve();
                } else {
                  reject(new Error('offline'));
                }
              };
            }),
        );
        await act(async () =>
          result.current.handleSourceChange('b', 'b-id', '测试剧'),
        );
        // 模拟新源首集的进度已经保存，迁移写入尚未完成时切到下一集。
        const cleanup = result.current.finalizePendingSourceSwitchCleanup(
          'b',
          'b-id',
        );
        act(() => {
          options.currentEpisodeIndexRef.current = 0;
          result.current.resetAutoSourceSwitch();
        });
        expect(persisted.get('a')).toEqual(config);
        expect(deleteSkipConfig).not.toHaveBeenCalled();
        await act(async () => {
          finishWrite();
          await cleanup;
        });
        expect(persisted.get('b')).toEqual(success ? config : undefined);
        expect(persisted.get('a')).toEqual(success ? undefined : config);
        expect(options.skipConfigRef.current).toEqual(
          success ? config : { enable: false, intro_time: 0, outro_time: 0 },
        );
      },
    );

    it('连续换源时旧源的在途写入先于清理完成', async () => {
      const { result, persisted } = setupSkipConfigIntegration();
      await act(async () => result.current.handleSkipConfigChange(config));
      let finishWrite!: () => void;
      jest.mocked(saveSkipConfig).mockImplementationOnce(
        (source, _id, value) =>
          new Promise((resolve) => {
            finishWrite = () => {
              persisted.set(source, value);
              resolve();
            };
          }),
      );
      await act(async () =>
        result.current.handleSourceChange('b', 'b-id', '测试剧'),
      );
      await act(async () =>
        result.current.handleSourceChange('c', 'c-id', '测试剧'),
      );
      expect(persisted.get('c')).toEqual(config);
      const cleanup = result.current.finalizePendingSourceSwitchCleanup(
        'c',
        'c-id',
      );
      await act(async () => {});
      expect(deleteSkipConfig).not.toHaveBeenCalled();
      await act(async () => {
        finishWrite();
        await cleanup;
      });
      expect(deleteSkipConfig).toHaveBeenCalledWith('b', 'b-id');
      expect(persisted.has('b')).toBe(false);
      expect(persisted.get('a')).toEqual(config);
    });
  });

  it('未开启时页面超时和地址解析失败只停止加载并提示', () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'false');
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createSource('b', THREE_EPISODES),
      ],
    });

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(false);
    });
    expect(options.setRealtimeLoadSpeed).toHaveBeenLastCalledWith(
      '当前源加载超时',
    );

    act(() => {
      result.current.handleEpisodeUrlResolveFailed();
    });
    expect(options.setRealtimeLoadSpeed).toHaveBeenLastCalledWith(
      '播放地址解析失败',
    );
    act(() => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        false,
      );
    });
    expect(global.fetch).not.toHaveBeenCalled();
    // 未开启自动换源也要把三处触发点报给起播统计
    expect(options.onPlaybackStartFailed).toHaveBeenCalledTimes(3);
  });

  it('跟随观影室时留在房主的源，不自动换源', () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { options } = setupSourceSwitchOptions({
      availableSources: ['a', 'b'].map((key) =>
        createSource(key, THREE_EPISODES),
      ),
    });
    const { result } = renderHook(() =>
      useSourceSwitch({ ...options, followerRef: { current: true } }),
    );
    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(false);
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        false,
      );
    });
    expect(options.setCurrentSource).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('离线起播超时显示可重试状态而不消耗线路和源健康', () => {
    jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { result, options } = setupHook({
      availableSources: [createSource('a', THREE_EPISODES)],
    });
    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(false);
    });
    expect(options.onPlaybackStartFailed).not.toHaveBeenCalled();
    expect(result.current.playbackIntentRef.current.reportedSources.size).toBe(
      0,
    );
    expect(result.current.playbackIntentRef.current.attempts).toBe(0);
  });

  it('离线懒解析与恢复耗尽共用守卫，不消费换源或健康', () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { result, options } = setupHook({
      availableSources: ['a', 'b'].map((key) =>
        createSource(key, THREE_EPISODES),
      ),
    });
    act(() => {
      result.current.handleEpisodeUrlResolveFailed();
    });
    result.current.handlePlaybackRecoveryExhausted('fatal');
    expect(result.current.playbackIntentRef.current.attempts).toBe(0);
    expect(reportSourcePlayOutcome).not.toHaveBeenCalled();
    expect(options.onPlaybackStartFailed).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('候选详情期间离线撤回名额并进入可重试错误，联网后能重新加载', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const online = jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const { video, runtimeCleanup } = createLoadingVideo();
    const { result, options } = setupHook({
      availableSources: createWaitingSources(['a', 'b']),
      video,
    });
    const release = holdNextDetailFetch();
    result.current.handlePlaybackRecoveryExhausted('fatal');
    expect(runtimeCleanup).toHaveBeenCalledTimes(1);
    online.mockReturnValue(false);
    release();
    await waitFor(() =>
      expect(options.setError).toHaveBeenLastCalledWith(
        '网络已断开，请联网后重试',
      ),
    );
    expect(options.setCurrentSource).not.toHaveBeenCalled();
    expect(options.setIsVideoLoading).toHaveBeenLastCalledWith(false);
    expect(options.setRealtimeLoadSpeed).toHaveBeenLastCalledWith('');
    expect(options.playbackRequestModeRef.current).toBe('initial');
    expect(result.current.playbackIntentRef.current.attempts).toBe(0);
    expect(reportSourcePlayOutcome).toHaveBeenCalledTimes(1);
    expect(reportSourcePlayOutcome).toHaveBeenCalledWith('a', false, {
      failure: { stage: 'media', kind: 'unknown' },
    });
    online.mockReturnValue(true);
    act(() => {
      result.current.resetAutoSourceSwitch();
    });
    result.current.restartCurrentPlayback();
    expect(options.setError).toHaveBeenLastCalledWith(null);
    expect(options.setIsVideoLoading).toHaveBeenLastCalledWith(true);
    expect(options.setPlaybackRetryNonce).toHaveBeenCalledTimes(1);
    result.current.handlePlaybackRecoveryExhausted('fatal');
    await waitFor(() => expect(options.currentSourceRef.current).toBe('b'));
  });

  it('换集重置中止详情请求，迟到的 JSON 不提交且旧意图失败不计数', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options } = setupHook({
      availableSources: createWaitingSources(['a', 'b']),
    });
    let resolveBody!: (value: SearchResult) => void;
    let signal: AbortSignal | null | undefined;
    jest.mocked(global.fetch).mockImplementationOnce(async (_url, init) => {
      signal = init?.signal;
      return {
        ok: true,
        json: () =>
          new Promise((resolve) => {
            resolveBody = resolve;
          }),
      } as Response;
    });
    const oldIntent = result.current.playbackIntentRef.current;
    result.current.handlePlaybackRecoveryExhausted('fatal');
    await waitFor(() => expect(resolveBody).toBeDefined());
    act(() => {
      result.current.resetAutoSourceSwitch();
    });
    expect(signal?.aborted).toBe(true);
    resolveBody(createLazySource('b', THREE_EPISODES));
    await Promise.resolve();
    await Promise.resolve();
    act(() => {
      result.current.handleEpisodeUrlResolveFailed(oldIntent);
    });
    expect(options.setCurrentSource).not.toHaveBeenCalled();
    expect(options.setAvailableSources).not.toHaveBeenCalled();
    expect(readSourceWorkFailures()).toEqual(
      new Set([sourceWorkFailureKey('a', 'a-id')]),
    );
    expect(result.current.playbackIntentRef.current.attempts).toBe(0);
    expect(reportSourcePlayOutcome).toHaveBeenCalledTimes(1);
    expect(reportSourcePlayOutcome).toHaveBeenCalledWith('a', false, {
      failure: { stage: 'media', kind: 'unknown' },
    });
  });

  it.each([429, 503])(
    '候选详情资源限额 %s 保持健康与作品记忆不变',
    async (status) => {
      const { result, options } = setupHook({
        availableSources: createWaitingSources(['a', 'b']),
      });
      jest.mocked(global.fetch).mockResolvedValueOnce({
        ok: false,
        status,
        headers: {
          get: (key: string) =>
            key === 'x-icetv-resource-limited' ? '1' : null,
        },
      } as Response);
      await act(async () =>
        result.current.handleSourceChange('b', 'b-id', '测试剧'),
      );
      expect(options.setError).toHaveBeenLastCalledWith(
        '本站资源暂时受限，请稍后重试',
      );
      expect(reportSourcePlayOutcome).not.toHaveBeenCalled();
      expect(readSourceWorkFailures().size).toBe(0);
      expect(result.current.sourceSwitchTarget).toEqual({
        source: 'b',
        id: 'b-id',
        status: 'deferred',
      });
      expect(getSnapshot().has('b-b-id')).toBe(false);
    },
  );

  it('手动选源仍尝试近期失败作品，成功后清除记忆', async () => {
    recordSourceWorkFailure('b', 'b-id');
    const { result, options } = setupHook({
      availableSources: createWaitingSources(['a', 'b']),
    });
    await act(async () =>
      result.current.handleSourceChange('b', 'b-id', '测试剧'),
    );
    expect(options.setCurrentSource).toHaveBeenCalledWith('b');
    reportVodPlaybackOutcome(
      result.current.playbackIntentRef.current,
      'b',
      true,
      'b-id',
    );
    expect(readSourceWorkFailures().size).toBe(0);
  });

  it('中间失败源与成功候选各上报一次，候选独立获得预算', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options } = setupHook({
      availableSources: ['a', 'b'].map((key) =>
        createSource(key, THREE_EPISODES),
      ),
    });
    jest.spyOn(performance, 'now').mockReturnValue(59_750);
    act(() => {
      result.current.handleEpisodeUrlResolveFailed();
    });
    await waitFor(() => expect(options.currentSourceRef.current).toBe('b'));
    const intent = result.current.playbackIntentRef.current;
    expect(intent.activeSource?.startedAt).toBe(59_750);
    reportVodPlaybackOutcome(intent, 'b', true, 'b-id');
    reportVodPlaybackOutcome(intent, 'b', true, 'b-id');
    result.current.handlePlaybackRecoveryExhausted('fatal');
    expect(reportSourcePlayOutcome).toHaveBeenCalledTimes(2);
    expect(reportSourcePlayOutcome).toHaveBeenNthCalledWith(1, 'a', false, {
      failure: { stage: 'detail', kind: 'invalid' },
    });
    expect(reportSourcePlayOutcome).toHaveBeenNthCalledWith(
      2,
      'b',
      true,
      undefined,
    );
    expect(readSourceWorkFailures()).toEqual(
      new Set([sourceWorkFailureKey('a', 'a-id')]),
    );
  });

  it('页面超时优先切到服务端代理，不急于换源', () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const video = document.createElement('video') as ManagedVideoElement;
    const switchToServerProxy = jest.fn(() => true);
    video.__icetvSwitchToServerProxy = switchToServerProxy;
    mockGetVodRuntimeSourceUrl.mockReturnValue('https://a.example/2.m3u8');

    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createSource('b', THREE_EPISODES),
      ],
      video,
      videoUrl: 'https://a.example/2.m3u8',
    });

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    expect(readSourceWorkFailures().size).toBe(0);
    expect(switchToServerProxy).toHaveBeenCalledWith('page-loading-timeout');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(options.onPlaybackStartFailed).not.toHaveBeenCalled();
  });

  it('播放器上的运行时不属于当前地址时不回退代理，按当前源超时处理', () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'false');
    const { video } = createLoadingVideo();
    const switchToServerProxy = jest.fn(() => true);
    video.__icetvSwitchToServerProxy = switchToServerProxy;
    mockGetVodRuntimeSourceUrl.mockReturnValue('https://a.example/1.m3u8');

    // 懒解析换集已清空地址，播放器上挂的仍是上一集的运行时
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createSource('b', THREE_EPISODES),
      ],
      video,
    });
    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(false);
    });

    options.videoUrlRef.current = 'https://a.example/2.m3u8';
    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(false);
    });

    expect(switchToServerProxy).not.toHaveBeenCalled();
    expect(options.onPlaybackStartFailed).toHaveBeenCalledTimes(2);
    expect(options.setRealtimeLoadSpeed).toHaveBeenLastCalledWith(
      '当前源加载超时',
    );
  });

  it('同等健康度下优先切到直连源，较差的直连不越过中转', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    mockSelectionContext = {
      proxyModes: { relay: 'server' },
      healthTiers: { relay: 'good', direct: 'good', poor: 'poor' },
    };
    const { result, options } = setupHook({
      availableSources: ['a', 'poor', 'relay', 'direct'].map((key) =>
        createSource(key, THREE_EPISODES),
      ),
      videoInfo: new Map([
        ['poor-poor-id', info('9.0 MB/s')],
        ['relay-relay-id', info('9.0 MB/s')],
        ['direct-direct-id', info('200.0 KB/s')],
      ]),
    });

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    await waitFor(() =>
      expect(options.setCurrentSource).toHaveBeenCalledWith('direct'),
    );
    expect(fetchedDetailUrls()).toEqual([
      '/api/detail?source=direct&id=direct-id',
    ]);
  });

  it('开启后切到测速最快且有目标集的源', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createSource('slow', THREE_EPISODES),
        createSource('short', ['第1集', '第2集']),
        createSource('fast', THREE_EPISODES),
      ],
      videoInfo: new Map([
        ['slow-slow-id', info('200.0 KB/s')],
        ['short-short-id', info('9.0 MB/s')],
        ['fast-fast-id', info('2.0 MB/s')],
      ]),
    });

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });

    await waitFor(() =>
      expect(options.setCurrentSource).toHaveBeenCalledWith('fast'),
    );
    expect(fetchedDetailUrls()).toEqual(['/api/detail?source=fast&id=fast-id']);
    expect(options.playbackRequestModeRef.current).toBe('auto-source');
    expect(options.setRealtimeLoadSpeed).toHaveBeenCalledWith(
      '正在尝试其他源...',
    );
    expect(options.setCurrentEpisodeIndex).toHaveBeenCalledWith(2);
  });

  it('同一意图内不回到失败源且最多换 3 次，手动换源后重新计数', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options } = setupHook({
      availableSources: ['a', 'b', 'c', 'd', 'e'].map((source) =>
        createSource(source, THREE_EPISODES),
      ),
    });

    for (const expected of ['b', 'c', 'd']) {
      expect(result.current.handleLoadingTimeout()).toBe(true);
      await waitFor(() =>
        expect(options.currentSourceRef.current).toBe(expected),
      );
    }

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(false);
    });
    expect(options.setRealtimeLoadSpeed).toHaveBeenLastCalledWith(
      '当前源加载超时',
    );

    await act(async () => {
      await result.current.handleSourceChange('e', 'e-id', '测试剧');
    });
    expect(options.currentSourceRef.current).toBe('e');
    expect(options.playbackRequestModeRef.current).toBe('manual-source');

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    await waitFor(() => expect(options.currentSourceRef.current).toBe('a'));
  });

  it.each([false, true])(
    '自动换源 %s 时详情返回 404 拒绝旧懒地址剧集并记录源失败',
    async (auto) => {
      localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
      const { result, options } = setupHook({
        availableSources: createWaitingSources(['a', 'b', 'c']),
      });
      writePlayerInfo('b-b-id', info('2 MB/s'));
      jest.mocked(global.fetch).mockResolvedValueOnce({
        ok: false,
        status: 404,
      } as Response);

      if (auto) {
        act(() => {
          expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
            true,
          );
        });
        await waitFor(() => expect(options.currentSourceRef.current).toBe('c'));
        expect(fetchedDetailUrls()).toEqual([
          '/api/detail?source=b&id=b-id',
          '/api/detail?source=c&id=c-id',
        ]);
        expect(options.registerSkipConfigMigration).toHaveBeenCalledTimes(1);
      } else {
        await act(async () => {
          await result.current.handleSourceChange('b', 'b-id', '测试剧');
        });
        expect(options.currentSourceRef.current).toBe('a');
        expect(options.setPlaybackRetryNonce).toHaveBeenCalledTimes(1);
        expect(options.registerSkipConfigMigration).not.toHaveBeenCalled();
      }
      expect(options.setCurrentSource).not.toHaveBeenCalledWith('b');
      expect(getSnapshot().get('b-b-id')?.info).toMatchObject({
        hasError: true,
        failureKind: 'notFound',
      });
      expect(reportSourcePlayOutcome).toHaveBeenCalledWith('b', false, {
        failure: { stage: 'detail', kind: 'notFound' },
      });
      expect(readSourceWorkFailures()).toContain(
        sourceWorkFailureKey('b', 'b-id'),
      );
    },
  );

  it('完整详情缺目标集时跳过该源继续尝试下一个', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createLazySource('b', THREE_EPISODES),
        createLazySource('c', THREE_EPISODES),
      ],
      fullDetails: { 'b-b-id': createSource('b', ['第1集', '第2集']) },
    });

    act(() => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
    });

    await waitFor(() => expect(options.currentSourceRef.current).toBe('c'));
    expect(fetchedDetailUrls()).toEqual([
      '/api/detail?source=b&id=b-id',
      '/api/detail?source=c&id=c-id',
    ]);
    expect(options.setCurrentSource).not.toHaveBeenCalledWith('b');
    expect(options.setError).not.toHaveBeenCalledWith('当前源加载失败');
  });

  it('候选全部缺目标集时报告当前源失败', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createLazySource('b', THREE_EPISODES),
      ],
      fullDetails: { 'b-b-id': createSource('b', ['第1集', '第2集']) },
    });

    act(() => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
    });

    await waitFor(() =>
      expect(options.setError).toHaveBeenCalledWith('当前源加载失败'),
    );
    expect(options.setIsVideoLoading).toHaveBeenLastCalledWith(false);
    expect(options.playbackRequestModeRef.current).toBe('initial');
    expect(options.currentSourceRef.current).toBe('a');
  });

  it('自动换源优先选历史起播稳定的源', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      recordSourcePlaybackSuccess('slow', 1200);
    }
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createSource('fast', THREE_EPISODES),
        createSource('slow', THREE_EPISODES),
      ],
      videoInfo: new Map([
        ['fast-fast-id', info('2.0 MB/s')],
        ['slow-slow-id', info('200.0 KB/s')],
      ]),
    });

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });

    await waitFor(() =>
      expect(options.setCurrentSource).toHaveBeenCalledWith('slow'),
    );
    expect(fetchedDetailUrls()).toEqual(['/api/detail?source=slow&id=slow-id']);
  });

  it('手动换到其他站点才计入手动选择，自动换源和同站点切换版本不计入', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createSource('b', THREE_EPISODES),
        createSource('c', THREE_EPISODES),
        { ...createSource('c', THREE_EPISODES), id: 'c-variant' },
      ],
    });

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    await waitFor(() => expect(options.currentSourceRef.current).toBe('b'));
    expect(readSourcePlaybackStats().has('b')).toBe(false);

    await act(async () => {
      await result.current.handleSourceChange('c', 'c-id', '测试剧');
    });
    expect(options.currentSourceRef.current).toBe('c');
    expect(readSourcePlaybackStats().get('c')?.manualSelections).toBe(1);

    await act(async () => {
      await result.current.handleSourceChange('c', 'c-variant', '测试剧');
    });
    expect(options.currentIdRef.current).toBe('c-variant');
    expect(readSourcePlaybackStats().get('c')?.manualSelections).toBe(1);
    expect(readSourcePlaybackStats().has('b')).toBe(false);
  });

  it('手动换源立即停掉旧源，等待新源详情期间旧源的超时和失败不再换源或改动页面', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { video, pause, runtimeCleanup, stopLoad } = createLoadingVideo();
    const { result, options } = setupHook({
      availableSources: createWaitingSources(['a', 'b', 'c']),
      video,
    });
    const releaseDetail = holdNextDetailFetch();

    let switching!: Promise<void>;
    act(() => {
      switching = result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    expect(runtimeCleanup).toHaveBeenCalledTimes(1);
    expect(stopLoad).toHaveBeenCalledTimes(1);
    expect(pause).toHaveBeenCalled();

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    act(() => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
    });
    act(() => {
      result.current.handleEpisodeUrlResolveFailed();
    });
    expect(fetchedDetailUrls()).toEqual(['/api/detail?source=b&id=b-id']);
    expect(options.onPlaybackStartFailed).not.toHaveBeenCalled();
    expect(options.setRealtimeLoadSpeed).not.toHaveBeenCalledWith(
      '当前源加载超时',
    );
    expect(options.setRealtimeLoadSpeed).not.toHaveBeenCalledWith(
      '播放地址解析失败',
    );
    expect(options.setVideoLoadingAttempt).toHaveBeenCalledTimes(1);

    releaseDetail();
    await switching;
    expect(options.currentSourceRef.current).toBe('b');
    // 提交新源重新计时并解除进行中标记，之后的超时按新源处理
    expect(options.setVideoLoadingAttempt).toHaveBeenCalledTimes(2);
    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    expect(options.onPlaybackStartFailed).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(options.currentSourceRef.current).toBe('a'));
  });

  it('手动换源等不到详情时，页面超时中止请求并按详情获取失败继续换源，不会一直停在切换中', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'false');
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { video } = createLoadingVideo();
    const { result, options } = setupHook({
      availableSources: createWaitingSources(['a', 'b']),
      video,
    });
    const detailSignal = hangNextDetailFetch();

    let switching!: Promise<void>;
    act(() => {
      switching = result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    expect(detailSignal()?.aborted).toBe(false);

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    expect(detailSignal()?.aborted).toBe(true);
    expect(options.onPlaybackStartFailed).not.toHaveBeenCalled();

    await switching;
    // 退回搜索结果里的详情提交新源，重新计时并解除进行中标记
    expect(options.currentSourceRef.current).toBe('b');
    expect(options.setVideoLoadingAttempt).toHaveBeenCalledTimes(2);
    expect(options.setError).not.toHaveBeenCalledWith(expect.any(String));
    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(false);
    });
    expect(options.onPlaybackStartFailed).toHaveBeenCalledTimes(1);
    expect(options.setRealtimeLoadSpeed).toHaveBeenLastCalledWith(
      '当前源加载超时',
    );
  });

  it('自动换源等不到详情时同样中止请求继续换源，之后的失败照常换下一个候选', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result, options } = setupHook({
      availableSources: createWaitingSources(['a', 'b', 'c']),
    });
    const detailSignal = hangNextDetailFetch();

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    expect(fetchedDetailUrls()).toEqual(['/api/detail?source=b&id=b-id']);
    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    expect(detailSignal()?.aborted).toBe(true);
    await waitFor(() => expect(options.currentSourceRef.current).toBe('b'));

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    await waitFor(() => expect(options.currentSourceRef.current).toBe('c'));
    expect(fetchedDetailUrls()).toEqual([
      '/api/detail?source=b&id=b-id',
      '/api/detail?source=c&id=c-id',
    ]);
    expect(options.onPlaybackStartFailed).toHaveBeenCalledTimes(2);
  });

  it('新的换源开始时中止上一次还在等待的详情请求，结果以新的换源为准', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'false');
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const { video } = createLoadingVideo();
    const { result, options } = setupHook({
      availableSources: createWaitingSources(['a', 'b', 'c']),
      video,
    });
    const firstDetailSignal = hangNextDetailFetch();

    await act(async () => {
      const firstSwitch = result.current.handleSourceChange(
        'b',
        'b-id',
        '测试剧',
      );
      await result.current.handleSourceChange('c', 'c-id', '测试剧');
      expect(firstDetailSignal()?.aborted).toBe(true);
      await firstSwitch;
    });

    expect(options.currentSourceRef.current).toBe('c');
    expect(options.setCurrentSource).not.toHaveBeenCalledWith('b');
    expect(consoleError).not.toHaveBeenCalled();
    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(false);
    });
  });

  it('自动换源进行中再次失败不重复发起，已发起的目标不会再被选中', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options } = setupHook({
      availableSources: createWaitingSources(['a', 'b', 'c']),
    });
    const releaseDetail = holdNextDetailFetch();

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    act(() => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
    });
    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    expect(fetchedDetailUrls()).toEqual(['/api/detail?source=b&id=b-id']);
    expect(options.onPlaybackStartFailed).toHaveBeenCalledTimes(1);

    releaseDetail();
    await waitFor(() => expect(options.currentSourceRef.current).toBe('b'));

    act(() => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
    });
    await waitFor(() => expect(options.currentSourceRef.current).toBe('c'));
    expect(fetchedDetailUrls()).toEqual([
      '/api/detail?source=b&id=b-id',
      '/api/detail?source=c&id=c-id',
    ]);
  });

  it('自动换源没能提交就异常结束时，下一次自动换源不再选同一目标', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options } = setupHook({
      availableSources: createWaitingSources(['a', 'b', 'c']),
    });
    (options.setCurrentSource as jest.Mock).mockImplementationOnce(() => {
      throw new Error('提交新源失败');
    });

    act(() => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
    });
    await waitFor(() =>
      expect(options.setError).toHaveBeenCalledWith('提交新源失败'),
    );
    expect(options.currentSourceRef.current).toBe('a');

    act(() => {
      expect(result.current.handlePlaybackRecoveryExhausted('fatal')).toBe(
        true,
      );
    });
    await waitFor(() => expect(options.currentSourceRef.current).toBe('c'));
    expect(fetchedDetailUrls()).toEqual([
      '/api/detail?source=b&id=b-id',
      '/api/detail?source=c&id=c-id',
    ]);
  });

  it('手动换到缺目标集的源时按原进度重载当前源，重新起播后再提示', async () => {
    const { video } = createLoadingVideo();
    const { result, options, player } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createLazySource('b', THREE_EPISODES),
      ],
      fullDetails: { 'b-b-id': createSource('b', ['第1集', '第2集']) },
      video,
      playerCurrentTime: 200,
    });

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });

    expect(options.setCurrentSource).not.toHaveBeenCalled();
    expect(options.resumeTimeRef.current).toBe(200);
    expect(options.resumeModeRef.current).toBe('forced');
    expect(options.setPlaybackRetryNonce).toHaveBeenCalledTimes(1);
    expect(options.setIsVideoLoading).toHaveBeenLastCalledWith(true);
    expect(options.setSourceSearchError).not.toHaveBeenCalled();
    expect(player?.notice.show).toBe('');

    result.current.showPendingPlaybackNotice();
    expect(player?.notice.show).toBe('该源没有当前这一集，已保留当前播放');

    // 提示只显示一次，之后的起播不再重复
    if (player) player.notice.show = '';
    result.current.showPendingPlaybackNotice();
    expect(player?.notice.show).toBe('');
  });
});

describe('useSourceSwitch 重新拉起当前源', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetProbes();
    localStorage.clear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('已起播时按播放器当前进度强制续播，不清进度标记也不动稳定进度', () => {
    const { video } = createLoadingVideo();
    const { result, options } = setupHook({
      availableSources: [createSource('a', THREE_EPISODES)],
      video,
      playerCurrentTime: 125,
    });
    options.stableCurrentTimeRef.current = 120;
    options.resumeModeRef.current = 'history';

    result.current.restartCurrentPlayback();

    expect(options.resumeTimeRef.current).toBe(125);
    expect(options.resumeModeRef.current).toBe('forced');
    expect(options.clearTargetEpisodeProgressRef.current).toBe(false);
    expect(options.stableCurrentTimeRef.current).toBe(120);
    expect(options.setError).toHaveBeenCalledWith(null);
    expect(options.setIsVideoLoading).toHaveBeenLastCalledWith(true);
    expect(options.setVideoLoadingAttempt).toHaveBeenCalledTimes(1);
    expect(options.setPlaybackRetryNonce).toHaveBeenCalledTimes(1);
  });

  it('播放器已销毁时退回最近的稳定进度', () => {
    const { result, options } = setupHook({
      availableSources: [createSource('a', THREE_EPISODES)],
    });
    options.stableCurrentTimeRef.current = 80;

    result.current.restartCurrentPlayback();

    expect(options.resumeTimeRef.current).toBe(80);
    expect(options.resumeModeRef.current).toBe('forced');
  });

  it('目标集尚未起播时沿用原恢复点，不取上一集留在播放器上的时间', () => {
    const { video } = createLoadingVideo();
    const { result, options } = setupHook({
      availableSources: [createSource('a', THREE_EPISODES)],
      video,
      playerCurrentTime: 900,
    });
    options.clearTargetEpisodeProgressRef.current = true;
    options.resumeTimeRef.current = 300;
    options.resumeModeRef.current = 'forced';

    result.current.restartCurrentPlayback();
    expect(options.resumeTimeRef.current).toBe(300);
    expect(options.resumeModeRef.current).toBe('forced');
    expect(options.clearTargetEpisodeProgressRef.current).toBe(true);

    // 从头播放的目标集重试后仍从头播放
    options.resumeTimeRef.current = 0;
    options.resumeModeRef.current = null;
    result.current.restartCurrentPlayback();
    expect(options.resumeTimeRef.current).toBe(0);
    expect(options.resumeModeRef.current).toBeNull();
    expect(options.setPlaybackRetryNonce).toHaveBeenCalledTimes(2);
  });
});

describe('useSourceSwitch 提交新源后的页面同步', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetProbes();
    localStorage.clear();
    mockGetVodRuntimeSourceUrl.mockReset();
    mockGetVodRuntimeSourceUrl.mockReturnValue(null);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    window.history.replaceState(
      { marker: 'next-router-state' },
      '',
      '/play?source=a&id=a-id&title=%E6%B5%8B%E8%AF%95%E5%89%A7&year=2024&stitle=%E6%B5%8B%E8%AF%95&prefer=true&tab=reviews&returnTo=%2Fsearch%3Fq%3Dx',
    );
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('地址栏改为新源的短路径，只保留未消费的一次性参数，不沿用旧路由状态', async () => {
    const { result } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        { ...createSource('b', THREE_EPISODES), title: '测试剧 国语' },
      ],
    });

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧 国语');
    });

    expect(window.location.pathname).toBe('/play/b/b-id');
    expect(window.location.search).toBe('?tab=reviews');
    // returnTo 移出地址后仍归当前播放页，刷新后返回按钮可用
    expect(readPlayReturnTo('/play/b/b-id')).toBe('/search?q=x');
    // 带着旧路由状态时 Next 不同步新地址，之后的路由更新会把地址改回旧源
    expect(window.history.state).toBeNull();
  });

  it('自动换源同样同步地址，拒绝换源时地址保持当前源', async () => {
    localStorage.setItem(AUTO_SWITCH_SOURCE_STORAGE_KEY, 'true');
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createSource('b', THREE_EPISODES),
        createSource('short', ['第1集']),
      ],
    });

    await act(async () => {
      await result.current.handleSourceChange('short', 'short-id', '测试剧');
    });
    expect(options.setCurrentSource).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/play');

    act(() => {
      expect(result.current.handleLoadingTimeout()).toBe(true);
    });
    await waitFor(() => expect(options.currentSourceRef.current).toBe('b'));
    expect(window.location.pathname).toBe('/play/b/b-id');
  });

  it('换源的程序性暂停不留下 Artplayer 的暂停提示', async () => {
    const { video } = createLoadingVideo();
    const { result, player } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createSource('b', THREE_EPISODES),
      ],
      video,
    });
    // 与 Artplayer 的 pause() 一致：暂停时同步弹出提示
    player?.pause.mockImplementation(() => {
      player.notice.show = '暂停';
    });

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });

    expect(player?.pause).toHaveBeenCalled();
    expect(player?.notice.show).toBe('');
  });

  it('换到短剧源时不继承外部弹幕映射', async () => {
    writeDanmakuEpisodeId('a:a-id:2', 4242);
    const { result } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        { ...createSource('b', THREE_EPISODES), class: '短剧,古装仙侠' },
      ],
    });
    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    expect(readDanmakuEpisodeId('b:b-id:2')).toBeNull();
  });

  it('换到同一集的其他源时沿用已匹配的弹幕剧集，目标源已有映射时不覆盖', async () => {
    writeDanmakuEpisodeId('a:a-id:2', 4242);
    writeDanmakuEpisodeSearchTitle('a:a-id:2', '测试剧 第二季');
    writeDanmakuEpisodeId('c:c-id:2', 777);
    const { result } = setupHook({
      availableSources: ['a', 'b', 'c'].map((source) =>
        createSource(source, THREE_EPISODES),
      ),
    });

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    expect(readDanmakuEpisodeId('b:b-id:2')).toBe(4242);
    expect(readDanmakuEpisodeSearchTitle('b:b-id:2')).toBe('测试剧 第二季');

    await act(async () => {
      await result.current.handleSourceChange('c', 'c-id', '测试剧');
    });
    expect(readDanmakuEpisodeId('c:c-id:2')).toBe(777);
  });

  it('目标集尚未起播时换源沿用目标集恢复点，不取上一集留在播放器上的时间', async () => {
    const { video } = createLoadingVideo();
    const { result, options } = setupHook({
      availableSources: ['a', 'b'].map((key) =>
        createSource(key, THREE_EPISODES),
      ),
      video,
      playerCurrentTime: 900,
    });
    // 继续观看恢复到其他集后原源起播失败：清进度标记仍在，恢复点是目标集的历史进度
    options.clearTargetEpisodeProgressRef.current = true;
    options.resumeTimeRef.current = 792;
    options.resumeModeRef.current = 'history';

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });

    expect(options.setCurrentSource).toHaveBeenCalledWith('b');
    expect(options.resumeTimeRef.current).toBe(792);
    expect(options.resumeModeRef.current).toBe('forced');
  });

  it('切集后目标集尚未起播时换源从头播放', async () => {
    const { video } = createLoadingVideo();
    const { result, options } = setupHook({
      availableSources: ['a', 'b'].map((key) =>
        createSource(key, THREE_EPISODES),
      ),
      video,
      playerCurrentTime: 900,
    });
    options.clearTargetEpisodeProgressRef.current = true;
    options.resumeTimeRef.current = 0;

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });

    expect(options.setCurrentSource).toHaveBeenCalledWith('b');
    expect(options.resumeTimeRef.current).toBe(0);
    expect(options.resumeModeRef.current).toBe('forced');
  });

  it('新源对应的不是同一集时不沿用弹幕剧集', async () => {
    writeDanmakuEpisodeId('a:a-id:2', 4242);
    const { result, options } = setupHook({
      availableSources: [
        createSource('a', THREE_EPISODES),
        createSource('b', ['第1集', '第2集', '第5集']),
      ],
    });
    options.clearTargetEpisodeProgressRef.current = true;

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    expect(options.setCurrentSource).toHaveBeenCalledWith('b');
    expect(options.setCurrentEpisodeIndex).toHaveBeenCalledWith(2);
    expect(readDanmakuEpisodeId('b:b-id:2')).toBeNull();
  });
});

describe('useSourceSwitch 候选可直接起播时详情改为后台刷新', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetProbes();
    localStorage.clear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function appliedDetail(
    options: ReturnType<typeof setupHook>['options'],
  ): SearchResult | null {
    const update = (options.setDetail as jest.Mock).mock.calls.at(-1)?.[0];
    return typeof update === 'function'
      ? update(options.detailRef.current)
      : update;
  }

  it('候选已能确认同一集时不等详情直接提交新源', async () => {
    const { result, options } = setupHook({
      availableSources: ['a', 'b'].map((key) =>
        createSource(key, THREE_EPISODES),
      ),
    });
    const releaseDetail = holdNextDetailFetch();
    jest.mocked(holdBackgroundSourceProbes).mockClear();

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });

    expect(holdBackgroundSourceProbes).toHaveBeenCalledTimes(1);
    expect(options.currentSourceRef.current).toBe('b');
    expect(options.setCurrentEpisodeIndex).toHaveBeenCalledWith(2);
    expect(fetchedDetailUrls()).toEqual(['/api/detail?source=b&id=b-id']);

    releaseDetail();
    await Promise.resolve();
    await Promise.resolve();
    // 详情与候选一致时不再改动页面
    expect(options.setDetail).toHaveBeenCalledTimes(1);
    expect(options.setCurrentEpisodeIndex).toHaveBeenCalledTimes(1);
  });

  it('后台详情的当前集地址变化时换成新详情', async () => {
    const refreshed = createSource('b', THREE_EPISODES);
    refreshed.episodes[2] = 'https://b.example/new-2.m3u8';
    const { result, options } = setupHook({
      availableSources: ['a', 'b'].map((key) =>
        createSource(key, THREE_EPISODES),
      ),
      fullDetails: { 'b-b-id': refreshed },
    });

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });

    await waitFor(() => expect(options.setDetail).toHaveBeenCalledTimes(2));
    expect(appliedDetail(options)?.episodes[2]).toBe(
      'https://b.example/new-2.m3u8',
    );
    expect(options.setCurrentEpisodeIndex).toHaveBeenLastCalledWith(2);
    expect(options.setAvailableSources).toHaveBeenCalled();
  });

  it('后台详情缺当前集时保留已提交的候选，不在起播中途跳集', async () => {
    const { result, options } = setupHook({
      availableSources: ['a', 'b'].map((key) =>
        createSource(key, THREE_EPISODES),
      ),
      fullDetails: { 'b-b-id': createSource('b', ['第1集', '第2集']) },
    });

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    await Promise.resolve();

    expect(options.currentSourceRef.current).toBe('b');
    expect(options.setDetail).toHaveBeenCalledTimes(1);
    expect(options.setCurrentEpisodeIndex).toHaveBeenCalledTimes(1);
  });

  it('新的播放意图中止后台详情刷新', async () => {
    const { result } = setupHook({
      availableSources: ['a', 'b'].map((key) =>
        createSource(key, THREE_EPISODES),
      ),
    });
    const detailSignal = hangNextDetailFetch();

    await act(async () => {
      await result.current.handleSourceChange('b', 'b-id', '测试剧');
    });
    expect(detailSignal()?.aborted).toBe(false);

    act(() => {
      result.current.resetAutoSourceSwitch();
    });
    expect(detailSignal()?.aborted).toBe(true);
  });

  it('线路 2 单集电影换到单集源不误拒并保留播放进度', async () => {
    const ganfanMovie: SearchResult = {
      id: 'ganfan-id',
      title: '测试电影',
      poster: '',
      episodes: [
        'https://ganfan.example/line1.m3u8',
        'https://ganfan.example/line2.m3u8',
        'https://ganfan.example/line3.m3u8',
      ],
      episodes_titles: ['正片', '正片', '正片'],
      source: 'ganfan',
      source_name: '干饭',
      year: '2026',
      episode_group_kind: 'lines',
      episode_groups: [
        { label: '线路1', count: 1 },
        { label: '线路2', count: 1 },
        { label: '线路3', count: 1 },
      ],
    };
    const singleMovie = createSource('ffzy', ['HD']);
    const { video } = createLoadingVideo();
    const { result, options } = setupHook({
      availableSources: [ganfanMovie, singleMovie],
      video,
      playerCurrentTime: 620,
    });
    options.currentEpisodeIndex = 1;
    options.currentEpisodeIndexRef.current = 1;

    await act(async () => {
      await result.current.handleSourceChange('ffzy', 'ffzy-id', '测试电影');
    });

    expect(options.currentSourceRef.current).toBe('ffzy');
    expect(options.setCurrentEpisodeIndex).toHaveBeenCalledWith(0);
    expect(options.resumeTimeRef.current).toBe(620);
    expect(options.setSourceSearchError).not.toHaveBeenCalled();
  });

  it('多集线路源缺集时拒绝换源并提示，线路组首手动换源不被误拒，季分组第 2 季首集缺集仍被拒绝', async () => {
    const groupedSource: SearchResult = {
      id: 'ganfan-id',
      title: '测试剧',
      poster: '',
      episodes: [
        'https://ganfan.example/1.m3u8',
        'https://ganfan.example/2.m3u8',
        'https://ganfan.example/3.m3u8',
        'https://ganfan.example/4.m3u8',
        'https://ganfan.example/5.m3u8',
        'https://ganfan.example/6.m3u8',
      ],
      episodes_titles: ['第1集', '第2集', '第3集', '第1集', '第2集', '第3集'],
      source: 'ganfan',
      source_name: '干饭',
      year: '2026',
      episode_group_kind: 'lines',
      episode_groups: [
        { label: '线路1', count: 3 },
        { label: '线路2', count: 3 },
      ],
    };
    const shortTarget = createSource('ffzy', ['第1集', '第2集']);
    const { result, options } = setupHook({
      availableSources: [groupedSource, shortTarget],
    });
    // 停在线路 2 第 3 集（全局索引 5）
    options.currentEpisodeIndex = 5;
    options.currentEpisodeIndexRef.current = 5;

    await act(async () => {
      await result.current.handleSourceChange('ffzy', 'ffzy-id', '测试剧');
    });

    expect(options.currentSourceRef.current).toBe('ganfan');
    expect(options.setSourceSearchError).toHaveBeenCalledWith(
      '该源没有当前这一集，已保留当前播放',
    );

    // 停在线路 2 第 1 集（全局索引 3）手动换到只有第 6、7 集的源：按第一集放行，不拒绝
    const laterEpisodesTarget = createSource('bdzy', ['第6集', '第7集']);
    const second = setupHook({
      availableSources: [groupedSource, laterEpisodesTarget],
    });
    second.options.currentEpisodeIndex = 3;
    second.options.currentEpisodeIndexRef.current = 3;

    await act(async () => {
      await second.result.current.handleSourceChange(
        'bdzy',
        'bdzy-id',
        '测试剧',
      );
    });

    expect(second.options.currentSourceRef.current).toBe('bdzy');
    expect(second.options.setCurrentEpisodeIndex).toHaveBeenCalledWith(0);
    expect(second.options.setSourceSearchError).not.toHaveBeenCalled();

    // 季分组第 2 季首集（全局索引 3）换到只有第 1、2 集的源：仍按非首集拒绝，不静默跳到第 1 集
    const seasonsSource: SearchResult = {
      ...groupedSource,
      source: 'xgcartoon',
      id: 'xg-id',
      episodes_titles: ['第1集', '第2集', '第3集', '第4集', '第5集', '第6集'],
      episode_group_kind: 'seasons',
      episode_groups: [
        { label: '第一季', count: 3 },
        { label: '第二季', count: 3 },
      ],
    };
    const third = setupHook({
      availableSources: [seasonsSource, shortTarget],
    });
    third.options.currentEpisodeIndex = 3;
    third.options.currentEpisodeIndexRef.current = 3;

    await act(async () => {
      await third.result.current.handleSourceChange(
        'ffzy',
        'ffzy-id',
        '测试剧',
      );
    });

    expect(third.options.currentSourceRef.current).toBe('xgcartoon');
    expect(third.options.setSourceSearchError).toHaveBeenCalledWith(
      '该源没有当前这一集，已保留当前播放',
    );
  });
});
