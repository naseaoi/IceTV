import { act, render, renderHook, screen } from '@testing-library/react';
import { createElement } from 'react';

import { SourcesTab } from '@/features/play/components/EpisodeSelector/SourcesTab';
import type { PlaybackRequestMode } from '@/features/play/hooks/usePlayPageState';
import { useSourceSwitch } from '@/features/play/hooks/useSourceSwitch';
import {
  createFragmentMemoryCache,
  withFragmentMemoryCache,
} from '@/features/play/lib/fragmentMemoryCache';
import { resolveLazyEpisodeUrl } from '@/features/play/lib/lazyEpisode';
import { PLAYBACK_STALL_CONFIRMATION_DELAY_MS } from '@/features/play/lib/playbackStallRecovery';
import { getVodStartupProgress } from '@/features/play/lib/playerLoading';
import { isSourceServerUnavailable } from '@/features/play/lib/relayFailureMemory';
import {
  getSnapshot,
  resetProbes,
  writePlayerInfo,
} from '@/features/play/lib/sourceProbeStore';
import {
  createVodM3u8Loader,
  getVodRuntimeSourceUrl,
  isVodRuntimeWaitingForResource,
  pauseIfVodRuntimeReleased,
  registerVodNativeRuntime,
  VOD_ROUTE_STARTED_EVENT,
} from '@/features/play/lib/vodHlsRuntime';
import { createVodPlaybackIntent } from '@/features/play/lib/vodPlaybackIntent';
import { buildVodProxyUrl } from '@/features/play/lib/vodProxyUrl';
import { resolveVodStartupTimeouts } from '@/features/play/lib/vodSourcePlaybackPolicy';
import { getManagedVideo, runManagedVideoCleanup } from '@/lib/player-runtime';
import {
  HLS_FATAL_MEDIA_RECOVERY_LIMIT,
  HLS_FATAL_NETWORK_RECOVERY_DELAYS_MS,
} from '@/lib/player-utils';
import { readSourceWorkFailures } from '@/lib/source-work-failures';
import type { SearchResult, SourcePlayFailureKind } from '@/lib/types';

const mockIsServerProxy = jest.fn<boolean, [string, string | undefined]>();
const mockShouldAutoFallbackToServer = jest.fn<boolean, [string]>();
const mockClearSourceProxyOverride = jest.fn();
const mockReportSourceRouteStat = jest.fn();
const mockReportSourcePlayOutcome = jest.fn();

jest.mock('@/lib/proxy-modes', () => ({
  clearSourceProxyOverride: (...args: unknown[]) =>
    mockClearSourceProxyOverride(...args),
  getSourcePlaybackRoute: (sourceKey: string, rawUrl?: string) => ({
    useServerProxy: mockIsServerProxy(sourceKey, rawUrl),
    directManifest: false,
    allowAutoFallback: mockShouldAutoFallbackToServer(sourceKey),
  }),
  rememberSourceServerProxy: jest.fn(),
  shouldAutoFallbackToServer: (sourceKey: string) =>
    mockShouldAutoFallbackToServer(sourceKey),
}));

jest.mock('@/lib/source-route-stats.client', () => ({
  reportSourcePlayOutcome: (...args: unknown[]) =>
    mockReportSourcePlayOutcome(...args),
  reportSourceRouteStat: (...args: unknown[]) =>
    mockReportSourceRouteStat(...args),
}));

type LoaderOptions = Parameters<typeof createVodM3u8Loader>[0];
type HlsListener = (event: string, data: unknown) => void;

class FakeLoader {
  load = jest.fn();
}

class FakeHls {
  static Events = {
    ERROR: 'hlsError',
    FRAG_LOADED: 'hlsFragLoaded',
    FRAG_LOADING: 'hlsFragLoading',
    FRAG_BUFFERED: 'hlsFragBuffered',
    LEVEL_LOADED: 'hlsLevelLoaded',
    LEVEL_SWITCHED: 'hlsLevelSwitched',
    MANIFEST_PARSED: 'hlsManifestParsed',
  };

  static ErrorTypes = {
    NETWORK_ERROR: 'networkError',
    MEDIA_ERROR: 'mediaError',
    OTHER_ERROR: 'otherError',
  };

  static ErrorDetails = {
    BUFFER_FULL_ERROR: 'bufferFullError',
  };

  static DefaultConfig: {
    loader: new () => { load: (...args: unknown[]) => void };
  } = { loader: FakeLoader };

  static created = 0;

  config: Record<string, unknown>;
  levels: unknown[] = [];
  loadingEnabled = true;
  inFlightFragments: Record<string, { frag: unknown; state: string }> = {
    main: { frag: null, state: 'IDLE' },
  };
  loadSource = jest.fn();
  attachMedia = jest.fn();
  startLoad = jest.fn();
  stopLoad = jest.fn();
  destroy = jest.fn();
  recoverMediaError = jest.fn();
  swapAudioCodec = jest.fn();
  private readonly listeners = new Map<string, Set<HlsListener>>();

  constructor(config: Record<string, unknown>) {
    this.config = { ...config };
    FakeHls.created += 1;
  }

  on(event: string, listener: HlsListener) {
    const listeners = this.listeners.get(event) ?? new Set<HlsListener>();
    listeners.add(listener);
    this.listeners.set(event, listeners);
  }

  off(event: string, listener: HlsListener) {
    this.listeners.get(event)?.delete(listener);
  }

  emit(event: string, data: unknown) {
    [...(this.listeners.get(event) ?? [])].forEach((listener) =>
      listener(event, data),
    );
  }
}

const EPISODE_1 = 'https://cdn.example/ep1/index.m3u8';
const EPISODE_2 = 'https://cdn.example/ep2/index.m3u8';

const DETAIL: SearchResult = {
  id: 'demo-id',
  title: '测试剧',
  poster: '',
  episodes: [EPISODE_1, EPISODE_2],
  episodes_titles: ['第1集', '第2集'],
  source: 'demo',
  source_name: 'Demo',
  year: '2024',
};

const NON_FATAL_FRAG_ERROR = {
  type: FakeHls.ErrorTypes.NETWORK_ERROR,
  details: 'fragLoadError',
  fatal: false,
  response: { code: 502 },
};

const FATAL_MANIFEST_ERROR = {
  type: FakeHls.ErrorTypes.NETWORK_ERROR,
  details: 'manifestLoadError',
  fatal: true,
  response: { code: 404 },
};

const FRAG_LOADED = {
  frag: {
    level: 0,
    url: 'https://cdn.example/ep1/seg-1.ts',
    stats: { loaded: 1024, total: 1024, loading: { first: 0, end: 100 } },
  },
};

function mainFragment(sn: number) {
  return {
    sn,
    type: 'main',
    level: 0,
    url: `https://cdn.example/ep1/seg-${sn}.ts`,
    stats: { loaded: 1024, total: 1024, loading: { first: 0, end: 100 } },
  };
}

function fatalFragError(sn: number) {
  return {
    type: FakeHls.ErrorTypes.NETWORK_ERROR,
    details: 'fragLoadError',
    fatal: true,
    frag: mainFragment(sn),
    response: { code: 0 },
  };
}

const NATIVE_URL = 'https://cdn.example/movie.mp4';

const createdVideos: HTMLVideoElement[] = [];

function createVideo() {
  const video = document.createElement('video');
  video.pause = jest.fn();
  createdVideos.push(video);
  return video;
}

function getFakeHls(video: HTMLVideoElement) {
  return getManagedVideo(video).hls as unknown as FakeHls;
}

function setupRuntime() {
  const setError = jest.fn();
  const setIsVideoLoading = jest.fn();
  const setRealtimeLoadSpeed = jest.fn();
  const onPlaybackRecoveryExhausted = jest.fn<
    boolean,
    [string, SourcePlayFailureKind]
  >(() => false);
  const options: LoaderOptions = {
    Hls: FakeHls,
    artPlayerRef: { current: null },
    blockAdEnabledRef: { current: false },
    detailRef: { current: DETAIL },
    playbackInfoContext: {
      source: DETAIL.source,
      id: DETAIL.id,
      videoUrl: EPISODE_1,
    },
    playbackRequestModeRef: { current: 'episode' as PlaybackRequestMode },
    resumeTimeRef: { current: null },
    resumeModeRef: { current: null },
    allowAutoResumeRef: { current: true },
    stableCurrentTimeRef: { current: 0 },
    loadingSessionRef: {
      current: {
        pendingInitialResumeTarget: null,
        playbackStartNotified: false,
      },
    },
    setError,
    setIsVideoLoading,
    setRealtimeLoadSpeed,
    onSourceProxyFallbackStarted: jest.fn(),
    onPlaybackRecoveryExhausted,
  };
  return {
    options,
    load: (video: HTMLVideoElement, url: string) => {
      options.artPlayerRef.current ??= { video, isDestroy: false } as any;
      return createVodM3u8Loader(options)(video, url);
    },
    setError,
    setIsVideoLoading,
    setRealtimeLoadSpeed,
    onPlaybackRecoveryExhausted,
  };
}

function connectSourceSwitch(runtime: ReturnType<typeof setupRuntime>) {
  const options: Parameters<typeof useSourceSwitch>[0] = {
    ...runtime.options,
    availableSources: [DETAIL],
    sourceSearchLoading: false,
    precomputedVideoInfo: new Map(),
    currentEpisodeIndex: 0,
    currentSourceRef: { current: DETAIL.source },
    currentIdRef: { current: DETAIL.id },
    currentEpisodeIndexRef: { current: 0 },
    skipConfigRef: { current: { enable: false, intro_time: 0, outro_time: 0 } },
    clearTargetEpisodeProgressRef: { current: false },
    sourceSwitchEpisodeAnchorRef: { current: null },
    playbackIntentRef: { current: createVodPlaybackIntent() },
    pendingSourceSwitchCleanupRef: { current: null },
    sourceChangeRequestIdRef: { current: 0 },
    videoUrlRef: { current: EPISODE_1 },
    setVideoUrl: jest.fn(),
    setVideoTitle: jest.fn(),
    setVideoYear: jest.fn(),
    setVideoCover: jest.fn(),
    setVideoDoubanId: jest.fn(),
    setCurrentSource: jest.fn(),
    setCurrentId: jest.fn(),
    setDetail: jest.fn(),
    setCurrentEpisodeIndex: jest.fn(),
    setAvailableSources: jest.fn(),
    setVideoLoadingStage: jest.fn(),
    setVideoLoadingAttempt: jest.fn(),
    setPlaybackRetryNonce: jest.fn(),
    setSourceSearchError: jest.fn(),
    registerSkipConfigMigration: jest.fn().mockResolvedValue(true),
    cleanupPlayer: jest.fn(),
    onPlaybackStartFailed: jest.fn(),
  };
  const hook = renderHook(() => useSourceSwitch(options));
  runtime.options.playbackIntentRef = options.playbackIntentRef;
  runtime.options.onPlaybackResourceDeferred = () =>
    hook.result.current.handlePlaybackResourceDeferred();
  return { ...hook, options };
}

describe('vodHlsRuntime 运行时释放', () => {
  it.each([401, 403, 404, 410, 408, 504])(
    'HLS 源级最终 HTTP %s 失败在自动换源前写入旧源',
    (status) => {
      const runtime = setupRuntime();
      runtime.options.playbackRouteRef = {
        current: {
          useServerProxy: true,
          directManifest: false,
          allowAutoFallback: false,
        },
      };
      const key = `${DETAIL.source}-${DETAIL.id}`;
      writePlayerInfo(key, {
        quality: '1080p',
        loadSpeed: '1 MB/s',
        pingTime: 10,
      });
      runtime.onPlaybackRecoveryExhausted.mockImplementation(() => {
        expect(getSnapshot().get(key)?.info).toMatchObject({
          hasError: true,
          failureKind:
            status === 408 || status === 504
              ? 'timeout'
              : status < 404
                ? 'forbidden'
                : 'notFound',
        });
        runtime.options.playbackInfoContext = {
          source: 'next',
          id: 'next',
          videoUrl: '',
        };
        return true;
      });
      const video = createVideo();
      runtime.load(video, EPISODE_1);
      getFakeHls(video).emit(FakeHls.Events.ERROR, {
        type: 'networkError',
        details: 'manifestLoadError',
        fatal: true,
        response: { code: status },
      });
      expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
      expect(getSnapshot().has('next-next')).toBe(false);
    },
  );

  it('HLS 可恢复线路失败、离线、取消与本站资源暂缓保留旧成功结果', () => {
    const runtime = setupRuntime();
    runtime.options.playbackRouteRef = {
      current: {
        useServerProxy: false,
        directManifest: true,
        allowAutoFallback: true,
      },
    };
    const key = `${DETAIL.source}-${DETAIL.id}`;
    writePlayerInfo(key, {
      quality: '1080p',
      loadSpeed: '1 MB/s',
      pingTime: 10,
    });
    const video = createVideo();
    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    const fail = {
      type: 'networkError',
      details: 'manifestLoadError',
      fatal: true,
      response: { code: 403 },
    };
    const online = jest
      .spyOn(navigator, 'onLine', 'get')
      .mockReturnValue(false);
    hls.emit(FakeHls.Events.ERROR, fail);
    online.mockReturnValue(true);
    hls.emit(FakeHls.Events.ERROR, { ...fail, details: 'internalAbort' });
    hls.emit(FakeHls.Events.ERROR, fail);
    expect(getSnapshot().get(key)?.info.hasError).toBeUndefined();
    hls.emit(FakeHls.Events.ERROR, {
      ...fail,
      response: { code: 503 },
      networkDetails: {
        getResponseHeader: (name: string) =>
          name === 'x-icetv-resource-limited' ? '1' : null,
      },
    });
    expect(getSnapshot().get(key)?.info.hasError).toBeUndefined();
    expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
  });

  it('relay uses its manifest snapshot, reports browser samples and never falls back', () => {
    const runtime = setupRuntime();
    runtime.options.playbackRouteRef = {
      current: {
        useServerProxy: false,
        directManifest: false,
        allowAutoFallback: false,
      },
    };
    const video = createVideo();
    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    expect(hls.loadSource).toHaveBeenLastCalledWith(
      buildVodProxyUrl({
        rawUrl: EPISODE_1,
        ...runtime.options.playbackRouteRef.current!,
        sourceKey: DETAIL.source,
        playbackRequestMode: 'episode',
      }),
    );
    expect(getManagedVideo(video).__icetvUsingServerProxy).toBe(false);
    hls.emit(FakeHls.Events.FRAG_LOADED, FRAG_LOADED);
    expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
    video.dispatchEvent(new Event(VOD_ROUTE_STARTED_EVENT));
    expect(mockReportSourceRouteStat).toHaveBeenCalledWith(
      DETAIL.source,
      'browser',
      true,
      'primary',
    );
    expect(mockClearSourceProxyOverride).not.toHaveBeenCalled();
    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(hls.loadSource).toHaveBeenCalledTimes(1);
    expect(getManagedVideo(video).__icetvUsingServerProxy).toBe(false);
  });

  it.each(
    [false, true].flatMap((autoFallback) =>
      ['manifestLoadError', 'keyLoadError'].flatMap((details) =>
        [false, true].map((hostMarked) => ({
          autoFallback,
          details,
          hostMarked,
        })),
      ),
    ),
  )(
    'hands $details HTTP 403 to lazy refresh before normal recovery (auto fallback: $autoFallback, host marked: $hostMarked)',
    async ({ autoFallback, details, hostMarked }) => {
      const url = `https://refresh-${autoFallback}-${details}-${hostMarked}.example/index.m3u8`;
      mockIsServerProxy.mockReturnValue(true);
      mockShouldAutoFallbackToServer.mockReturnValue(autoFallback);
      const runtime = setupRuntime();
      let finish!: (handled: boolean) => void;
      runtime.options.onPlaybackUrlForbidden = jest.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      );
      const video = createVideo();
      runtime.load(video, url);
      const hls = getFakeHls(video);
      const forbidden = {
        type: FakeHls.ErrorTypes.NETWORK_ERROR,
        details,
        fatal: details === 'manifestLoadError',
        response: { code: 403 },
        networkDetails: {
          getResponseHeader: (name: string) =>
            hostMarked && name === 'X-IceTV-Relay-Failure'
              ? 'host-forbidden'
              : null,
        },
      };
      hls.emit(FakeHls.Events.ERROR, forbidden);
      hls.emit(FakeHls.Events.ERROR, forbidden);
      expect(runtime.options.onPlaybackUrlForbidden).toHaveBeenCalledTimes(1);
      expect(runtime.options.onPlaybackUrlForbidden).toHaveBeenCalledWith(
        url,
        expect.any(AbortSignal),
      );
      expect(isSourceServerUnavailable(DETAIL.source, url)).toBe(false);
      expect(hls.loadSource).toHaveBeenCalledTimes(1);
      expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
      expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
      finish(false);
      await Promise.resolve();
      expect(isSourceServerUnavailable(DETAIL.source, url)).toBe(hostMarked);
      if (autoFallback) {
        expect(hls.loadSource).toHaveBeenLastCalledWith(url);
        expect(hls.loadSource).toHaveBeenCalledTimes(2);
        expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
      } else {
        expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledWith(
          `networkError:${details}`,
          'forbidden',
        );
      }
    },
  );

  it.each([false, true])(
    'reloads a refreshed URL before applying a repeated host-marked 403 (auto fallback: %s)',
    async (autoFallback) => {
      mockIsServerProxy.mockReturnValue(true);
      mockShouldAutoFallbackToServer.mockReturnValue(autoFallback);
      const runtime = setupRuntime();
      const url = `https://refreshed-host-${autoFallback}.example/a?token=old`;
      const freshUrl = url.replace('old', 'new');
      runtime.options.onPlaybackUrlForbidden = jest
        .fn()
        .mockReturnValueOnce(Promise.resolve(true))
        .mockReturnValue(null);
      const video = createVideo();
      runtime.load(video, url);
      const forbidden = {
        ...FATAL_MANIFEST_ERROR,
        response: { code: 403 },
        networkDetails: {
          getResponseHeader: (name: string) =>
            name === 'X-IceTV-Relay-Failure' ? 'host-forbidden' : null,
        },
      };
      getFakeHls(video).emit(FakeHls.Events.ERROR, forbidden);
      await Promise.resolve();
      expect(isSourceServerUnavailable(DETAIL.source, freshUrl)).toBe(false);
      expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
      runtime.load(video, freshUrl);
      const hls = getFakeHls(video);
      expect(hls.loadSource.mock.calls.at(-1)?.[0]).toContain(
        encodeURIComponent(freshUrl),
      );
      hls.emit(FakeHls.Events.ERROR, forbidden);
      expect(runtime.options.onPlaybackUrlForbidden).toHaveBeenCalledTimes(2);
      expect(isSourceServerUnavailable(DETAIL.source, freshUrl)).toBe(true);
      if (autoFallback) {
        expect(hls.loadSource).toHaveBeenLastCalledWith(freshUrl);
        expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
      } else {
        expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
      }
    },
  );

  it.each([false, true])(
    'aborts a pending 403 refresh on deadline or release (released: %s)',
    (released) => {
      jest.useFakeTimers();
      mockIsServerProxy.mockReturnValue(true);
      mockShouldAutoFallbackToServer.mockReturnValue(false);
      const runtime = setupRuntime();
      const refresh = jest.fn(
        (_url: string, _signal: AbortSignal) => new Promise<boolean>(() => {}),
      );
      runtime.options.onPlaybackUrlForbidden = refresh;
      const video = createVideo();
      runtime.load(video, EPISODE_1);
      getFakeHls(video).emit(FakeHls.Events.ERROR, {
        ...FATAL_MANIFEST_ERROR,
        response: { code: 403 },
      });
      const signal = refresh.mock.calls[0][1];
      const { idleMs } = resolveVodStartupTimeouts(
        DETAIL.source,
        undefined,
        undefined,
      );
      jest.advanceTimersByTime(idleMs - 1);
      expect(signal.aborted).toBe(false);
      if (released) runManagedVideoCleanup(video);
      jest.advanceTimersByTime(1);
      expect(signal.aborted).toBe(true);
      expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(
        released ? 0 : 1,
      );
    },
  );

  it.each([
    [429, false],
    [503, false],
    [429, true],
    [503, true],
  ] as const)(
    '原地址 403 后强刷 HTTP %s 资源暂缓（读正文时离线=%s）保持等待重试',
    async (status, offlineDuringBody) => {
      jest.useFakeTimers();
      localStorage.clear();
      mockReportSourcePlayOutcome.mockClear();
      mockIsServerProxy.mockReturnValue(true);
      mockShouldAutoFallbackToServer.mockReturnValue(false);
      const runtime = setupRuntime();
      const hook = connectSourceSwitch(runtime);
      const originalFetch = global.fetch;
      const online = jest
        .spyOn(navigator, 'onLine', 'get')
        .mockReturnValue(true);
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status,
        headers: {
          get: (name: string) =>
            name === 'x-icetv-resource-limited' ? '1' : null,
        },
        json: async () => {
          expect(runtime.setRealtimeLoadSpeed).toHaveBeenLastCalledWith(
            '正在重新解析播放地址...',
          );
          if (offlineDuringBody) {
            online.mockReturnValue(false);
            window.dispatchEvent(new Event('offline'));
          }
          return { error: '资源暂缓' };
        },
      });
      let refresh: Promise<boolean | 'deferred'> | undefined;
      runtime.options.onPlaybackUrlForbidden = (_url, signal) =>
        (refresh = resolveLazyEpisodeUrl(
          DETAIL.source,
          `icetv-lazy://test/refresh-${status}`,
          { forceRefresh: true, signal },
        ).then(
          () => true,
          (error: { resourceLimited?: boolean }) =>
            error.resourceLimited ? ('deferred' as const) : false,
        ));
      try {
        const video = createVideo();
        await runtime.load(video, EPISODE_1);
        const hls = getFakeHls(video);
        await act(async () => {
          hls.emit(FakeHls.Events.ERROR, {
            ...FATAL_MANIFEST_ERROR,
            response: { code: 403 },
          });
          await refresh;
        });
        expect(global.fetch).toHaveBeenCalledWith(
          expect.stringContaining('&refresh=1'),
          expect.anything(),
        );
        expect(hook.result.current.sourceSwitchTarget).toEqual({
          source: DETAIL.source,
          id: DETAIL.id,
          status: 'deferred',
        });
        expect(runtime.setIsVideoLoading).toHaveBeenLastCalledWith(false);
        expect(runtime.setError).toHaveBeenLastCalledWith(
          '服务器繁忙，请稍后重试',
        );
        expect(runtime.setRealtimeLoadSpeed).toHaveBeenLastCalledWith('');
        expect(getVodRuntimeSourceUrl(video)).toBeNull();
        expect(getVodStartupProgress(video)).toBeNull();
        expect(video.pause).toHaveBeenCalled();
        online.mockReturnValue(true);
        act(() => {
          window.dispatchEvent(new Event('online'));
          jest.advanceTimersByTime(120_000);
          expect(hook.result.current.handleLoadingTimeout()).toBe(true);
        });
        expect(getSnapshot().has(`${DETAIL.source}-${DETAIL.id}`)).toBe(false);
        expect(readSourceWorkFailures().size).toBe(0);
        expect(mockReportSourcePlayOutcome).not.toHaveBeenCalled();
        expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
        expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
        expect(hook.options.onPlaybackStartFailed).not.toHaveBeenCalled();
        expect(hook.options.setCurrentSource).not.toHaveBeenCalled();
        expect(hls.loadSource).toHaveBeenCalledTimes(1);
      } finally {
        hook.unmount();
        global.fetch = originalFetch;
      }
    },
  );

  it('re-checks a stall that began during a 429 backoff once the backoff ends', async () => {
    jest.useFakeTimers();
    const runtime = setupRuntime();
    let capturedConfig: any;
    let capturedCallbacks: any;
    class RetryLoader {
      load(_context: unknown, config: unknown, callbacks: unknown) {
        capturedConfig = config;
        capturedCallbacks = callbacks;
      }
      getResponseHeader(name: string) {
        return name === 'retry-after' ? '2' : null;
      }
      abort() {}
    }
    runtime.options.playbackIntentRef = {
      current: createVodPlaybackIntent(),
    };
    runtime.options.Hls = class extends FakeHls {
      static DefaultConfig = { loader: RetryLoader };
    };
    runtime.options.blockAdEnabledRef.current = true;
    const video = createVideo();
    await runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    runtime.options.loadingSessionRef.current.playbackStartNotified = true;
    // 卡在距下一缓冲段 0.8 秒的空洞前，且媒体已缺少后续帧。
    const ranges: Array<[number, number]> = [
      [0, 10],
      [10.8, 60],
    ];
    Object.defineProperties(video, {
      paused: { value: false },
      readyState: { value: HTMLMediaElement.HAVE_CURRENT_DATA },
      buffered: {
        value: {
          length: ranges.length,
          start: (i: number) => ranges[i][0],
          end: (i: number) => ranges[i][1],
        },
      },
    });
    video.currentTime = 10;
    video.dispatchEvent(new Event('playing'));
    const Loader = hls.config.loader as typeof RetryLoader;
    new Loader().load(
      { url: 'https://cdn.example/segment.ts' },
      { loadPolicy: { errorRetry: null } },
      { onSuccess: () => undefined },
    );
    const retry = capturedConfig.loadPolicy.errorRetry;
    expect(retry.shouldRetry(retry, 0, false, { code: 429 }, false)).toBe(true);
    expect(isVodRuntimeWaitingForResource(video)).toBe(true);
    video.dispatchEvent(new Event('waiting'));
    jest.advanceTimersByTime(PLAYBACK_STALL_CONFIRMATION_DELAY_MS);
    expect(video.currentTime).toBe(10);

    capturedCallbacks.onSuccess({ data: '' }, {}, {}, null);
    expect(isVodRuntimeWaitingForResource(video)).toBe(false);
    jest.advanceTimersByTime(PLAYBACK_STALL_CONFIRMATION_DELAY_MS);
    expect(video.currentTime).toBeCloseTo(10.85);
  });

  it.each([false, true])(
    '429 retries preserve playbackStarted=%s and only pause an active startup budget',
    async (started) => {
      jest.useFakeTimers();
      const runtime = setupRuntime();
      let capturedConfig: any;
      let capturedCallbacks: any;
      class RetryLoader {
        load(_context: unknown, config: unknown, callbacks: unknown) {
          capturedConfig = config;
          capturedCallbacks = callbacks;
        }
        getResponseHeader(name: string) {
          return name === 'retry-after' ? '2' : null;
        }
        abort() {}
      }
      runtime.options.playbackIntentRef = {
        current: createVodPlaybackIntent(),
      };
      runtime.options.Hls = class extends FakeHls {
        static DefaultConfig = { loader: RetryLoader };
      };
      runtime.options.blockAdEnabledRef.current = true;
      const video = createVideo();
      await runtime.load(video, EPISODE_1);
      const hls = getFakeHls(video);
      runtime.options.loadingSessionRef.current.playbackStartNotified = started;
      if (started) {
        Object.defineProperties(video, {
          paused: { value: false },
          readyState: { value: HTMLMediaElement.HAVE_ENOUGH_DATA },
          buffered: { value: { length: 1, start: () => 0, end: () => 60 } },
        });
        video.dispatchEvent(new Event('playing'));
      }
      const initialProgress = getVodStartupProgress(video);
      const Loader = hls.config.loader as typeof RetryLoader;
      const loader = new Loader();
      loader.load(
        { url: 'https://cdn.example/segment.ts' },
        {
          loadPolicy: { errorRetry: null },
        },
        {
          onError: () =>
            hls.emit(FakeHls.Events.ERROR, {
              ...NON_FATAL_FRAG_ERROR,
              response: { code: 429 },
            }),
        },
      );
      const retry = capturedConfig.loadPolicy.errorRetry;
      const before = getVodStartupProgress(video)!.startedAt;
      for (let count = 0; count < 3; count++) {
        expect(
          retry.shouldRetry(retry, count, false, { code: 429 }, false),
        ).toBe(true);
        expect(isVodRuntimeWaitingForResource(video)).toBe(true);
        video.dispatchEvent(new Event('waiting'));
        if (started) {
          video.currentTime += 2;
          video.dispatchEvent(new Event('timeupdate'));
        }
        jest.advanceTimersByTime(2000);
        getVodStartupProgress(video);
      }
      if (started) {
        expect(runtime.setIsVideoLoading).not.toHaveBeenCalledWith(true);
        expect(runtime.setRealtimeLoadSpeed).not.toHaveBeenCalledWith(
          '源站限流，稍后自动重试',
        );
      } else {
        expect(runtime.setIsVideoLoading).toHaveBeenLastCalledWith(true);
        expect(runtime.setRealtimeLoadSpeed).toHaveBeenCalledWith(
          '源站限流，稍后自动重试',
        );
      }
      expect(getVodStartupProgress(video)).toBe(initialProgress);
      expect(getVodStartupProgress(video)?.playbackStarted).toBe(started);
      if (started)
        expect(
          runtime.options.playbackIntentRef?.current.activeSource?.startedAt,
        ).toBeNull();
      expect(getVodStartupProgress(video)!.startedAt - before).toBeCloseTo(
        6000,
      );
      expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
      expect(hls.loadSource).toHaveBeenCalledTimes(1);
      expect(hls.startLoad).not.toHaveBeenCalled();
      capturedCallbacks.onError({ code: 429 });
      expect(isVodRuntimeWaitingForResource(video)).toBe(false);
      expect(hls.loadSource).toHaveBeenCalledTimes(2);
      expect(mockReportSourceRouteStat).toHaveBeenCalledTimes(1);
      expect(mockReportSourceRouteStat).toHaveBeenCalledWith(
        'demo',
        'browser',
        false,
        'primary',
      );
      hls.emit(FakeHls.Events.ERROR, {
        ...NON_FATAL_FRAG_ERROR,
        response: { code: 429 },
      });
      expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
      expect(runtime.setError).toHaveBeenCalledWith('当前源加载失败');
      jest.advanceTimersByTime(120_000);
      expect(hls.loadSource).toHaveBeenCalledTimes(2);
      expect(hls.startLoad).not.toHaveBeenCalled();
    },
  );

  it('backs off resource limits without route failure, freezes budgets and stops after three retries', async () => {
    jest.useFakeTimers();
    mockIsServerProxy.mockReturnValue(true);
    const runtime = setupRuntime();
    const hook = connectSourceSwitch(runtime);
    const video = createVideo();
    await runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    const busy = {
      ...FATAL_MANIFEST_ERROR,
      response: { code: 503 },
      networkDetails: {
        getResponseHeader: (name: string) =>
          name === 'x-icetv-resource-limited' ? '1' : '5',
      },
    };
    for (let i = 0; i < 3; i++) {
      const progress = getVodStartupProgress(video)!;
      const before = progress.startedAt;
      const loads = hls.loadSource.mock.calls.length;
      hls.emit(FakeHls.Events.ERROR, busy);
      jest.advanceTimersByTime(4999);
      expect(hls.loadSource).toHaveBeenCalledTimes(loads);
      expect(getVodStartupProgress(video)!.startedAt - before).toBeCloseTo(
        4999,
      );
      jest.advanceTimersByTime(1);
      expect(hls.loadSource).toHaveBeenCalledTimes(loads + 1);
    }
    act(() => hls.emit(FakeHls.Events.ERROR, busy));
    expect(hook.result.current.sourceSwitchTarget).toEqual({
      source: DETAIL.source,
      id: DETAIL.id,
      status: 'deferred',
    });
    render(
      createElement(SourcesTab, {
        availableSources: [DETAIL],
        sourceSearchLoading: false,
        sourceSearchError: null,
        currentSource: DETAIL.source,
        currentId: DETAIL.id,
        sourcePlaybackDisplay: hook.result.current.sourceSwitchTarget!,
      }),
    );
    expect(screen.getByText('等待重试')).toBeInTheDocument();
    expect(screen.queryByText('播放失败')).not.toBeInTheDocument();
    expect(runtime.setIsVideoLoading).toHaveBeenLastCalledWith(false);
    expect(runtime.setError).toHaveBeenCalledWith('服务器繁忙，请稍后重试');
    expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
    expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('cancels pending resource retries when runtime is released', async () => {
    jest.useFakeTimers();
    const runtime = setupRuntime();
    const video = createVideo();
    await runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    hls.emit(FakeHls.Events.ERROR, {
      ...FATAL_MANIFEST_ERROR,
      response: { code: 429 },
      networkDetails: {
        getResponseHeader: (name: string) =>
          name === 'x-icetv-resource-limited' ? '1' : '20',
      },
    });
    const loads = hls.loadSource.mock.calls.length;
    runManagedVideoCleanup(video);
    jest.advanceTimersByTime(30_000);
    expect(hls.loadSource).toHaveBeenCalledTimes(loads);
    expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
  });

  it('backs off mid-play resource limits and ignores stall triggers until the retry', async () => {
    jest.useFakeTimers();
    const runtime = setupRuntime();
    const video = createVideo();
    await runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    hls.levels = [{}];
    video.dispatchEvent(new Event('playing'));
    hls.emit(FakeHls.Events.ERROR, {
      ...NON_FATAL_FRAG_ERROR,
      response: { code: 503 },
      networkDetails: {
        getResponseHeader: (name: string) =>
          name === 'x-icetv-resource-limited' ? '1' : '10',
      },
    });
    video.dispatchEvent(new Event('waiting'));
    video.dispatchEvent(new Event('playing'));
    jest.advanceTimersByTime(9999);
    expect(hls.startLoad).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(hls.startLoad).toHaveBeenCalledTimes(1);
    expect(runtime.setRealtimeLoadSpeed).toHaveBeenCalledWith(
      '服务器繁忙，稍后自动重试',
    );
    expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
    expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    resetProbes();
    FakeHls.created = 0;
    mockIsServerProxy.mockReset().mockReturnValue(false);
    mockShouldAutoFallbackToServer.mockReset().mockReturnValue(true);
    jest.requireMock('@/lib/proxy-modes').rememberSourceServerProxy.mockClear();
    mockClearSourceProxyOverride.mockReset();
    mockReportSourceRouteStat.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    createdVideos.splice(0).forEach((video) => runManagedVideoCleanup(video));
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('续播目标在拉清单前写入 HLS，复用换集重设目标且不额外 startLoad', () => {
    const { load, options } = setupRuntime();
    options.resumeTimeRef.current = 1064;
    options.resumeModeRef.current = 'history';
    const video = createVideo();
    load(video, EPISODE_1);
    const hls = getFakeHls(video);
    expect(hls.config.startPosition).toBe(1064);
    hls.loadSource.mockImplementation(() => {
      expect(hls.config.startPosition).toBe(0);
    });
    options.resumeTimeRef.current = null;
    options.resumeModeRef.current = 'forced';
    load(video, EPISODE_2);
    expect(getFakeHls(video)).toBe(hls);
    expect(hls.config.startPosition).toBe(0);
    expect(hls.startLoad).not.toHaveBeenCalled();
  });

  it('禁用历史恢复时不采用历史目标，强制恢复仍采用目标', () => {
    const { load, options } = setupRuntime();
    options.resumeTimeRef.current = 500;
    options.resumeModeRef.current = 'history';
    options.allowAutoResumeRef.current = false;
    const video = createVideo();
    load(video, EPISODE_1);
    expect(getFakeHls(video).config.startPosition).toBe(0);
    options.resumeModeRef.current = 'forced';
    load(video, EPISODE_2);
    expect(getFakeHls(video).config.startPosition).toBe(500);
  });

  it('字节增长和清单完成续期，重复采样与释放后迟到事件不续期', () => {
    let now = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    const { load } = setupRuntime();
    const video = createVideo();
    load(video, EPISODE_1);
    const hls = getFakeHls(video);
    const progress = getVodStartupProgress(video)!;
    expect(progress.startedAt).toBe(0);
    now = 1000;
    hls.emit(FakeHls.Events.MANIFEST_PARSED, { levels: [] });
    expect(progress.lastProgressAt).toBe(1000);
    const frag = { stats: { loaded: 1 } };
    hls.inFlightFragments.main = { frag, state: 'FRAG_LOADING' };
    now = 2000;
    expect(getVodStartupProgress(video)?.lastProgressAt).toBe(2000);
    now = 3000;
    expect(getVodStartupProgress(video)?.lastProgressAt).toBe(2000);
    frag.stats.loaded = 50;
    expect(getVodStartupProgress(video)?.lastProgressAt).toBe(3000);
    now = 4000;
    hls.emit(FakeHls.Events.FRAG_LOADED, FRAG_LOADED);
    expect(progress.lastProgressAt).toBe(4000);
    // 起播仍暂停等第二片，新的分片统计对象继续为无进展窗口续期。
    const nextFrag = { stats: { loaded: 100 } };
    hls.inFlightFragments.main = { frag: nextFrag, state: 'FRAG_LOADING' };
    now = 4500;
    expect(getVodStartupProgress(video)?.lastProgressAt).toBe(4500);
    expect(progress.startedAt).toBe(0);
    runManagedVideoCleanup(video);
    now = 5000;
    hls.emit(FakeHls.Events.FRAG_LOADED, FRAG_LOADED);
    expect(progress.lastProgressAt).toBe(4500);
    expect(getVodStartupProgress(video)).toBeNull();
  });

  it('服务端回落共用总预算并保留续播初始加载位置', () => {
    let now = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    const { load, options } = setupRuntime();
    options.resumeTimeRef.current = 1064;
    options.resumeModeRef.current = 'history';
    const video = createVideo();
    load(video, EPISODE_1);
    const first = getVodStartupProgress(video);
    now = 15_000;
    expect(getManagedVideo(video).__icetvSwitchToServerProxy?.('timeout')).toBe(
      true,
    );
    expect(getVodStartupProgress(video)).not.toBe(first);
    expect(getVodStartupProgress(video)?.startedAt).toBe(first?.startedAt);
    expect(getFakeHls(video).config.startPosition).toBe(1064);
    expect(getFakeHls(video).startLoad).not.toHaveBeenCalled();
  });

  it('播放中 HLS 回落进入页面加载等待并以新的恢复起点计时', () => {
    const { options, setIsVideoLoading } = setupRuntime();
    options.playbackIntentRef = { current: createVodPlaybackIntent() };
    const now = jest.spyOn(performance, 'now').mockReturnValue(0);
    const video = createVideo();
    options.artPlayerRef.current = { video, isDestroy: false } as any;
    createVodM3u8Loader(options)(video, EPISODE_1);
    video.dispatchEvent(new Event('playing'));
    now.mockReturnValue(300_000);
    getFakeHls(video).emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(setIsVideoLoading).toHaveBeenLastCalledWith(true);
    expect(options.onSourceProxyFallbackStarted).toHaveBeenCalledTimes(1);
    expect(getVodStartupProgress(video)?.startedAt).toBe(300_000);
    video.dispatchEvent(new Event('playing'));
    expect(
      options.playbackIntentRef.current.activeSource?.startedAt,
    ).toBeNull();
  });

  it('原生运行时重新登记时释放旧回落入口与进度监听', () => {
    const video = createVideo();
    registerVodNativeRuntime(video, NATIVE_URL);
    const oldProgress = getVodStartupProgress(video)!;
    getManagedVideo(video).__icetvSwitchToServerProxy = jest.fn(() => true);
    registerVodNativeRuntime(video, `${NATIVE_URL}?next=1`);
    expect(getManagedVideo(video).__icetvSwitchToServerProxy).toBeNull();
    const now = jest.spyOn(performance, 'now').mockReturnValue(300_000);
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(oldProgress.lastProgressAt).not.toBe(300_000);
    expect(getVodStartupProgress(video)?.lastProgressAt).toBe(300_000);
    now.mockRestore();
  });

  it('成功播放后换源开启恢复预算，保留原意图尝试集合', () => {
    const { options } = setupRuntime();
    options.playbackIntentRef = { current: createVodPlaybackIntent() };
    const load = (video: HTMLVideoElement, url: string) => {
      options.artPlayerRef.current ??= { video, isDestroy: false } as any;
      createVodM3u8Loader(options)(video, url);
    };
    const now = jest.spyOn(performance, 'now').mockReturnValue(0);
    const video = createVideo();
    load(video, EPISODE_1);
    now.mockReturnValue(300_000);
    video.dispatchEvent(new Event('playing'));
    load(video, EPISODE_2);
    expect(getVodStartupProgress(video)?.startedAt).toBe(300_000);
    expect(
      options.playbackIntentRef.current.activeSource?.triedRoutes.size,
    ).toBe(1);
  });

  it('A 两路失败后 B 仍可直连回落代理，回落不占换源名额', () => {
    const { options, onPlaybackRecoveryExhausted } = setupRuntime();
    options.playbackIntentRef = { current: createVodPlaybackIntent() };
    const video = createVideo();
    options.artPlayerRef.current = { video, isDestroy: false } as any;
    createVodM3u8Loader(options)(video, EPISODE_1);
    const hls = getFakeHls(video);
    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(options.playbackIntentRef.current.attempts).toBe(0);
    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
    options.detailRef.current = { ...DETAIL, source: 'b', id: 'b-id' };
    options.playbackIntentRef.current.attempts = 3;
    const now = jest.spyOn(performance, 'now').mockReturnValue(59_750);
    createVodM3u8Loader(options)(video, EPISODE_2);
    expect(getVodStartupProgress(video)?.startedAt).toBe(59_750);
    now.mockReturnValue(60_000);
    getFakeHls(video).emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(getManagedVideo(video).__icetvUsingServerProxy).toBe(true);
    expect(options.playbackIntentRef.current.attempts).toBe(3);
    expect(
      options.playbackIntentRef.current.activeSource?.triedRoutes.size,
    ).toBe(2);
    video.dispatchEvent(new Event('playing'));
    expect(
      options.playbackIntentRef.current.activeSource?.startedAt,
    ).toBeNull();
  });

  it('加载后登记运行时对应的地址，释放后清除登记和服务端回退入口', () => {
    const { load } = setupRuntime();
    const video = createVideo();

    load(video, EPISODE_1);
    expect(getVodRuntimeSourceUrl(video)).toBe(EPISODE_1);
    expect(getManagedVideo(video).__icetvSwitchToServerProxy).toEqual(
      expect.any(Function),
    );

    runManagedVideoCleanup(video);
    expect(getVodRuntimeSourceUrl(video)).toBeNull();
    expect(getManagedVideo(video).__icetvSwitchToServerProxy).toBeNull();
  });

  it('释放后下一集仍复用同一个 hls 实例加载，登记切到新地址', () => {
    const { load } = setupRuntime();
    const video = createVideo();
    load(video, EPISODE_1);
    const hls = getFakeHls(video);

    hls.stopLoad();
    runManagedVideoCleanup(video);
    load(video, EPISODE_2);

    expect(FakeHls.created).toBe(1);
    expect(getFakeHls(video)).toBe(hls);
    expect(hls.attachMedia).toHaveBeenCalledTimes(1);
    expect(hls.destroy).not.toHaveBeenCalled();
    expect(hls.loadSource).toHaveBeenLastCalledWith(
      buildVodProxyUrl({
        rawUrl: EPISODE_2,
        useServerProxy: false,
        directManifest: true,
        sourceKey: DETAIL.source,
        playbackRequestMode: 'episode',
      }),
    );
    expect(getVodRuntimeSourceUrl(video)).toBe(EPISODE_2);
    expect(getManagedVideo(video).__icetvSwitchToServerProxy).toEqual(
      expect.any(Function),
    );
  });

  it('分片下载仅刷新速度，起播确认后才上报当前线路成功', () => {
    const runtime = setupRuntime();
    const video = createVideo();
    runtime.load(video, EPISODE_1);
    runtime.setRealtimeLoadSpeed.mockClear();

    getFakeHls(video).emit(FakeHls.Events.FRAG_LOADED, {
      frag: {
        ...FRAG_LOADED.frag,
        stats: {
          ...FRAG_LOADED.frag.stats,
          loaded: 64 * 1024,
          total: 64 * 1024,
        },
      },
    });
    expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
    video.dispatchEvent(new Event(VOD_ROUTE_STARTED_EVENT));
    video.dispatchEvent(new Event(VOD_ROUTE_STARTED_EVENT));
    expect(mockReportSourceRouteStat).toHaveBeenCalledTimes(1);

    expect(runtime.setRealtimeLoadSpeed).toHaveBeenCalledWith(
      expect.stringMatching(/\/s$/),
    );
    expect(mockReportSourceRouteStat).toHaveBeenCalledWith(
      DETAIL.source,
      'browser',
      true,
      'primary',
    );
  });

  it('已释放的运行时收到复用实例上迟到的分片和清单事件时不刷新速度也不上报线路', () => {
    const runtime = setupRuntime();
    const video = createVideo();
    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    runManagedVideoCleanup(video);
    runtime.setRealtimeLoadSpeed.mockClear();

    hls.emit(FakeHls.Events.MANIFEST_PARSED, { levels: [] });
    hls.emit(FakeHls.Events.LEVEL_LOADED, {
      level: 0,
      details: { fragments: [] },
    });
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: { level: 0 } });
    hls.emit(FakeHls.Events.FRAG_LOADED, FRAG_LOADED);
    hls.emit(FakeHls.Events.FRAG_BUFFERED, {});
    video.dispatchEvent(new Event(VOD_ROUTE_STARTED_EVENT));

    expect(runtime.setRealtimeLoadSpeed).not.toHaveBeenCalled();
    expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
  });

  it('hls 运行时释放后按已释放处理：暂停视频，未释放时不干预', () => {
    const { load } = setupRuntime();
    const video = createVideo();
    const pause = jest.fn();
    video.pause = pause;
    load(video, EPISODE_1);

    expect(pauseIfVodRuntimeReleased(video)).toBe(false);
    expect(pause).not.toHaveBeenCalled();

    runManagedVideoCleanup(video);
    expect(pauseIfVodRuntimeReleased(video)).toBe(true);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('原生播放登记本次加载的地址，停旧源释放后同样按已释放处理', () => {
    const video = createVideo();
    const pause = jest.fn();
    video.pause = pause;

    expect(pauseIfVodRuntimeReleased(video)).toBe(true);
    pause.mockClear();

    registerVodNativeRuntime(video, NATIVE_URL);
    expect(getVodRuntimeSourceUrl(video)).toBe(NATIVE_URL);
    expect(pauseIfVodRuntimeReleased(video)).toBe(false);
    expect(pause).not.toHaveBeenCalled();

    runManagedVideoCleanup(video);
    expect(getVodRuntimeSourceUrl(video)).toBeNull();
    expect(pauseIfVodRuntimeReleased(video)).toBe(true);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  describe('服务端路线的加载失败', () => {
    beforeEach(() => {
      resetProbes();
      mockIsServerProxy.mockReturnValue(true);
      mockShouldAutoFallbackToServer.mockReturnValue(false);
    });

    it('运行时未释放时交给外层处理并展示当前源失败', () => {
      const runtime = setupRuntime();
      const video = createVideo();
      runtime.load(video, EPISODE_1);
      const hls = getFakeHls(video);

      hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);

      expect(hls.stopLoad).toHaveBeenCalledTimes(1);
      expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledWith(
        'networkError:manifestLoadError',
        'notFound',
      );
      expect(runtime.setError).toHaveBeenCalledWith('当前源加载失败');
      expect(mockReportSourceRouteStat).toHaveBeenCalledWith(
        DETAIL.source,
        'server',
        false,
        'primary',
      );
    });

    it.each([EPISODE_1, EPISODE_2])(
      '失败后保留实例，重新加载 %s 时恢复运行时',
      (retryUrl) => {
        const runtime = setupRuntime();
        const video = createVideo();
        runtime.load(video, EPISODE_1);
        const hls = getFakeHls(video);
        hls.stopLoad.mockImplementation(() => {
          expect(getVodRuntimeSourceUrl(video)).toBeNull();
        });

        hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);

        expect(getManagedVideo(video).__icetvHlsCleanup).toBeNull();
        expect(getManagedVideo(video).__icetvSwitchToServerProxy).toBeNull();
        expect(getVodStartupProgress(video)).toBeNull();
        expect(video.pause).toHaveBeenCalledTimes(1);
        expect(pauseIfVodRuntimeReleased(video)).toBe(true);
        expect(runtime.setIsVideoLoading).toHaveBeenLastCalledWith(false);
        expect(runtime.setRealtimeLoadSpeed).toHaveBeenLastCalledWith('');
        expect(hls.destroy).not.toHaveBeenCalled();
        runtime.setRealtimeLoadSpeed.mockClear();
        mockReportSourceRouteStat.mockClear();
        hls.emit(FakeHls.Events.FRAG_LOADED, FRAG_LOADED);
        expect(runtime.setRealtimeLoadSpeed).not.toHaveBeenCalled();
        expect(mockReportSourceRouteStat).not.toHaveBeenCalled();

        runtime.load(video, retryUrl);

        expect(getFakeHls(video)).toBe(hls);
        expect(getVodRuntimeSourceUrl(video)).toBe(retryUrl);
        expect(pauseIfVodRuntimeReleased(video)).toBe(false);
        expect(hls.loadSource).toHaveBeenCalledTimes(2);
        hls.emit(FakeHls.Events.FRAG_LOADED, FRAG_LOADED);
        expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
        video.dispatchEvent(new Event(VOD_ROUTE_STARTED_EVENT));
        expect(mockReportSourceRouteStat).toHaveBeenCalledWith(
          DETAIL.source,
          'server',
          true,
          'primary',
        );
      },
    );

    it('外层接手后由换源流程清理，保留其新建的运行时且不展示旧源失败', () => {
      const runtime = setupRuntime();
      const video = createVideo();
      runtime.load(video, EPISODE_1);
      const hls = getFakeHls(video);
      runtime.onPlaybackRecoveryExhausted.mockImplementation(() => {
        expect(getVodRuntimeSourceUrl(video)).toBe(EPISODE_1);
        expect(hls.stopLoad).not.toHaveBeenCalled();
        runManagedVideoCleanup(video);
        hls.stopLoad();
        video.pause();
        runtime.load(video, EPISODE_2);
        return true;
      });

      hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);

      expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
      expect(hls.stopLoad).toHaveBeenCalledTimes(1);
      expect(video.pause).toHaveBeenCalledTimes(1);
      expect(getVodRuntimeSourceUrl(video)).toBe(EPISODE_2);
      expect(getManagedVideo(video).__icetvHlsCleanup).toEqual(
        expect.any(Function),
      );
      expect(runtime.setError).not.toHaveBeenCalled();
      expect(runtime.setIsVideoLoading).not.toHaveBeenCalled();
      expect(hls.destroy).not.toHaveBeenCalled();
    });

    it('已释放的运行时收到迟到的失败时不停止加载、不回退路线也不上报失败', () => {
      const runtime = setupRuntime();
      const video = createVideo();
      runtime.load(video, EPISODE_1);
      const hls = getFakeHls(video);
      runManagedVideoCleanup(video);
      runtime.setRealtimeLoadSpeed.mockClear();

      hls.emit(FakeHls.Events.ERROR, NON_FATAL_FRAG_ERROR);
      hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);

      expect(hls.stopLoad).not.toHaveBeenCalled();
      expect(hls.loadSource).toHaveBeenCalledTimes(1);
      expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
      expect(runtime.setError).not.toHaveBeenCalled();
      expect(runtime.setIsVideoLoading).not.toHaveBeenCalled();
      expect(runtime.setRealtimeLoadSpeed).not.toHaveBeenCalled();
      expect(mockClearSourceProxyOverride).not.toHaveBeenCalled();
      expect(mockReportSourceRouteStat).not.toHaveBeenCalled();
    });
  });
});

describe('vodHlsRuntime 致命网络错误恢复', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetProbes();
    jest.useFakeTimers();
    mockIsServerProxy.mockReset().mockReturnValue(false);
    mockShouldAutoFallbackToServer.mockReset().mockReturnValue(false);
    jest.requireMock('@/lib/proxy-modes').rememberSourceServerProxy.mockClear();
    mockClearSourceProxyOverride.mockReset();
    mockReportSourceRouteStat.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'debug').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    createdVideos.splice(0).forEach((video) => runManagedVideoCleanup(video));
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  function loadEpisode({ manifestParsed = true } = {}) {
    const runtime = setupRuntime();
    const video = createVideo();
    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    if (manifestParsed) hls.levels = [{}];
    return { runtime, video, hls };
  }

  // 恢复拉流先重下失败位置之前已部分缓冲的分片并命中浏览器缓存，随后失败分片再次致命失败
  function failAfterCachedReload(hls: FakeHls, delayMs: number) {
    hls.emit(FakeHls.Events.ERROR, fatalFragError(11));
    jest.advanceTimersByTime(delayMs);
    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: mainFragment(10) });
  }

  it('失败位置之前的分片加载成功不清零恢复次数，耗尽后按当前源失败处理', () => {
    const { runtime, hls } = loadEpisode();

    HLS_FATAL_NETWORK_RECOVERY_DELAYS_MS.forEach((delayMs) =>
      failAfterCachedReload(hls, delayMs),
    );
    expect(hls.startLoad).toHaveBeenCalledTimes(
      HLS_FATAL_NETWORK_RECOVERY_DELAYS_MS.length,
    );
    expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();

    hls.emit(FakeHls.Events.ERROR, fatalFragError(11));

    expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledWith(
      'networkError:fragLoadError',
      'network',
    );
    expect(runtime.setError).toHaveBeenCalledWith('当前源加载失败');
    expect(hls.stopLoad).toHaveBeenCalledTimes(1);
  });

  it.each(['bufferAppendError', 'mediaSourceRequiresReset'])(
    '%s 耗尽时取消尚未执行的网络恢复，迟到错误保持失败态',
    (details) => {
      const { runtime, video, hls } = loadEpisode();
      hls.emit(FakeHls.Events.ERROR, fatalFragError(11));
      for (let i = 0; i <= HLS_FATAL_MEDIA_RECOVERY_LIMIT; i += 1) {
        hls.emit(FakeHls.Events.ERROR, {
          type: FakeHls.ErrorTypes.MEDIA_ERROR,
          details,
          fatal: true,
        });
      }

      expect(getVodRuntimeSourceUrl(video)).toBeNull();
      expect(runtime.setError).toHaveBeenCalledWith('当前源加载失败');
      jest.runOnlyPendingTimers();
      hls.emit(FakeHls.Events.ERROR, fatalFragError(11));
      expect(hls.startLoad).not.toHaveBeenCalled();
      expect(hls.loadSource).toHaveBeenCalledTimes(1);
      expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
      expect(hls.recoverMediaError).toHaveBeenCalledTimes(
        HLS_FATAL_MEDIA_RECOVERY_LIMIT,
      );
    },
  );

  it('分片加载到失败位置后清零恢复次数，之后的失败重新开始恢复', () => {
    const { runtime, hls } = loadEpisode();

    HLS_FATAL_NETWORK_RECOVERY_DELAYS_MS.forEach((delayMs) =>
      failAfterCachedReload(hls, delayMs),
    );
    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: mainFragment(11) });
    hls.emit(FakeHls.Events.ERROR, fatalFragError(12));
    jest.advanceTimersByTime(HLS_FATAL_NETWORK_RECOVERY_DELAYS_MS[0]);

    expect(hls.startLoad).toHaveBeenCalledTimes(
      HLS_FATAL_NETWORK_RECOVERY_DELAYS_MS.length + 1,
    );
    expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
    expect(runtime.setError).not.toHaveBeenCalled();
  });

  it('清单从未加载成功时按当前线路重新拉清单，耗尽后按当前源失败处理', () => {
    const { runtime, hls } = loadEpisode({ manifestParsed: false });
    const directUrl = hls.loadSource.mock.calls[0][0];

    HLS_FATAL_NETWORK_RECOVERY_DELAYS_MS.forEach((delayMs) => {
      hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
      jest.advanceTimersByTime(delayMs);
    });
    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(hls.loadSource).toHaveBeenCalledTimes(
      HLS_FATAL_NETWORK_RECOVERY_DELAYS_MS.length + 1,
    );
    expect(hls.loadSource).toHaveBeenLastCalledWith(directUrl);

    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledWith(
      'networkError:manifestLoadError',
      'notFound',
    );
    expect(runtime.setError).toHaveBeenCalledWith('当前源加载失败');
  });

  describe('自动线路单次切换', () => {
    beforeEach(() => mockShouldAutoFallbackToServer.mockReturnValue(true));
    it('服务器主机拒绝后回落直连，新播放意图跳过已冷却的服务器线路', () => {
      mockIsServerProxy.mockReturnValue(true);
      const url = 'https://runtime-blocked.example/one.m3u8';
      const first = setupRuntime();
      const video = createVideo();
      first.load(video, url);
      const hls = getFakeHls(video);
      hls.emit(FakeHls.Events.ERROR, {
        ...FATAL_MANIFEST_ERROR,
        networkDetails: {
          getResponseHeader: (name: string) =>
            name === 'Retry-After'
              ? '600'
              : name === 'X-IceTV-Relay-Failure'
                ? 'host-forbidden'
                : null,
        },
      });
      expect(hls.loadSource).toHaveBeenCalledTimes(2);
      expect(hls.loadSource).toHaveBeenLastCalledWith(url);
      const second = setupRuntime();
      const nextVideo = createVideo();
      second.load(nextVideo, url);
      const nextHls = getFakeHls(nextVideo);
      expect(nextHls.loadSource).toHaveBeenLastCalledWith(url);
      nextHls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
      expect(nextHls.loadSource).toHaveBeenCalledTimes(1);
      expect(second.onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
    });
    it('清单失败快速直连转代理，第二路失败交给外层而不循环', () => {
      const { load, onPlaybackRecoveryExhausted } = setupRuntime();
      const video = createVideo();
      load(video, EPISODE_1);
      const hls = getFakeHls(video);
      expect(hls.loadSource).toHaveBeenLastCalledWith(EPISODE_1);
      hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
      expect(hls.loadSource).toHaveBeenCalledTimes(2);
      expect(hls.loadSource.mock.calls[1][0]).toContain('forceServer=true');
      hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
      expect(onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
      expect(hls.loadSource).toHaveBeenCalledTimes(2);
    });
    it('失败位置之前的分片不清零阈值，代理到达失败位置后才记忆', () => {
      const { load } = setupRuntime();
      const video = createVideo();
      load(video, EPISODE_1);
      const hls = getFakeHls(video);
      for (let i = 0; i < 3; i++) {
        hls.emit(FakeHls.Events.ERROR, {
          ...NON_FATAL_FRAG_ERROR,
          frag: mainFragment(11),
        });
        hls.emit(FakeHls.Events.FRAG_LOADED, { frag: mainFragment(10) });
      }
      const { rememberSourceServerProxy } =
        jest.requireMock('@/lib/proxy-modes');
      expect(rememberSourceServerProxy).not.toHaveBeenCalled();
      expect(hls.loadSource).toHaveBeenCalledTimes(2);
      hls.emit(FakeHls.Events.FRAG_LOADED, { frag: mainFragment(11) });
      expect(rememberSourceServerProxy).toHaveBeenCalledWith('demo', EPISODE_1);
    });
    it('服务器优先失败只切直连一次', () => {
      mockIsServerProxy.mockReturnValue(true);
      const { load, onPlaybackRecoveryExhausted } = setupRuntime();
      const video = createVideo();
      load(video, EPISODE_1);
      const hls = getFakeHls(video);
      hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
      expect(hls.loadSource).toHaveBeenLastCalledWith(EPISODE_1);
      hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
      expect(onPlaybackRecoveryExhausted).toHaveBeenCalled();
      expect(hls.loadSource).toHaveBeenCalledTimes(2);
    });
    it.each([
      'bufferFullError',
      'manifestParsingError',
      'fragParsingError',
      'fragLoadAborted',
    ])('非网络加载错误 %s 不切线路', (details) => {
      const { load } = setupRuntime();
      const video = createVideo();
      load(video, EPISODE_1);
      const hls = getFakeHls(video);
      hls.emit(FakeHls.Events.ERROR, {
        type: 'networkError',
        details,
        fatal: false,
      });
      expect(hls.loadSource).toHaveBeenCalledTimes(1);
    });
    describe('画质档损坏先于线路回落', () => {
      function parseLevels(hls: FakeHls) {
        hls.levels = [360, 720, 1080].map((height, index) => ({
          height,
          bitrate: (index + 1) * 500_000,
        }));
        Object.assign(hls, {
          currentLevel: -1,
          startLevel: -1,
          loadLevel: -1,
          nextLoadLevel: -1,
          nextAutoLevel: -1,
          autoLevelCapping: -1,
          autoLevelEnabled: true,
        });
        hls.emit(FakeHls.Events.MANIFEST_PARSED, { levels: hls.levels });
      }
      const levelLoadError = (level: number) => ({
        type: FakeHls.ErrorTypes.NETWORK_ERROR,
        details: 'levelLoadError',
        fatal: false,
        level,
        context: { type: 'level', level },
        response: { code: 0 },
      });
      const levelFragment = (level: number, sn: number) => ({
        frag: { ...mainFragment(sn), level },
      });
      function loadAutoRoute() {
        const runtime = setupRuntime();
        const video = createVideo();
        runtime.load(video, EPISODE_1);
        const hls = getFakeHls(video) as FakeHls & Record<string, unknown>;
        parseLevels(hls);
        return { ...runtime, hls, video };
      }
      const rememberSourceServerProxy = () =>
        jest.requireMock('@/lib/proxy-modes').rememberSourceServerProxy;

      it('只有高画质档损坏时同线路降档，不切线路、不换源、不记代理成功', () => {
        const { hls, options, onPlaybackRecoveryExhausted } = loadAutoRoute();
        hls.emit(FakeHls.Events.FRAG_LOADED, levelFragment(1, 1));

        hls.emit(FakeHls.Events.ERROR, levelLoadError(2));

        expect(hls.loadSource).toHaveBeenCalledTimes(1);
        expect(hls.nextLoadLevel).toBe(1);
        expect(hls.autoLevelCapping).toBe(1);
        expect(hls.startLoad).not.toHaveBeenCalled();
        expect(options.onSourceProxyFallbackStarted).not.toHaveBeenCalled();
        expect(onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
        hls.emit(FakeHls.Events.FRAG_LOADED, levelFragment(1, 2));
        expect(rememberSourceServerProxy()).not.toHaveBeenCalled();
        expect(mockReportSourceRouteStat).not.toHaveBeenCalledWith(
          'demo',
          'browser',
          false,
          expect.anything(),
        );
      });

      it('高画质档分片连续失败到阈值时同样先降档', () => {
        const { hls, onPlaybackRecoveryExhausted } = loadAutoRoute();
        hls.emit(FakeHls.Events.FRAG_LOADED, levelFragment(1, 1));

        for (let i = 0; i < 3; i++) {
          hls.emit(FakeHls.Events.ERROR, {
            ...NON_FATAL_FRAG_ERROR,
            ...levelFragment(2, 2),
          });
        }

        expect(hls.loadSource).toHaveBeenCalledTimes(1);
        expect(hls.autoLevelCapping).toBe(1);
        expect(onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
      });

      it('整条线路不可用时直连首次子清单失败即切代理', () => {
        const { hls, video } = loadAutoRoute();

        hls.emit(FakeHls.Events.ERROR, levelLoadError(2));

        expect(hls.loadSource).toHaveBeenCalledTimes(2);
        expect(hls.loadSource.mock.calls[1][0]).toContain('forceServer=true');
        expect(hls.nextLoadLevel).toBe(-1);
        expect(hls.autoLevelCapping).toBe(-1);
        expect(mockReportSourceRouteStat).toHaveBeenCalledWith(
          DETAIL.source,
          'browser',
          false,
          'primary',
        );
        hls.emit(FakeHls.Events.FRAG_LOADED, levelFragment(0, 1));
        expect(mockReportSourceRouteStat).toHaveBeenCalledTimes(1);
        video.dispatchEvent(new Event(VOD_ROUTE_STARTED_EVENT));
        expect(mockReportSourceRouteStat).toHaveBeenLastCalledWith(
          DETAIL.source,
          'server',
          true,
          'fallback',
        );
      });

      it('起播时高画质档两路都失败，代理线路兜底降档且不记代理成功', () => {
        const { hls, onPlaybackRecoveryExhausted } = loadAutoRoute();
        hls.emit(FakeHls.Events.ERROR, levelLoadError(2));
        parseLevels(hls);

        hls.emit(FakeHls.Events.ERROR, levelLoadError(2));

        expect(onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
        expect(hls.loadSource).toHaveBeenCalledTimes(2);
        expect(hls.nextLoadLevel).toBe(1);
        hls.emit(FakeHls.Events.FRAG_LOADED, levelFragment(1, 1));
        expect(rememberSourceServerProxy()).not.toHaveBeenCalled();
      });

      it('降档后的档位再失败时交回线路回落，不逐档下降', () => {
        const { hls, onPlaybackRecoveryExhausted } = loadAutoRoute();
        hls.emit(FakeHls.Events.FRAG_LOADED, levelFragment(0, 1));
        hls.emit(FakeHls.Events.ERROR, levelLoadError(2));
        expect(hls.nextLoadLevel).toBe(1);

        hls.emit(FakeHls.Events.ERROR, levelLoadError(1));

        expect(hls.loadSource).toHaveBeenCalledTimes(2);
        expect(hls.loadSource.mock.calls[1][0]).toContain('forceServer=true');
        expect(onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
      });

      it('固定代理线路致命分片错误先降档再判源失败', () => {
        mockShouldAutoFallbackToServer.mockReturnValue(false);
        mockIsServerProxy.mockReturnValue(true);
        const { hls, onPlaybackRecoveryExhausted } = loadAutoRoute();

        hls.emit(FakeHls.Events.ERROR, {
          ...fatalFragError(3),
          ...levelFragment(2, 3),
        });

        expect(onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
        expect(hls.nextLoadLevel).toBe(1);
        expect(hls.startLoad).toHaveBeenCalledTimes(1);
      });
    });

    it('同意图重建运行时不重置线路尝试', () => {
      const { options } = setupRuntime();
      options.playbackIntentRef = { current: createVodPlaybackIntent() };
      const load = (video: HTMLVideoElement, url: string) => {
        options.artPlayerRef.current ??= { video, isDestroy: false } as any;
        createVodM3u8Loader(options)(video, url);
      };
      const video = createVideo();
      load(video, EPISODE_1);
      getFakeHls(video).emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
      load(video, EPISODE_1);
      const hls = getFakeHls(video);
      const calls = hls.loadSource.mock.calls.length;
      hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
      expect(hls.loadSource).toHaveBeenCalledTimes(calls);
    });
  });
});

describe('vodHlsRuntime 卡顿恢复', () => {
  let currentTime = 0;
  let bufferedRanges: Array<[number, number]> = [];

  beforeEach(() => {
    resetProbes();
    jest.useFakeTimers();
    mockIsServerProxy.mockReset().mockReturnValue(false);
    mockShouldAutoFallbackToServer.mockReset().mockReturnValue(true);
    jest.requireMock('@/lib/proxy-modes').rememberSourceServerProxy.mockClear();
    mockClearSourceProxyOverride.mockReset();
    mockReportSourceRouteStat.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'debug').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    createdVideos.splice(0).forEach((video) => runManagedVideoCleanup(video));
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  // 播放停在已缓冲末端附近：剩余缓冲不足以判定无需干预，前方也没有可跳过的小空洞
  function loadStalledEpisode() {
    const runtime = setupRuntime();
    const video = createVideo();
    currentTime = 10;
    bufferedRanges = [[0, 10.2]];
    Object.defineProperties(video, {
      paused: { configurable: true, get: () => false },
      ended: { configurable: true, get: () => false },
      currentTime: {
        configurable: true,
        get: () => currentTime,
        set: (value: number) => {
          currentTime = value;
        },
      },
      buffered: {
        configurable: true,
        get: () => ({
          length: bufferedRanges.length,
          start: (index: number) => bufferedRanges[index][0],
          end: (index: number) => bufferedRanges[index][1],
        }),
      },
    });
    runtime.load(video, EPISODE_1);
    return { runtime, video, hls: getFakeHls(video) };
  }

  function confirmStall(video: HTMLVideoElement) {
    video.dispatchEvent(new Event('waiting'));
    jest.advanceTimersByTime(PLAYBACK_STALL_CONFIRMATION_DELAY_MS);
  }

  it.each([
    ['main', 'FRAG_LOADING'],
    ['main', 'FRAG_LOADING_WAITING_RETRY'],
    ['audio', 'FRAG_LOADING'],
  ])('%s 分片处于 %s 时只提示慢速，不重新拉流', (type, state) => {
    const { runtime, video, hls } = loadStalledEpisode();
    hls.inFlightFragments[type] = { frag: mainFragment(11), state };

    confirmStall(video);

    expect(runtime.setRealtimeLoadSpeed).toHaveBeenCalledWith(
      '源站响应较慢，正在继续加载',
    );
    expect(hls.startLoad).not.toHaveBeenCalled();
  });

  it('没有分片在途且缓冲不再增长时补一次拉流', () => {
    const { video, hls } = loadStalledEpisode();

    confirmStall(video);

    expect(hls.startLoad).toHaveBeenCalledTimes(1);
  });

  it('确认期间缓冲仍在增长时不重新拉流', () => {
    const { video, hls } = loadStalledEpisode();

    video.dispatchEvent(new Event('waiting'));
    bufferedRanges = [[0, 11]];
    jest.advanceTimersByTime(PLAYBACK_STALL_CONFIRMATION_DELAY_MS);

    expect(hls.startLoad).not.toHaveBeenCalled();
  });

  it('加载已被停止时交给停止方处理，卡顿恢复不重新拉流', () => {
    const { runtime, video, hls } = loadStalledEpisode();
    hls.loadingEnabled = false;

    confirmStall(video);

    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(runtime.setRealtimeLoadSpeed).not.toHaveBeenCalledWith(
      '源站响应较慢，正在继续加载',
    );
  });
});

describe('vodHlsRuntime 缓冲配额', () => {
  beforeEach(() => {
    resetProbes();
    mockIsServerProxy.mockReset().mockReturnValue(false);
    mockShouldAutoFallbackToServer.mockReset().mockReturnValue(true);
    jest.requireMock('@/lib/proxy-modes').rememberSourceServerProxy.mockClear();
    mockClearSourceProxyOverride.mockReset();
    mockReportSourceRouteStat.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'debug').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    createdVideos.splice(0).forEach((video) => runManagedVideoCleanup(video));
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // 10 秒 12.5MB，即 10Mbps
  const HIGH_BITRATE_FRAG = {
    ...mainFragment(71),
    duration: 10,
    stats: {
      loaded: 12_500_000,
      total: 12_500_000,
      loading: { first: 0, end: 1000 },
    },
  };

  it('高码率分片加载后把前向上限封到字节预算以内', () => {
    const { load } = setupRuntime();
    const video = createVideo();
    load(video, EPISODE_1);
    const hls = getFakeHls(video);

    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: HIGH_BITRATE_FRAG });

    expect(hls.config.maxMaxBufferLength).toBe(80);
    expect(hls.config.maxBufferLength).toBe(80);
  });

  it.each(['bufferAppendNoProgress', 'mediaSourceRequiresReset'])(
    '非致命 %s 由 hls.js 自行恢复，不切线路也不消耗恢复预算',
    (details) => {
      const { load, setError, onPlaybackRecoveryExhausted } = setupRuntime();
      const video = createVideo();
      load(video, EPISODE_1);
      const hls = getFakeHls(video);
      for (let i = 0; i <= HLS_FATAL_MEDIA_RECOVERY_LIMIT; i += 1) {
        hls.emit(FakeHls.Events.ERROR, {
          type: FakeHls.ErrorTypes.MEDIA_ERROR,
          details,
          fatal: false,
        });
      }
      expect(hls.startLoad).not.toHaveBeenCalled();
      expect(hls.recoverMediaError).not.toHaveBeenCalled();
      expect(hls.loadSource).toHaveBeenCalledTimes(1);
      expect(setError).not.toHaveBeenCalled();
      expect(onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
      hls.emit(FakeHls.Events.ERROR, {
        type: FakeHls.ErrorTypes.MEDIA_ERROR,
        details: 'mediaSourceRequiresReset',
        fatal: true,
      });
      expect(hls.recoverMediaError).toHaveBeenCalledTimes(1);
      expect(onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
    },
  );

  it('bufferFullError 只收紧前向上限，不拉流、不走恢复也不计失败', () => {
    const { load, setError } = setupRuntime();
    const video = createVideo();
    Object.defineProperties(video, {
      currentTime: { configurable: true, get: () => 100 },
      buffered: {
        configurable: true,
        get: () => ({ length: 1, start: () => 90, end: () => 130 }),
      },
    });
    load(video, EPISODE_1);
    const hls = getFakeHls(video);
    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: HIGH_BITRATE_FRAG });
    hls.config.maxMaxBufferLength = 40;

    hls.emit(FakeHls.Events.ERROR, {
      type: FakeHls.ErrorTypes.MEDIA_ERROR,
      details: FakeHls.ErrorDetails.BUFFER_FULL_ERROR,
      parent: 'main',
      fatal: false,
      frag: HIGH_BITRATE_FRAG,
    });

    expect(hls.config.maxMaxBufferLength).toBe(24);
    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(hls.stopLoad).not.toHaveBeenCalled();
    expect(hls.recoverMediaError).not.toHaveBeenCalled();
    expect(setError).not.toHaveBeenCalled();
    expect(mockReportSourceRouteStat).not.toHaveBeenCalledWith(
      DETAIL.source,
      'browser',
      false,
      expect.anything(),
    );
  });

  it('复用实例加载下一集时恢复本次加载的原始缓冲配置', () => {
    const { load } = setupRuntime();
    const video = createVideo();
    load(video, EPISODE_1);
    const hls = getFakeHls(video);
    const originalMaxMax = hls.config.maxMaxBufferLength;
    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: HIGH_BITRATE_FRAG });
    expect(hls.config.maxMaxBufferLength).toBe(80);

    hls.stopLoad();
    runManagedVideoCleanup(video);
    load(video, EPISODE_2);

    expect(getFakeHls(video)).toBe(hls);
    expect(hls.config.maxMaxBufferLength).toBe(originalMaxMax);
  });
});

describe('点播迟到 loader 与离线恢复', () => {
  afterEach(() => {
    createdVideos.splice(0).forEach((video) => runManagedVideoCleanup(video));
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('销毁实例或非当前 video 的 loader 不释放当前运行时也不建 HLS', () => {
    const { load, options } = setupRuntime();
    const video = createVideo();
    load(video, EPISODE_1);
    const hls = getFakeHls(video);
    const count = FakeHls.created;
    const art = options.artPlayerRef.current!;
    Object.defineProperty(art, 'isDestroy', {
      configurable: true,
      value: true,
    });
    load(video, EPISODE_2);
    expect(getVodRuntimeSourceUrl(video)).toBe(EPISODE_1);
    Object.defineProperty(art, 'isDestroy', { value: false });
    load(createVideo(), EPISODE_2);
    expect(FakeHls.created).toBe(count);
    expect(getFakeHls(video)).toBe(hls);
  });

  it('首次起播等缓冲时保持暂停，离线 fatal 联网后仍补拉', () => {
    const online = jest
      .spyOn(navigator, 'onLine', 'get')
      .mockReturnValue(false);
    const { load } = setupRuntime();
    const video = createVideo();
    video.play = jest.fn(() => Promise.resolve());
    Object.defineProperty(video, 'paused', { value: true });
    load(video, EPISODE_1);
    const hls = getFakeHls(video);
    hls.loadingEnabled = false;
    hls.emit(FakeHls.Events.ERROR, fatalFragError(5));
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    expect(hls.startLoad).toHaveBeenCalledTimes(1);
    expect(video.play).not.toHaveBeenCalled();
  });

  it('离线 fatal 联网后只补拉停止的当前运行时，暂停和清理后不补拉', () => {
    const online = jest
      .spyOn(navigator, 'onLine', 'get')
      .mockReturnValue(false);
    const { load, options } = setupRuntime();
    options.loadingSessionRef.current.playbackStartNotified = true;
    const video = createVideo();
    let paused = false;
    Object.defineProperty(video, 'paused', { get: () => paused });
    video.currentTime = 50;
    load(video, EPISODE_1);
    const hls = getFakeHls(video);
    hls.loadingEnabled = false;
    hls.emit(FakeHls.Events.ERROR, fatalFragError(5));
    online.mockReturnValue(true);
    paused = true;
    window.dispatchEvent(new Event('online'));
    expect(hls.startLoad).not.toHaveBeenCalled();
    paused = false;
    window.dispatchEvent(new Event('online'));
    expect(hls.startLoad).toHaveBeenCalledTimes(1);
    expect(hls.startLoad).toHaveBeenCalledWith(50);
    window.dispatchEvent(new Event('online'));
    expect(hls.startLoad).toHaveBeenCalledTimes(1);
    online.mockReturnValue(false);
    hls.emit(FakeHls.Events.ERROR, fatalFragError(6));
    runManagedVideoCleanup(video);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    expect(hls.startLoad).toHaveBeenCalledTimes(1);
  });
});

describe('已起播会话的线路回落', () => {
  beforeEach(() => {
    resetProbes();
    jest.useFakeTimers();
    mockIsServerProxy.mockReset().mockReturnValue(false);
    mockShouldAutoFallbackToServer.mockReset().mockReturnValue(true);
    mockReportSourceRouteStat.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'debug').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    createdVideos.splice(0).forEach((video) => runManagedVideoCleanup(video));
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function loadStartedEpisode({ paused }: { paused: boolean }) {
    const runtime = setupRuntime();
    runtime.options.loadingSessionRef.current.playbackStartNotified = true;
    const video = createVideo();
    video.autoplay = true;
    Object.defineProperty(video, 'currentTime', {
      value: 600,
      writable: true,
    });
    Object.defineProperty(video, 'paused', { value: paused, writable: true });
    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    hls.levels = [{}];
    return { runtime, video, hls };
  }

  it('回落点只登记为会话落点，不留下会反复跳回的强制恢复点', () => {
    const { runtime, video, hls } = loadStartedEpisode({ paused: false });

    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);

    expect(hls.loadSource).toHaveBeenCalledTimes(2);
    expect(hls.config.startPosition).toBe(600);
    expect(runtime.options.resumeTimeRef.current).toBeNull();
    expect(runtime.options.resumeModeRef.current).toBeNull();
    expect(
      runtime.options.loadingSessionRef.current.pendingInitialResumeTarget,
    ).toBe(600);
    expect(runtime.setIsVideoLoading).toHaveBeenLastCalledWith(true);
    expect(video.autoplay).toBe(true);
  });

  it('用户暂停时后台切线路，不自动播放也不开加载等待，下次播放恢复 autoplay', () => {
    const { runtime, video, hls } = loadStartedEpisode({ paused: true });

    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);

    expect(hls.loadSource).toHaveBeenCalledTimes(2);
    expect(video.autoplay).toBe(false);
    expect(runtime.setIsVideoLoading).not.toHaveBeenCalledWith(true);
    expect(runtime.options.onSourceProxyFallbackStarted).not.toHaveBeenCalled();

    video.dispatchEvent(new Event('play'));
    expect(video.autoplay).toBe(true);
  });

  it('暂停中切线路后运行时释放也恢复 autoplay', () => {
    const { video, hls } = loadStartedEpisode({ paused: true });
    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(video.autoplay).toBe(false);

    runManagedVideoCleanup(video);
    expect(video.autoplay).toBe(true);
  });

  it('暂停回落后复用换集，旧运行时清理保持新会话 autoplay 关闭', () => {
    const { runtime, video, hls } = loadStartedEpisode({ paused: true });
    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(video.autoplay).toBe(false);
    runtime.options.loadingSessionRef.current.playbackStartNotified = false;
    runtime.load(video, EPISODE_2);
    expect(video.autoplay).toBe(false);
    video.dispatchEvent(new Event('play'));
    expect(video.autoplay).toBe(false);
  });

  it('两路都已尝试时分片失败交给恢复流程，恢复耗尽才判源失败', () => {
    const { runtime, hls } = loadStartedEpisode({ paused: false });
    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(getManagedVideo(createdVideos[0]).__icetvUsingServerProxy).toBe(
      true,
    );

    hls.emit(FakeHls.Events.ERROR, {
      ...NON_FATAL_FRAG_ERROR,
      frag: mainFragment(11),
    });
    hls.emit(FakeHls.Events.ERROR, {
      ...NON_FATAL_FRAG_ERROR,
      frag: mainFragment(11),
    });
    expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
    expect(runtime.setError).not.toHaveBeenCalled();

    HLS_FATAL_NETWORK_RECOVERY_DELAYS_MS.forEach((delayMs) => {
      hls.emit(FakeHls.Events.ERROR, fatalFragError(11));
      jest.advanceTimersByTime(delayMs);
    });
    expect(hls.startLoad).toHaveBeenCalledTimes(
      HLS_FATAL_NETWORK_RECOVERY_DELAYS_MS.length,
    );
    expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();

    hls.emit(FakeHls.Events.ERROR, fatalFragError(11));
    expect(runtime.onPlaybackRecoveryExhausted).toHaveBeenCalledWith(
      'networkError:fragLoadError',
      'network',
    );
    expect(runtime.setError).toHaveBeenCalledWith('当前源加载失败');
  });
});

describe('vodHlsRuntime 测速', () => {
  beforeEach(() => {
    resetProbes();
    jest.useFakeTimers();
    jest.spyOn(performance, 'now').mockReturnValue(1000);
    mockIsServerProxy.mockReset().mockReturnValue(false);
    mockShouldAutoFallbackToServer.mockReset().mockReturnValue(true);
  });

  afterEach(() => {
    createdVideos.splice(0).forEach((video) => runManagedVideoCleanup(video));
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function setupSpeedRuntime() {
    const runtime = setupRuntime();
    const onInfo = jest.fn((info, context) => {
      writePlayerInfo(`${context.source}-${context.id}`, info);
    });
    runtime.options.onCurrentSourceVideoInfo = onInfo;
    const video = createVideo();
    Object.defineProperties(video, {
      paused: { configurable: true, get: () => false },
      videoWidth: { configurable: true, get: () => 1920 },
      videoHeight: { configurable: true, get: () => 1080 },
    });
    runtime.load(video, EPISODE_1);
    return { runtime, video, hls: getFakeHls(video), onInfo };
  }

  function emitSpeed(
    hls: FakeHls,
    mb: number,
    start = 1100,
    transferMs = 1000,
  ) {
    hls.emit(FakeHls.Events.FRAG_LOADED, {
      frag: {
        ...mainFragment(1),
        stats: {
          loaded: mb * 1024 * 1024,
          loading: { start, first: start + 70, end: start + 70 + transferMs },
        },
      },
    });
  }

  it.each([1, 2])(
    '等待 70ms、正文 %sms 时只回写画质并保留已有网络指标',
    (transferMs) => {
      const key = `${DETAIL.source}-${DETAIL.id}`;
      writePlayerInfo(key, {
        quality: '720p',
        loadSpeed: '2.0 MB/s',
        pingTime: 300,
      });
      const { hls, onInfo } = setupSpeedRuntime();
      emitSpeed(hls, 1, 1100, transferMs);
      expect(onInfo).toHaveBeenLastCalledWith(
        { quality: '1080p', loadSpeed: undefined, pingTime: undefined },
        expect.anything(),
      );
      expect(getSnapshot().get(key)?.info).toMatchObject({
        quality: '1080p',
        loadSpeed: '2.0 MB/s',
        pingTime: 300,
      });
      emitSpeed(hls, 1, 5000);
      expect(onInfo).toHaveBeenLastCalledWith(
        { quality: '1080p', loadSpeed: '1.0 MB/s', pingTime: 70 },
        expect.anything(),
      );
    },
  );

  it('没有有效样本时 loadeddata 仍回写画质，列表不显示零速度或零延迟', () => {
    const { video, onInfo } = setupSpeedRuntime();
    video.dispatchEvent(new Event('loadeddata'));
    expect(onInfo.mock.calls[0][0]).toEqual({
      quality: '1080p',
      loadSpeed: undefined,
      pingTime: undefined,
    });
    render(
      createElement(SourcesTab, {
        availableSources: [DETAIL],
        sourceSearchLoading: false,
        sourceSearchError: null,
        currentSource: DETAIL.source,
        currentId: DETAIL.id,
      }),
    );
    expect(screen.getByText('1080p')).toBeInTheDocument();
    expect(screen.queryByText('0.00s')).not.toBeInTheDocument();
    expect(screen.queryByText(/0(?:\.0)? KB\/s/)).not.toBeInTheDocument();
  });

  it('不足 64KiB 时不计入速度，恰好 64KiB 与 50ms 时有效', () => {
    const { hls, onInfo } = setupSpeedRuntime();
    emitSpeed(hls, (64 * 1024 - 1) / (1024 * 1024));
    expect(onInfo.mock.calls[0][0].loadSpeed).toBeUndefined();
    expect(onInfo.mock.calls[0][0].pingTime).toBeUndefined();
    emitSpeed(hls, 64 / 1024, 5000, 50);
    expect(onInfo.mock.calls[1][0]).toEqual({
      quality: '1080p',
      loadSpeed: '1.3 MB/s',
      pingTime: 70,
    });
  });

  it.each([true, false])(
    '内存缓存 complete=%s 的实际 loader 统计不计入速度或延迟',
    async (complete) => {
      const { hls, onInfo } = setupSpeedRuntime();
      const cache = createFragmentMemoryCache();
      const url = 'https://cdn.example/cached.ts';
      cache.put(url, {
        data: new Uint8Array(1024 * 1024),
        complete,
        totalBytes: complete ? 1024 * 1024 : 2 * 1024 * 1024,
        ttfbMs: 70,
        transferMs: 500,
      });
      const Loader = withFragmentMemoryCache(FakeLoader, {
        cache,
        fetcher: async () => ({
          status: 206,
          headers: { get: () => null },
          arrayBuffer: async () => new ArrayBuffer(1024 * 1024),
        }),
      });
      const onSuccess = jest.fn((_response, stats) => {
        expect(stats.loading.end - stats.loading.first).toBeGreaterThanOrEqual(
          500,
        );
        hls.emit(FakeHls.Events.FRAG_LOADED, {
          frag: { ...mainFragment(1), stats },
        });
      });
      new Loader({}).load({ frag: {}, url }, { timeout: 1000 }, { onSuccess });
      jest.advanceTimersByTime(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(onInfo).toHaveBeenLastCalledWith(
        { quality: '1080p', loadSpeed: undefined, pingTime: undefined },
        expect.anything(),
      );
      emitSpeed(hls, 1, 5000);
      expect(onInfo).toHaveBeenLastCalledWith(
        { quality: '1080p', loadSpeed: '1.0 MB/s', pingTime: 70 },
        expect.anything(),
      );
    },
  );

  it('按原始速度取前三个有效样本的中位数，满额后停止速度回写', () => {
    const { hls, onInfo, video } = setupSpeedRuntime();
    emitSpeed(hls, 9);
    emitSpeed(hls, 1, 3000);
    emitSpeed(hls, 2, 5000);
    expect(onInfo.mock.calls.map(([info]) => info.loadSpeed)).toEqual([
      '9.0 MB/s',
      '5.0 MB/s',
      '2.0 MB/s',
    ]);
    expect(onInfo.mock.calls.map(([info]) => info.pingTime)).toEqual([
      170, 170, 170,
    ]);
    emitSpeed(hls, 50, 7000);
    video.dispatchEvent(new Event('resize'));
    expect(onInfo).toHaveBeenCalledTimes(3);
    hls.levels = [{ width: 1280, height: 720 }];
    hls.emit(FakeHls.Events.LEVEL_SWITCHED, { level: 0 });
    expect(onInfo.mock.calls[3][0]).toEqual({
      quality: '720p',
      loadSpeed: '2.0 MB/s',
      pingTime: 170,
    });
  });

  it.each(['换源', '换集', '重新加载'])(
    '%s 重置已满额的样本，即使复用 HLS 实例',
    (action) => {
      const { runtime, hls, onInfo, video } = setupSpeedRuntime();
      [9, 1, 2].forEach((speed) => emitSpeed(hls, speed));
      jest.mocked(performance.now).mockReturnValue(5000);
      const url = action === '重新加载' ? EPISODE_1 : EPISODE_2;
      if (action === '换源') {
        runtime.options.detailRef.current = { ...DETAIL, source: 'other' };
      }
      runtime.options.playbackInfoContext = {
        source: runtime.options.detailRef.current!.source,
        id: DETAIL.id,
        videoUrl: url,
      };
      runtime.load(video, url);
      expect(getFakeHls(video)).toBe(hls);
      onInfo.mockClear();
      video.dispatchEvent(new Event('loadeddata'));
      expect(onInfo.mock.calls[0][0]).toEqual({
        quality: '1080p',
        loadSpeed: undefined,
        pingTime: undefined,
      });
      emitSpeed(hls, 4, 5100);
      expect(onInfo).toHaveBeenLastCalledWith(
        { quality: '1080p', loadSpeed: '4.0 MB/s', pingTime: 170 },
        runtime.options.playbackInfoContext,
      );
    },
  );

  it('自动线路回落也重置样本', () => {
    const { hls, onInfo } = setupSpeedRuntime();
    [9, 1, 2].forEach((speed) => emitSpeed(hls, speed));
    jest.mocked(performance.now).mockReturnValue(5000);
    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    onInfo.mockClear();
    emitSpeed(hls, 4, 5100);
    expect(onInfo.mock.calls[0][0]).toEqual({
      quality: '1080p',
      loadSpeed: '4.0 MB/s',
      pingTime: 170,
    });
  });

  it('浏览器缓存命中的分片不计入测速，且不让后续非缓存分片的延迟起点错位', () => {
    const nowSpy = jest.spyOn(performance, 'now');
    nowSpy.mockReturnValue(1000);
    const runtime = setupRuntime();
    const onInfo = jest.fn();
    runtime.options.onCurrentSourceVideoInfo = onInfo;
    const video = createVideo();
    Object.defineProperties(video, {
      videoWidth: { configurable: true, get: () => 1920 },
      videoHeight: { configurable: true, get: () => 804 },
    });
    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    runtime.setRealtimeLoadSpeed.mockClear();

    // 首片命中缓存被跳过
    hls.emit(FakeHls.Events.FRAG_LOADED, {
      frag: {
        ...mainFragment(1),
        stats: {
          loaded: 1_048_576,
          total: 1_048_576,
          loading: { start: 1050, first: 1052, end: 1056 },
        },
      },
    });
    expect(runtime.setRealtimeLoadSpeed).toHaveBeenCalledWith('未知');
    expect(onInfo).toHaveBeenCalledWith(
      { quality: '1080p', loadSpeed: undefined, pingTime: undefined },
      runtime.options.playbackInfoContext,
    );

    // 几秒后加载第 2 片（非缓存）：延迟取该分片自身首字节耗时 120ms，而不是 5120 - 1000
    nowSpy.mockReturnValue(6200);
    hls.emit(FakeHls.Events.FRAG_LOADED, {
      frag: {
        ...mainFragment(2),
        stats: {
          loaded: 1_048_576,
          total: 1_048_576,
          loading: { start: 5000, first: 5120, end: 6120 },
        },
      },
    });
    expect(runtime.setRealtimeLoadSpeed).toHaveBeenCalledWith('1.0 MB/s');
    expect(onInfo).toHaveBeenCalledWith(
      {
        quality: '1080p',
        loadSpeed: '1.0 MB/s',
        pingTime: 120,
      },
      runtime.options.playbackInfoContext,
    );
    nowSpy.mockRestore();
  });

  it('首片非缓存延迟按加载开始到 stats.loading.first 计算，不含分片下载耗时，并支持切档与 resize 刷新分辨率', () => {
    const nowSpy = jest.spyOn(performance, 'now');
    nowSpy.mockReturnValue(2000);
    const runtime = setupRuntime();
    const onInfo = jest.fn();
    runtime.options.onCurrentSourceVideoInfo = onInfo;
    const video = createVideo();
    let currentWidth = 1440;
    let currentHeight = 1080;
    Object.defineProperties(video, {
      videoWidth: { configurable: true, get: () => currentWidth },
      videoHeight: { configurable: true, get: () => currentHeight },
    });

    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    hls.levels = [
      { width: 1280, height: 720 },
      { width: 1440, height: 1080 },
      { width: 3840, height: 1600 },
    ];

    // 首字节在 2350ms 到达，整片在 3350ms 下载完成，当前时间 3400ms
    nowSpy.mockReturnValue(3400);
    hls.emit(FakeHls.Events.FRAG_LOADED, {
      frag: {
        ...mainFragment(1),
        stats: {
          loaded: 2 * 1024 * 1024,
          total: 2 * 1024 * 1024,
          loading: { start: 2200, first: 2350, end: 3350 },
        },
      },
    });
    expect(onInfo).toHaveBeenCalledTimes(1);
    expect(onInfo).toHaveBeenLastCalledWith(
      {
        quality: '1080p',
        loadSpeed: '2.0 MB/s',
        pingTime: 350,
      },
      runtime.options.playbackInfoContext,
    );

    // 切档 LEVEL_SWITCHED 到 720p：只刷新分辨率标签，速度与延迟保持不变
    hls.emit(FakeHls.Events.LEVEL_SWITCHED, { level: 0 });
    expect(onInfo).toHaveBeenCalledTimes(2);
    expect(onInfo).toHaveBeenLastCalledWith(
      {
        quality: '720p',
        loadSpeed: '2.0 MB/s',
        pingTime: 350,
      },
      runtime.options.playbackInfoContext,
    );

    // video resize 到 4K 宽银幕：刷新为 4K，速度与延迟保持不变
    currentWidth = 3840;
    currentHeight = 1600;
    video.dispatchEvent(new Event('resize'));
    expect(onInfo).toHaveBeenCalledTimes(3);
    expect(onInfo).toHaveBeenLastCalledWith(
      {
        quality: '4K',
        loadSpeed: '2.0 MB/s',
        pingTime: 350,
      },
      runtime.options.playbackInfoContext,
    );
    nowSpy.mockRestore();
  });

  it('新建、复用与回落均更新 manifest/playlist/key LoadPolicy，不再改写废弃超时字段', () => {
    mockShouldAutoFallbackToServer.mockReturnValue(true);
    mockIsServerProxy.mockReturnValue(false);
    const runtime = setupRuntime();
    const video = createVideo();

    // 自动模式首路（存在可回落线路）：错误重试 1 次 / 500ms，超时重试 0
    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    expect(hls.config).not.toHaveProperty('manifestLoadingTimeOut');
    expect(hls.config).not.toHaveProperty('levelLoadingTimeOut');
    expect(hls.config.manifestLoadPolicy).toMatchObject({
      default: {
        maxTimeToFirstByteMs: 10_000,
        timeoutRetry: { maxNumRetry: 0 },
        errorRetry: { maxNumRetry: 1, retryDelayMs: 500 },
      },
    });
    expect(hls.config.playlistLoadPolicy).toMatchObject({
      default: {
        maxTimeToFirstByteMs: 10_000,
        timeoutRetry: { maxNumRetry: 0 },
        errorRetry: { maxNumRetry: 1, retryDelayMs: 500 },
      },
    });
    expect(hls.config.keyLoadPolicy).toMatchObject({
      default: {
        maxTimeToFirstByteMs: 8_000,
        maxLoadTimeMs: 20_000,
        timeoutRetry: { maxNumRetry: 0 },
        errorRetry: { maxNumRetry: 1, retryDelayMs: 500 },
      },
    });

    // 回落到代理后无其他线路：错误重试 2 次 / 1000ms，超时重试 1
    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(hls.loadSource).toHaveBeenCalledTimes(2);
    expect(hls.config.manifestLoadPolicy).toMatchObject({
      default: {
        timeoutRetry: { maxNumRetry: 1 },
        errorRetry: { maxNumRetry: 2, retryDelayMs: 1_000 },
      },
    });
    expect(hls.config.playlistLoadPolicy).toMatchObject({
      default: {
        timeoutRetry: { maxNumRetry: 1 },
        errorRetry: { maxNumRetry: 2, retryDelayMs: 1_000 },
      },
    });
    expect(hls.config.keyLoadPolicy).toMatchObject({
      default: {
        timeoutRetry: { maxNumRetry: 1 },
        errorRetry: { maxNumRetry: 2, retryDelayMs: 1_000 },
      },
    });

    // 复用同一 hls 实例切到另一集（固定模式，无备选线路）：更新 LoadPolicy 而不写废弃字段
    mockShouldAutoFallbackToServer.mockReturnValue(false);
    runtime.load(video, EPISODE_2);
    expect(getFakeHls(video)).toBe(hls);
    expect(hls.config).not.toHaveProperty('manifestLoadingTimeOut');
    expect(hls.config).not.toHaveProperty('levelLoadingTimeOut');
    expect(hls.config.manifestLoadPolicy).toMatchObject({
      default: {
        maxTimeToFirstByteMs: 10_000,
        maxLoadTimeMs: 10_000,
        timeoutRetry: { maxNumRetry: 1 },
        errorRetry: { maxNumRetry: 2, retryDelayMs: 1_000 },
      },
    });
    expect(hls.config.keyLoadPolicy).toMatchObject({
      default: {
        maxTimeToFirstByteMs: 8_000,
        maxLoadTimeMs: 20_000,
        timeoutRetry: { maxNumRetry: 1 },
        errorRetry: { maxNumRetry: 2, retryDelayMs: 1_000 },
      },
    });

    // 西瓜源（含复用换集）均使用 30 秒超时与对应重试策略
    runtime.options.detailRef.current = { ...DETAIL, source: 'xigua' };
    runtime.load(video, EPISODE_1);
    const xiguaHls = getFakeHls(video);
    expect(xiguaHls.config).not.toHaveProperty('manifestLoadingTimeOut');
    expect(xiguaHls.config.manifestLoadPolicy).toMatchObject({
      default: {
        maxTimeToFirstByteMs: 30_000,
        maxLoadTimeMs: 30_000,
        timeoutRetry: { maxNumRetry: 1 },
        errorRetry: { maxNumRetry: 2, retryDelayMs: 1_000 },
      },
    });
    expect(xiguaHls.config.keyLoadPolicy).toMatchObject({
      default: {
        maxTimeToFirstByteMs: 30_000,
        maxLoadTimeMs: 30_000,
        timeoutRetry: { maxNumRetry: 1 },
        errorRetry: { maxNumRetry: 2, retryDelayMs: 1_000 },
      },
    });
    // 复用西瓜 hls 实例切到自动模式有可回落线路时，策略随之切换为 1 次 / 500ms / 超时 0
    mockShouldAutoFallbackToServer.mockReturnValue(true);
    runtime.load(video, EPISODE_2);
    expect(getFakeHls(video)).toBe(xiguaHls);
    expect(xiguaHls.config.manifestLoadPolicy).toMatchObject({
      default: {
        maxTimeToFirstByteMs: 30_000,
        maxLoadTimeMs: 30_000,
        timeoutRetry: { maxNumRetry: 0 },
        errorRetry: { maxNumRetry: 1, retryDelayMs: 500 },
      },
    });
  });

  it.each([404, 410])(
    '自动模式分片返回 %s 时立即走坏档降档、换路与起播前判源失败，不等连续三次',
    (status) => {
      mockShouldAutoFallbackToServer.mockReturnValue(true);
      mockIsServerProxy.mockReturnValue(false);

      // 场景 1：已有其他画质档成功时，单片 404/410 先降档而不换路
      const downgradeRuntime = setupRuntime();
      const downgradeVideo = createVideo();
      downgradeRuntime.load(downgradeVideo, EPISODE_1);
      const downgradeHls = getFakeHls(downgradeVideo) as FakeHls &
        Record<string, unknown>;
      downgradeHls.levels = [360, 720, 1080].map((height, index) => ({
        height,
        bitrate: (index + 1) * 500_000,
      }));
      Object.assign(downgradeHls, {
        currentLevel: -1,
        startLevel: -1,
        loadLevel: -1,
        nextLoadLevel: -1,
        nextAutoLevel: -1,
        autoLevelCapping: -1,
        autoLevelEnabled: true,
      });
      downgradeHls.emit(FakeHls.Events.MANIFEST_PARSED, {
        levels: downgradeHls.levels,
      });
      downgradeHls.emit(FakeHls.Events.FRAG_LOADED, {
        frag: { ...mainFragment(1), level: 1 },
      });
      downgradeHls.emit(FakeHls.Events.ERROR, {
        type: FakeHls.ErrorTypes.NETWORK_ERROR,
        details: 'fragLoadError',
        fatal: false,
        frag: { ...mainFragment(2), level: 2 },
        response: { code: status },
      });
      expect(downgradeHls.loadSource).toHaveBeenCalledTimes(1);
      expect(downgradeHls.autoLevelCapping).toBe(1);

      // 场景 2：无其他档成功时，单片 404/410 立即切代理；代理起播前再次单片 404/410 立即判源失败
      const routeRuntime = setupRuntime();
      const routeVideo = createVideo();
      routeRuntime.load(routeVideo, EPISODE_1);
      const routeHls = getFakeHls(routeVideo);
      routeHls.emit(FakeHls.Events.ERROR, {
        type: FakeHls.ErrorTypes.NETWORK_ERROR,
        details: 'fragLoadError',
        fatal: false,
        frag: mainFragment(1),
        response: { code: status },
      });
      expect(routeHls.loadSource).toHaveBeenCalledTimes(2);
      expect(routeHls.loadSource.mock.calls[1][0]).toContain(
        'forceServer=true',
      );
      expect(routeRuntime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();

      routeHls.emit(FakeHls.Events.ERROR, {
        type: FakeHls.ErrorTypes.NETWORK_ERROR,
        details: 'fragLoadError',
        fatal: false,
        frag: mainFragment(1),
        response: { code: status },
      });
      expect(routeRuntime.onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
      expect(routeRuntime.onPlaybackRecoveryExhausted).toHaveBeenCalledWith(
        'networkError:fragLoadError',
        'notFound',
      );
    },
  );

  it.each([404, 410])(
    '已起播且两路都试过时，分片 %s 仍交给 hls.js 恢复流程而不直接判源失败',
    (status) => {
      mockShouldAutoFallbackToServer.mockReturnValue(true);
      mockIsServerProxy.mockReturnValue(false);
      const runtime = setupRuntime();
      const video = createVideo();
      runtime.load(video, EPISODE_1);
      const hls = getFakeHls(video);
      runtime.options.loadingSessionRef.current.playbackStartNotified = true;
      hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
      expect(hls.loadSource).toHaveBeenCalledTimes(2);

      hls.emit(FakeHls.Events.ERROR, {
        type: FakeHls.ErrorTypes.NETWORK_ERROR,
        details: 'fragLoadError',
        fatal: false,
        frag: mainFragment(5),
        response: { code: status },
      });
      expect(runtime.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
      expect(runtime.setError).not.toHaveBeenCalled();
    },
  );

  it('播放中加载遮罩不可见时 FRAG_LOADED 不更新速度文案，采样回写照常；进入恢复等待后更新为最新文案', () => {
    mockShouldAutoFallbackToServer.mockReturnValue(true);
    mockIsServerProxy.mockReturnValue(false);
    const runtime = setupRuntime();
    const onInfo = jest.fn();
    runtime.options.onCurrentSourceVideoInfo = onInfo;
    const video = createVideo();
    Object.defineProperties(video, {
      paused: { configurable: true, get: () => false },
      videoWidth: { configurable: true, get: () => 1920 },
      videoHeight: { configurable: true, get: () => 1080 },
    });

    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    const makeLoaded = (sn: number, loaded: number) => ({
      frag: {
        ...mainFragment(sn),
        stats: {
          loaded,
          total: loaded,
          loading: { start: 100, first: 150, end: 1150 },
        },
      },
    });

    // 起播前：遮罩可见，更新实时速度
    hls.emit(FakeHls.Events.FRAG_LOADED, makeLoaded(1, 2 * 1024 * 1024));
    expect(runtime.setRealtimeLoadSpeed).toHaveBeenLastCalledWith('2.0 MB/s');

    // 起播完成、遮罩收起后：不再调用 setRealtimeLoadSpeed，但继续采样并回写测速信息
    runtime.options.loadingSessionRef.current.playbackStartNotified = true;
    video.dispatchEvent(new Event(VOD_ROUTE_STARTED_EVENT));
    runtime.setRealtimeLoadSpeed.mockClear();

    hls.emit(FakeHls.Events.FRAG_LOADED, makeLoaded(2, 4 * 1024 * 1024));
    expect(runtime.setRealtimeLoadSpeed).not.toHaveBeenCalled();
    expect(onInfo).toHaveBeenLastCalledWith(
      expect.objectContaining({ quality: '1080p', loadSpeed: '3.0 MB/s' }),
      runtime.options.playbackInfoContext,
    );

    // 播放中回落进入恢复等待：立即显示切换文案（无旧速度残留），随后分片继续更新速度
    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(runtime.setIsVideoLoading).toHaveBeenLastCalledWith(true);
    expect(runtime.setRealtimeLoadSpeed).toHaveBeenLastCalledWith(
      '直连失败，切换代理...',
    );

    hls.emit(FakeHls.Events.FRAG_LOADED, makeLoaded(3, 1 * 1024 * 1024));
    expect(runtime.setRealtimeLoadSpeed).toHaveBeenLastCalledWith('1.0 MB/s');

    // 恢复完成后再次停止刷速度文案
    video.dispatchEvent(new Event(VOD_ROUTE_STARTED_EVENT));
    runtime.setRealtimeLoadSpeed.mockClear();
    hls.emit(FakeHls.Events.FRAG_LOADED, makeLoaded(4, 3 * 1024 * 1024));
    expect(runtime.setRealtimeLoadSpeed).not.toHaveBeenCalled();
  });
});

describe('vodHlsRuntime 前向分片预取', () => {
  const originalFetch = global.fetch;

  function makeVodFragments(prefix: string, count = 6) {
    return Array.from({ length: count }, (_, sn) => ({
      sn,
      type: 'main',
      level: 0,
      url: `${prefix}seg-${sn}.ts`,
      stats: {
        loaded: 1024,
        total: 1024,
        loading: { start: 0, first: 50, end: 100 },
      },
    }));
  }

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('非 ppnix 源不发起前向预取', () => {
    const fetchSpy = jest.fn(() => new Promise<Response>(() => undefined));
    global.fetch = fetchSpy as typeof fetch;

    const runtime = setupRuntime();
    const video = createVideo();
    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    const fragments = makeVodFragments('https://cdn.example/ep1/');
    hls.levels = [{ details: { live: false, startSN: 0, fragments } }];

    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: fragments[0] });
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: fragments[1] });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ppnix 源首片成功后预取后两片，复用实例切集、换源与释放后旧预取被取消且不再发请求', () => {
    const requested: Array<{ url: string; signal?: AbortSignal }> = [];
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      requested.push({ url: String(input), signal: init?.signal ?? undefined });
      return new Promise<Response>(() => undefined);
    }) as typeof fetch;

    const runtime = setupRuntime();
    runtime.options.detailRef.current = { ...DETAIL, source: 'ppnix' };
    runtime.options.playbackInfoContext = {
      source: 'ppnix',
      id: DETAIL.id,
      videoUrl: EPISODE_1,
    };

    const video = createVideo();
    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    const ep1Fragments = makeVodFragments('https://ipfs.ppnix.com/ep1/');
    hls.levels = [
      { details: { live: false, startSN: 0, fragments: ep1Fragments } },
    ];

    // 首片成功前不预取
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: ep1Fragments[0] });
    expect(requested).toHaveLength(0);

    // 首片成功后加载第 1 片，预取第 2、3 片
    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: ep1Fragments[0] });
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: ep1Fragments[1] });
    expect(requested.map((item) => item.url)).toEqual([
      'https://ipfs.ppnix.com/ep1/seg-2.ts',
      'https://ipfs.ppnix.com/ep1/seg-3.ts',
    ]);
    const ep1Signals = requested.map((item) => item.signal);

    // 实例复用切集（仍为 ppnix）：取消第 1 集在途，且新集首片成功前不预取
    const createdBeforeReuse = FakeHls.created;
    runtime.load(video, EPISODE_2);
    expect(FakeHls.created).toBe(createdBeforeReuse);
    expect(ep1Signals.every((signal) => signal?.aborted)).toBe(true);

    const ep2Fragments = makeVodFragments('https://ipfs.ppnix.com/ep2/');
    hls.levels = [
      { details: { live: false, startSN: 0, fragments: ep2Fragments } },
    ];
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: ep2Fragments[0] });
    expect(requested).toHaveLength(2);

    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: ep2Fragments[0] });
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: ep2Fragments[1] });
    expect(requested.slice(2).map((item) => item.url)).toEqual([
      'https://ipfs.ppnix.com/ep2/seg-2.ts',
      'https://ipfs.ppnix.com/ep2/seg-3.ts',
    ]);
    const ep2Signals = requested.slice(2).map((item) => item.signal);

    // 换源到非 ppnix（复用实例）：取消旧在途，新源不再预取
    runtime.options.detailRef.current = { ...DETAIL, source: 'demo' };
    runtime.load(video, EPISODE_1);
    expect(ep2Signals.every((signal) => signal?.aborted)).toBe(true);
    hls.levels = [
      { details: { live: false, startSN: 0, fragments: ep1Fragments } },
    ];
    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: ep1Fragments[0] });
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: ep1Fragments[1] });
    expect(requested).toHaveLength(4);

    // 切回 ppnix 后显式释放：取消在途且后续不再发请求
    runtime.options.detailRef.current = { ...DETAIL, source: 'ppnix' };
    runtime.load(video, EPISODE_1);
    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: ep1Fragments[0] });
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: ep1Fragments[1] });
    expect(requested).toHaveLength(6);
    const lastSignals = requested.slice(4).map((item) => item.signal);

    runManagedVideoCleanup(video);
    expect(lastSignals.every((signal) => signal?.aborted)).toBe(true);
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: ep1Fragments[2] });
    expect(requested).toHaveLength(6);
  });

  it('switchRoute 触发后重置前向预取：取消旧路在途、等待新路首片成功后再恢复预取', () => {
    mockShouldAutoFallbackToServer.mockReturnValue(true);
    mockIsServerProxy.mockReturnValue(false);
    const requested: Array<{ url: string; signal?: AbortSignal }> = [];
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      requested.push({ url: String(input), signal: init?.signal ?? undefined });
      return new Promise<Response>(() => undefined);
    }) as typeof fetch;

    const runtime = setupRuntime();
    runtime.options.detailRef.current = { ...DETAIL, source: 'ppnix' };
    runtime.options.playbackInfoContext = {
      source: 'ppnix',
      id: DETAIL.id,
      videoUrl: EPISODE_1,
    };

    const video = createVideo();
    runtime.load(video, EPISODE_1);
    const hls = getFakeHls(video);
    const fragments = makeVodFragments('https://ipfs.ppnix.com/route1/');
    hls.levels = [{ details: { live: false, startSN: 0, fragments } }];

    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: fragments[0] });
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: fragments[1] });
    expect(requested.map((item) => item.url)).toEqual([
      'https://ipfs.ppnix.com/route1/seg-2.ts',
      'https://ipfs.ppnix.com/route1/seg-3.ts',
    ]);
    const oldSignals = requested.map((item) => item.signal);

    // 触发线路回落（switchRoute -> forwardPrefetchController.reset）
    hls.emit(FakeHls.Events.ERROR, FATAL_MANIFEST_ERROR);
    expect(hls.loadSource).toHaveBeenCalledTimes(2);
    expect(oldSignals.every((signal) => signal?.aborted)).toBe(true);

    // 回落后首片成功前不再预取
    const nextFragments = makeVodFragments('https://ipfs.ppnix.com/route2/');
    hls.levels = [
      { details: { live: false, startSN: 0, fragments: nextFragments } },
    ];
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: nextFragments[0] });
    expect(requested).toHaveLength(2);

    // 新路首片成功后恢复预取
    hls.emit(FakeHls.Events.FRAG_LOADED, { frag: nextFragments[0] });
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: nextFragments[1] });
    expect(requested.slice(2).map((item) => item.url)).toEqual([
      'https://ipfs.ppnix.com/route2/seg-2.ts',
      'https://ipfs.ppnix.com/route2/seg-3.ts',
    ]);
  });
});
