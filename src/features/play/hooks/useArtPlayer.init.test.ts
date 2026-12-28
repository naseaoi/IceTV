import { act, renderHook } from '@testing-library/react';

import type { UseArtPlayerParams } from '@/features/play/hooks/artPlayerTypes';
import { useArtPlayer } from '@/features/play/hooks/useArtPlayer';
import { initializeArtPlayer } from '@/features/play/hooks/useArtPlayer.init';
import {
  createDanmakuPluginIfEnabled,
  reloadDanmaku,
} from '@/features/play/lib/danmaku/attach';
import {
  preloadEpisodeFragments,
  scheduleNextEpisodePreload,
} from '@/features/play/lib/nextEpisodePreload';
import {
  getSnapshot,
  resetProbes,
  writePlayerInfo,
} from '@/features/play/lib/sourceProbeStore';
import { isVodRuntimeWaitingForResource } from '@/features/play/lib/vodHlsRuntime';
import { createVodPlaybackIntent } from '@/features/play/lib/vodPlaybackIntent';
import {
  getManagedVideo,
  prefetchM3U8,
  runManagedVideoCleanup,
} from '@/lib/player-runtime';
import { HLS_FATAL_MEDIA_RECOVERY_LIMIT } from '@/lib/player-utils';
import { resolveSourcePlaybackRoute } from '@/lib/proxy-modes';
import {
  reportSourceRouteStat,
  reportSourceSmoothness,
} from '@/lib/source-route-stats.client';
import type { SearchResult } from '@/lib/types';

type Listener = (...args: unknown[]) => void;

class MockLoader {
  stats = { loading: {}, parsing: {} };
  callbacks?: { onSuccess: (...args: unknown[]) => unknown };
  load = jest.fn((_context: unknown, _config: unknown, callbacks: unknown) => {
    this.callbacks = callbacks as MockLoader['callbacks'];
  });
}

class MockHls {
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

  static DefaultConfig = { loader: MockLoader };

  config: Record<string, unknown>;
  levels: unknown[] = [];
  loadingEnabled = true;
  inFlightFragments = { main: { frag: null, state: 'IDLE' } };
  loadSource = jest.fn();
  attachMedia = jest.fn();
  // 与 hls.js 一致：stopLoad 关闭加载开关，startLoad 重新打开
  startLoad = jest.fn(() => {
    this.loadingEnabled = true;
  });
  stopLoad = jest.fn(() => {
    this.loadingEnabled = false;
  });
  destroy = jest.fn();
  recoverMediaError = jest.fn();
  swapAudioCodec = jest.fn();
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(config: Record<string, unknown>) {
    this.config = { ...config };
  }

  on(event: string, listener: Listener) {
    const listeners = this.listeners.get(event) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(event, listeners);
  }

  off(event: string, listener: Listener) {
    this.listeners.get(event)?.delete(listener);
  }

  emit(event: string, data: unknown) {
    [...(this.listeners.get(event) ?? [])].forEach((listener) =>
      listener(event, data),
    );
  }
}

type MockArtplayerOption = {
  url: string;
  autoplay?: boolean;
  screenshot?: boolean;
  type?: string;
  moreVideoAttr?: { crossOrigin?: string | null; preload?: string };
  customType: { m3u8: (video: HTMLVideoElement, url: string) => void };
  plugins?: ((player: MockArtplayer) => unknown)[];
};

class MockArtplayer {
  static USE_RAF = true;
  static FULLSCREEN_WEB_IN_BODY = false;
  static PLAYBACK_RATE: number[] = [];
  static instances: MockArtplayer[] = [];

  video = document.createElement('video');
  template = { $player: document.createElement('div') };
  url: string;
  title = '';
  playing = false;
  notice = { show: '' };
  volume = 0.7;
  playbackRate = 1;
  currentTime = 0;
  duration = 0;
  fullscreenWeb = false;
  destroy = jest.fn();
  pause = jest.fn();
  play = jest.fn(() => Promise.resolve());
  switchUrl = jest.fn((url: string) => {
    this.option.url = url;
    this.option.customType.m3u8(this.video, url);
    return Promise.resolve();
  });
  private readonly listeners = new Map<string, Listener[]>();

  constructor(public option: MockArtplayerOption) {
    // 与真实 Artplayer 一致：MSE 播放时 url 读到的是 blob 地址而非清单地址
    this.url = 'blob:http://localhost/mock-media-source';
    Object.assign(this.video, option.moreVideoAttr);
    this.video.autoplay = option.autoplay ?? false;
    // jsdom 把 nullable crossOrigin 的 null 错转为字符串，浏览器实际会移除属性。
    if (option.moreVideoAttr?.crossOrigin === null) {
      this.video.removeAttribute('crossorigin');
    }
    MockArtplayer.instances.push(this);
    option.plugins?.forEach((plugin) => plugin(this));
  }

  off = jest.fn((event: string) => {
    this.listeners.delete(event);
  });

  on(event: string, listener: Listener) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }

  once(event: string, listener: Listener) {
    this.on(event, listener);
  }

  emit(event: string, ...args: unknown[]) {
    for (const listener of (this.listeners.get(event) ?? []).slice()) {
      listener(...args);
    }
  }
}

jest.mock('@/lib/player-runtime', () => ({
  ...jest.requireActual('@/lib/player-runtime'),
  bindPlayerHoverControls: jest.fn(),
  bindPlayerMobileControls: jest.fn(),
  getPlayerModules: () =>
    Promise.resolve({ Artplayer: MockArtplayer, Hls: MockHls }),
  prefetchM3U8: jest.fn(),
}));

jest.mock('@/features/play/hooks/usePlayProgress', () => ({
  resolveNextStablePlaybackTime: (time: number) => time,
}));

jest.mock('@/lib/db.client', () => ({
  ...jest.requireActual('@/lib/db.client'),
  savePlayRecord: jest.fn(() => Promise.resolve()),
}));

jest.mock('@/features/play/lib/artPlayerSettings', () => ({
  createArtPlayerContextmenus: () => [],
  createArtPlayerControls: () => [],
  createArtPlayerSettings: () => [],
  syncNextEpisodeControl: jest.fn(),
}));

jest.mock('@/features/play/lib/danmaku/attach', () => ({
  bindDanmakuSettingPersistence: jest.fn(),
  createDanmakuPluginIfEnabled: jest.fn(() => Promise.resolve(null)),
  isDanmakuFeatureEnabled: () => false,
  reloadDanmaku: jest.fn(() => Promise.resolve()),
}));

jest.mock('@/features/play/lib/danmaku/load-notice', () => ({
  beginDanmakuLoadNotice: jest.fn(() => jest.fn()),
  waitForDanmakuPlayerSwitch: jest.fn(),
  setDanmakuLoadNoticeVisibility: jest.fn(),
}));

jest.mock('@/features/play/lib/danmaku/slider-drag', () => ({
  bindDanmakuSliderDrag: () => () => undefined,
}));

jest.mock('@/features/play/lib/nextEpisodePreload', () => ({
  ...jest.requireActual('@/features/play/lib/nextEpisodePreload'),
  scheduleNextEpisodePreload: jest.fn(),
}));

jest.mock('@/lib/proxy-modes', () => ({
  clearSourceProxyOverride: jest.fn(),
  isServerProxy: () => false,
  rememberSourceServerProxy: jest.fn(),
  shouldAutoFallbackToServer: () => false,
  resolveSourcePlaybackRoute: jest.fn(),
}));

jest.mock('@/lib/source-route-stats.client', () => ({
  reportSourceRouteStat: jest.fn(),
  reportSourceSmoothness: jest.fn(),
  flushSourceRouteReports: jest.fn(),
}));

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

function createParams(): UseArtPlayerParams {
  return {
    artRef: { current: document.createElement('div') },
    artPlayerRef: { current: null },
    videoUrl: EPISODE_1,
    videoCover: '',
    videoTitle: DETAIL.title,
    loading: false,
    isVideoLoading: true,
    playbackRetryNonce: 0,
    detail: DETAIL,
    currentEpisodeIndex: 0,
    totalEpisodes: DETAIL.episodes.length,
    blockAdEnabled: false,
    blockAdEnabledRef: { current: false },
    autoPlayNextEnabled: false,
    autoPlayNextEnabledRef: { current: false },
    setAutoPlayNextEnabled: jest.fn(),
    skipConfigRef: { current: { enable: false, intro_time: 0, outro_time: 0 } },
    resumeTimeRef: { current: null },
    resumeModeRef: { current: null },
    allowAutoResumeRef: { current: false },
    stableCurrentTimeRef: { current: 0 },
    clearTargetEpisodeProgressRef: { current: false },
    playbackRequestModeRef: { current: 'initial' },
    lastVolumeRef: { current: 0.7 },
    lastPlaybackRateRef: { current: 1 },
    lastSkipCheckRef: { current: 0 },
    lastSaveTimeRef: { current: 0 },
    detailRef: { current: DETAIL },
    currentEpisodeIndexRef: { current: 0 },
    wakeLockRef: { current: null },
    setError: jest.fn(),
    setIsVideoLoading: jest.fn(),
    setIsPlaying: jest.fn(),
    setRealtimeLoadSpeed: jest.fn(),
    setBlockAdEnabled: jest.fn(),
    handleNextEpisode: jest.fn(),
    handleSkipConfigChange: jest.fn(() => Promise.resolve()),
    saveCurrentPlayProgress: jest.fn(),
    requestWakeLock: jest.fn(() => Promise.resolve()),
    releaseWakeLock: jest.fn(() => Promise.resolve()),
    cleanupPlayer: jest.fn(),
    danmakuEnabledRef: { current: false },
  };
}

const createdVideos: HTMLVideoElement[] = [];

// Artplayer 在设置地址后回调 customType，这里手动调用以拿到本次加载的 hls 实例
async function setupPlayer(params = createParams()) {
  const loadingSessionRef = {
    current: {
      pendingInitialResumeTarget: null as number | null,
      playbackStartNotified: false,
    },
  };
  await initializeArtPlayer(params, {
    loadingSessionRef,
    autoAdvanceArmedRef: { current: false },
    autoAdvancedRef: { current: false },
    playerMediaKindRef: { current: null },
    sessionEpisodeIndexRef: { current: null },
    sessionMatchEpisodeIndexRef: { current: null },
    playbackRouteRef: { current: null },
    resumePromptHandledRef: { current: false },
    endPromptsRef: { current: null },
    isCancelled: () => false,
  });
  expect(params.setError).not.toHaveBeenCalledWith('播放器初始化失败');

  const player = MockArtplayer.instances[MockArtplayer.instances.length - 1];
  const { video } = player;
  createdVideos.push(video);
  video.pause = jest.fn();
  // jsdom 不解码媒体；默认给出画面尺寸，模拟编码受支持的原生播放。
  Object.defineProperties(video, {
    videoWidth: { configurable: true, get: () => 1280 },
    videoHeight: { configurable: true, get: () => 720 },
  });
  if (!params.videoUrl.endsWith('.mp4')) {
    player.option.customType.m3u8(video, player.option.url);
  }
  const hls = getManagedVideo(video).hls as unknown as MockHls;
  return { params, player, video, hls, loadingSessionRef };
}

function findPromptButton(player: MockArtplayer, label: string) {
  const button = Array.from(
    player.template.$player.querySelectorAll<HTMLButtonElement>(
      '.ice-player-prompt button',
    ),
  ).find((item) => item.textContent === label);
  if (!button) throw new Error(`未找到提示按钮：${label}`);
  return button;
}

// 首帧已就绪但尚未播放，满足起播条件
function makeFirstFrameReady(video: HTMLVideoElement, start = 0, end = 10) {
  Object.defineProperties(video, {
    readyState: { configurable: true, get: () => 4 },
    videoWidth: { configurable: true, get: () => 1280 },
    buffered: {
      configurable: true,
      get: () => ({ length: 1, start: () => start, end: () => end }),
    },
  });
}

function emitPlaying(player: MockArtplayer) {
  makeFirstFrameReady(player.video);
  player.emit('video:playing');
}

async function flushMicrotasks() {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

describe('initializeArtPlayer 拉流控制', () => {
  it.each([2, 3, 4])(
    '原生播放器最终错误 %s 从实际事件写回共享结果',
    async (code) => {
      const params = createParams();
      params.videoUrl = 'https://cdn.example/movie.mp4';
      const key = `${DETAIL.source}-${DETAIL.id}`;
      const { player, video } = await setupPlayer(params);
      writePlayerInfo(key, {
        quality: '1080p',
        loadSpeed: '1 MB/s',
        pingTime: 10,
      });
      Object.defineProperty(video, 'error', { value: { code } });
      player.emit('video:error', new Error('media failed'));
      expect(getSnapshot().get(key)?.info).toMatchObject({
        hasError: true,
        failureKind: code === 2 ? 'network' : code === 3 ? 'decode' : 'unknown',
      });
    },
  );

  beforeEach(() => {
    resetProbes();
    jest.useFakeTimers();
    MockArtplayer.instances = [];
    jest.mocked(resolveSourcePlaybackRoute).mockReset().mockResolvedValue({
      useServerProxy: false,
      directManifest: false,
      allowAutoFallback: false,
    });
    jest.mocked(reloadDanmaku).mockClear();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'debug').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    createdVideos.splice(0).forEach((video) => runManagedVideoCleanup(video));
    MockArtplayer.instances.forEach((player) => player.emit('destroy'));
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it.each(['primary', 'fallback'] as const)(
    '%s 网络下载成功但起播前解析失败时不记线路成功',
    async (phase) => {
      jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
        useServerProxy: phase === 'primary',
        directManifest: phase === 'fallback',
        allowAutoFallback: phase === 'fallback',
      });
      jest.mocked(reportSourceRouteStat).mockClear();
      const params = createParams();
      const { player, video } = await setupPlayer(params);
      const hls = getManagedVideo(video).hls as unknown as MockHls;
      if (phase === 'fallback') {
        hls.emit(MockHls.Events.ERROR, {
          type: MockHls.ErrorTypes.NETWORK_ERROR,
          details: 'manifestLoadError',
          fatal: true,
        });
        expect(reportSourceRouteStat).toHaveBeenCalledWith(
          DETAIL.source,
          'browser',
          false,
          'primary',
        );
      }
      hls.emit(MockHls.Events.FRAG_LOADED, {
        frag: {
          level: 0,
          stats: { loaded: 1024, loading: { first: 0, end: 100 } },
        },
      });
      for (let i = 0; i <= HLS_FATAL_MEDIA_RECOVERY_LIMIT; i += 1) {
        hls.emit(MockHls.Events.ERROR, {
          type: MockHls.ErrorTypes.MEDIA_ERROR,
          details: 'fragParsingError',
          fatal: true,
          response: { code: 200 },
        });
        if (i < HLS_FATAL_MEDIA_RECOVERY_LIMIT)
          expect(
            getSnapshot().get(`${DETAIL.source}-${DETAIL.id}`)?.info.hasError,
          ).not.toBe(true);
      }
      expect(
        getSnapshot().get(`${DETAIL.source}-${DETAIL.id}`)?.info,
      ).toMatchObject({ hasError: true, failureKind: 'invalid' });
      expect(params.setError).toHaveBeenCalledWith('当前源加载失败');
      // 已放弃的运行时随后收到就绪事件同样不能补报成功。
      emitPlaying(player);
      expect(jest.mocked(reportSourceRouteStat).mock.calls).toEqual(
        phase === 'fallback'
          ? [[DETAIL.source, 'browser', false, 'primary']]
          : [],
      );
    },
  );

  it.each(['primary', 'fallback'] as const)(
    '%s 线路只在起播门禁确认后记一次成功',
    async (phase) => {
      jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
        useServerProxy: phase === 'primary',
        directManifest: phase === 'fallback',
        allowAutoFallback: phase === 'fallback',
      });
      jest.mocked(reportSourceRouteStat).mockClear();
      const params = createParams();
      params.onPlaybackStarted = jest.fn();
      const { player, video } = await setupPlayer(params);
      const hls = getManagedVideo(video).hls as unknown as MockHls;
      if (phase === 'fallback') {
        hls.emit(MockHls.Events.ERROR, {
          type: MockHls.ErrorTypes.NETWORK_ERROR,
          details: 'manifestLoadError',
          fatal: true,
        });
      }
      hls.emit(MockHls.Events.FRAG_LOADED, {
        frag: {
          level: 0,
          stats: { loaded: 1024, loading: { first: 0, end: 100 } },
        },
      });
      expect(
        jest
          .mocked(reportSourceRouteStat)
          .mock.calls.filter(([, , success]) => success),
      ).toEqual([]);
      emitPlaying(player);
      emitPlaying(player);
      expect(
        jest
          .mocked(reportSourceRouteStat)
          .mock.calls.filter(([, , success]) => success),
      ).toEqual([[DETAIL.source, 'server', true, phase]]);
      expect(params.onPlaybackStarted).toHaveBeenCalledTimes(1);
    },
  );

  it('媒体事件采集流畅度，释放运行时结算当前源与媒体类型', async () => {
    const { player, video } = await setupPlayer();
    jest.mocked(reportSourceSmoothness).mockClear();
    makeFirstFrameReady(video);
    Object.defineProperty(video, 'paused', {
      configurable: true,
      get: () => false,
    });
    emitPlaying(player);
    video.currentTime = 0.1;
    player.currentTime = 0.1;
    player.emit('video:timeupdate');
    jest.advanceTimersByTime(2_000);
    runManagedVideoCleanup(video);
    expect(reportSourceSmoothness).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: 'demo',
        routeMode: 'browser',
        mediaType: 'hls',
        watchMs: 2_000,
        stallCount: 0,
      }),
    );
  });

  it('HLS 与 MP4 切换时重建播放器并同步类型、截图与 crossorigin', async () => {
    const params = createParams();
    for (const [url, type, screenshot, crossOrigin] of [
      [EPISODE_1, 'm3u8', true, 'anonymous'],
      ['https://cdn.example/movie.mp4', 'mp4', false, null],
      // 路径无扩展名、以末尾查询参数标注格式的清单也交给 hls.js
      [
        'https://cdn.example/m3u8/1?auth_key=a&.m3u8',
        'm3u8',
        true,
        'anonymous',
      ],
    ] as const) {
      const previous = params.artPlayerRef.current;
      params.videoUrl = url;
      const { player, video } = await setupPlayer(params);
      expect(player).not.toBe(previous);
      expect(player.option.type).toBe(type);
      expect(player.option.screenshot).toBe(screenshot);
      expect(player.option.moreVideoAttr?.crossOrigin).toBe(crossOrigin);
      expect(video.getAttribute('crossorigin')).toBe(crossOrigin);
      expect(video.hasAttribute('crossorigin')).toBe(crossOrigin !== null);
    }
  });

  it.each([
    [4, false, false, true, true],
    [4, true, false, true, false],
    [4, false, true, true, false],
    [4, false, false, false, false],
    [3, false, false, true, false],
  ])(
    '原生错误 %s 的 metadata=%s/playing=%s/auto=%s 回落=%s',
    async (code, metadata, playing, auto, fallback) => {
      jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
        useServerProxy: false,
        directManifest: true,
        allowAutoFallback: auto,
      });
      const params = createParams();
      params.videoUrl = 'https://cdn.example/movie.mp4';
      params.onPlaybackRecoveryExhausted = jest.fn(() => false);
      const { player, video } = await setupPlayer(params);
      player.switchUrl.mockImplementation(() => Promise.resolve());
      video.play = jest.fn().mockResolvedValue(undefined);
      if (metadata) player.emit('video:loadedmetadata');
      if (playing) emitPlaying(player);
      Object.defineProperty(video, 'error', { value: { code } });
      player.emit('video:error', new Error('failed'));
      expect(player.switchUrl).toHaveBeenCalledTimes(fallback ? 1 : 0);
      if (fallback) {
        expect(params.setError).not.toHaveBeenCalledWith('当前源加载失败');
        player.emit('video:error', new Error('failed again'));
        expect(player.switchUrl).toHaveBeenCalledTimes(1);
      }
      expect(params.setError).toHaveBeenCalledWith('当前源加载失败');
    },
  );

  it.each([2, 3])(
    '原生播放中错误 %s 交给换源，未接手时展示失败',
    async (code) => {
      const params = createParams();
      params.videoUrl = 'https://cdn.example/movie.mp4';
      params.onPlaybackRecoveryExhausted = jest.fn(() => false);
      const { player, video } = await setupPlayer(params);
      emitPlaying(player);
      player.currentTime = 120;
      Object.defineProperty(video, 'error', { value: { code } });
      player.emit('video:error', new Error('failed'));
      expect(params.onPlaybackRecoveryExhausted).toHaveBeenCalledWith(
        code === 2 ? 'native-network-error' : 'native-media-error',
        code === 2 ? 'network' : 'decode',
      );
      expect(params.setError).toHaveBeenCalledWith('当前源加载失败');
      expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(false);
    },
  );

  it.each([false, true])(
    '原生线路回落保留目标集进度，pending=%s',
    async (pending) => {
      jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
        useServerProxy: false,
        directManifest: true,
        allowAutoFallback: true,
      });
      const params = createParams();
      params.videoUrl = 'https://cdn.example/movie.mp4';
      params.onPlaybackRecoveryExhausted = jest.fn(() => true);
      const { player, video, loadingSessionRef } = await setupPlayer(params);
      Object.defineProperty(video, 'paused', { value: false });
      emitPlaying(player);
      player.currentTime = 120;
      params.clearTargetEpisodeProgressRef.current = pending;
      params.resumeTimeRef.current = pending ? 45 : null;
      player.switchUrl.mockImplementation(() => {
        player.currentTime = 0;
        return Promise.resolve();
      });
      video.play = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(video, 'error', { value: { code: 2 } });
      player.emit('video:error', new Error('network'));
      expect(player.switchUrl).toHaveBeenCalledTimes(1);
      // 已起播的会话只登记会话落点，不改写 resumeTimeRef
      expect(params.resumeTimeRef.current).toBe(pending ? 45 : null);
      expect(loadingSessionRef.current.pendingInitialResumeTarget).toBe(
        pending ? 45 : 120,
      );
      expect(video.play).toHaveBeenCalled();
      player.duration = 1000;
      player.emit('video:loadedmetadata');
      expect(player.currentTime).toBe(pending ? 45 : 120);
      player.emit('video:error', new Error('network'));
      expect(player.switchUrl).toHaveBeenCalledTimes(1);
      expect(params.onPlaybackRecoveryExhausted).toHaveBeenCalledWith(
        'native-network-error',
        'network',
      );
      expect(params.setError).not.toHaveBeenCalledWith('当前源加载失败');
    },
  );

  it('原生媒体首次起播前切线路仍等待前向缓冲，不直接播放', async () => {
    jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
      useServerProxy: false,
      directManifest: true,
      allowAutoFallback: true,
    });
    const params = createParams();
    params.videoUrl = 'https://cdn.example/movie.mp4';
    const { player, video } = await setupPlayer(params);
    player.switchUrl.mockImplementation(() => Promise.resolve());
    video.play = jest.fn(() => Promise.resolve());
    Object.defineProperty(video, 'error', { value: { code: 2 } });
    player.emit('video:error', new Error('network'));
    expect(player.switchUrl).toHaveBeenCalledTimes(1);
    expect(video.play).not.toHaveBeenCalled();
    expect(video.autoplay).toBe(false);
    makeFirstFrameReady(video, 0, 0.36);
    player.emit('video:progress');
    expect(video.play).not.toHaveBeenCalled();
    makeFirstFrameReady(video);
    player.emit('video:progress');
    await flushMicrotasks();
    expect(video.play).toHaveBeenCalledTimes(1);
    expect(video.autoplay).toBe(true);
  });

  it('原生暂停中回落保持暂停，不开页面加载等待', async () => {
    jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
      useServerProxy: false,
      directManifest: true,
      allowAutoFallback: true,
    });
    const params = createParams();
    params.videoUrl = 'https://cdn.example/movie.mp4';
    params.onSourceProxyFallbackStarted = jest.fn();
    const { player, video, loadingSessionRef } = await setupPlayer(params);
    emitPlaying(player);
    player.currentTime = 120;
    player.switchUrl.mockImplementation(() => Promise.resolve());
    video.play = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(video, 'error', { value: { code: 2 } });
    jest.mocked(params.setIsVideoLoading).mockClear();

    player.emit('video:error', new Error('network'));

    expect(player.switchUrl).toHaveBeenCalledTimes(1);
    expect(video.play).not.toHaveBeenCalled();
    expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(true);
    expect(params.onSourceProxyFallbackStarted).not.toHaveBeenCalled();
    expect(loadingSessionRef.current.pendingInitialResumeTarget).toBe(120);
  });

  it('原生离线错误等联网处理，运行时释放后移除联网监听', async () => {
    const online = jest
      .spyOn(navigator, 'onLine', 'get')
      .mockReturnValue(false);
    const params = createParams();
    params.videoUrl = 'https://cdn.example/movie.mp4';
    params.onPlaybackRecoveryExhausted = jest.fn(() => true);
    const { player, video } = await setupPlayer(params);
    player.currentTime = 120;
    Object.defineProperty(video, 'error', { value: { code: 2 } });
    player.emit('video:error', new Error('offline'));
    expect(params.onPlaybackRecoveryExhausted).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    expect(params.onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
    online.mockReturnValue(false);
    player.emit('video:error', new Error('offline'));
    runManagedVideoCleanup(video);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    expect(params.onPlaybackRecoveryExhausted).toHaveBeenCalledTimes(1);
  });

  it('播放进度周期为一分钟，暂停与用户拖动完成立即保存', async () => {
    const { player, params } = await setupPlayer();
    player.duration = 1500;
    player.currentTime = 120;
    emitPlaying(player);
    params.lastSaveTimeRef.current = Date.now();
    jest.mocked(params.saveCurrentPlayProgress).mockClear();
    jest.advanceTimersByTime(59_999);
    player.emit('video:timeupdate');
    expect(params.saveCurrentPlayProgress).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    player.emit('video:timeupdate');
    expect(params.saveCurrentPlayProgress).toHaveBeenCalledTimes(1);
    params.lastSaveTimeRef.current = Date.now();
    for (const event of ['pause', 'video:pause', 'video:seeked']) {
      player.currentTime += 10;
      player.emit(event);
    }
    expect(params.saveCurrentPlayProgress).toHaveBeenCalledTimes(4);
    player.currentTime = 1500;
    player.emit('video:ended');
    expect(params.saveCurrentPlayProgress).toHaveBeenCalledTimes(5);
  });

  it.each(['nudge', 'pause/play', 'user-seek'])(
    '%s 连续事件合并保存并保留最后位置',
    async (scenario) => {
      const { saveCurrentPlayProgress } = jest.requireActual<
        typeof import('@/features/play/hooks/usePlayProgress')
      >('@/features/play/hooks/usePlayProgress');
      const { savePlayRecord } = jest.requireMock('@/lib/db.client');
      savePlayRecord.mockClear();
      const params = createParams();
      const state = {
        current: {
          inFlight: false,
          pending: new Map(),
          lastSavedFingerprint: null,
        },
      };
      params.saveCurrentPlayProgress = () =>
        saveCurrentPlayProgress(
          params.artPlayerRef,
          { current: DETAIL.source },
          { current: DETAIL.id },
          { current: DETAIL.title },
          params.detailRef,
          params.currentEpisodeIndexRef,
          params.stableCurrentTimeRef,
          params.clearTargetEpisodeProgressRef,
          state,
          params.lastSaveTimeRef,
          '',
        );
      const { player } = await setupPlayer(params);
      player.duration = 1500;
      player.currentTime = 120;
      emitPlaying(player);
      params.lastSaveTimeRef.current = Date.now();
      for (let second = 0; second < 43; second += 1) {
        // HLS nudge 直接改媒体时间，不经过 applyResumeTime 的 WeakMap 标记。
        player.currentTime =
          scenario === 'user-seek' ? 600 - second * 5 : 120 + second + 0.1;
        if (scenario === 'pause/play') {
          player.emit('pause');
          player.emit('video:pause');
          emitPlaying(player);
        } else {
          player.emit('video:seeking');
          player.emit('video:seeked');
        }
        player.emit('video:timeupdate');
        await flushMicrotasks();
        if (second === 0) expect(savePlayRecord).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(1000);
        await flushMicrotasks();
      }
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
      expect(savePlayRecord.mock.calls.length).toBeLessThanOrEqual(10);
      expect(savePlayRecord).toHaveBeenLastCalledWith(
        DETAIL.source,
        DETAIL.id,
        expect.objectContaining({ play_time: Math.floor(player.currentTime) }),
      );
    },
  );

  it('换集起播前的 seeked 和已释放运行时事件保持静默', async () => {
    const { player, params, video } = await setupPlayer();
    player.currentTime = 120;
    params.clearTargetEpisodeProgressRef.current = true;
    player.emit('video:seeked');
    expect(params.saveCurrentPlayProgress).not.toHaveBeenCalled();
    runManagedVideoCleanup(video);
    for (const event of ['video:pause', 'video:seeked', 'video:timeupdate'])
      player.emit(event);
    expect(params.saveCurrentPlayProgress).not.toHaveBeenCalled();
  });

  it.each(['video:timeupdate', 'video:ended'])(
    '释放旧集后 %s 不触发下一集或片尾操作',
    async (event) => {
      const params = createParams();
      params.autoPlayNextEnabledRef.current = true;
      const { player, video } = await setupPlayer(params);
      emitPlaying(player);
      player.duration = 100;
      player.currentTime = 99.8;
      runManagedVideoCleanup(video);
      player.emit(event);
      expect(params.handleNextEpisode).not.toHaveBeenCalled();
      // 即使重新登记运行时，已释放会话也必须等下一次真实起播再获连播资格。
      player.option.customType.m3u8(video, player.option.url);
      player.emit('video:ended');
      expect(params.handleNextEpisode).not.toHaveBeenCalled();
    },
  );

  describe('完结轻提示', () => {
    function completionParams() {
      const params = createParams();
      params.detailRef.current = { ...DETAIL, episodes: [EPISODE_1] };
      params.detail = params.detailRef.current;
      params.totalEpisodes = 1;
      params.onLastEpisodeNearEnd = jest
        .fn()
        .mockReturnValueOnce(true)
        .mockReturnValue(false);
      params.onLastEpisodeEnded = jest.fn();
      return params;
    }

    async function nearEnd(params = completionParams()) {
      const result = await setupPlayer(params);
      emitPlaying(result.player);
      result.player.duration = 1000;
      result.player.currentTime = 900;
      result.player.emit('video:timeupdate');
      return result;
    }

    it('阈值内在播放器中显示提示，点击小结才请求完整卡片', async () => {
      const { player, params } = await nearEnd();
      expect(player.template.$player.textContent).toContain('本片即将看完');
      expect(params.onLastEpisodeEnded).not.toHaveBeenCalled();
      player.emit('video:timeupdate');
      expect(params.onLastEpisodeNearEnd).toHaveBeenCalledTimes(1);
      expect(findPromptButton(player, '观影小结')).toHaveClass(
        'ice-player-prompt-action-primary',
      );
      findPromptButton(player, '观影小结').click();
      expect(params.onLastEpisodeEnded).toHaveBeenCalledWith(true);
      expect(params.onLastEpisodeEnded).toHaveBeenCalledTimes(1);
      expect(player.template.$player.textContent).not.toContain('本片即将看完');
    });

    it('关闭后不再提示，真实结束仍自动打开卡片', async () => {
      const { player, params } = await nearEnd();
      findPromptButton(player, '关闭').click();
      player.emit('video:timeupdate');
      expect(player.template.$player.textContent).not.toContain('本片即将看完');
      expect(params.onLastEpisodeEnded).not.toHaveBeenCalled();
      player.currentTime = 1000;
      player.emit('video:ended');
      expect(params.onLastEpisodeEnded).toHaveBeenCalledTimes(1);
    });

    it.each(['ended', 'outro'])(
      '忽略轻提示，%s 时收起提示并打开卡片',
      async (reason) => {
        const params = completionParams();
        if (reason === 'outro')
          params.skipConfigRef.current = {
            enable: true,
            intro_time: 0,
            outro_time: -100,
          };
        const { player } = await setupPlayer(params);
        emitPlaying(player);
        player.duration = 1000;
        player.currentTime = reason === 'outro' ? 810 : 900;
        player.emit('video:timeupdate');
        expect(player.template.$player.textContent).toContain('本片即将看完');
        jest.advanceTimersByTime(2000);
        player.currentTime = reason === 'outro' ? 901 : 1000;
        player.emit(reason === 'outro' ? 'video:timeupdate' : 'video:ended');
        expect(params.onLastEpisodeEnded).toHaveBeenCalledTimes(1);
        expect(params.onLastEpisodeEnded).toHaveBeenLastCalledWith();
        expect(player.template.$player.textContent).toContain('全片已播完');
        expect(
          player.template.$player.querySelectorAll('.ice-player-prompt-end'),
        ).toHaveLength(1);
        jest.advanceTimersByTime(30_000);
        expect(player.template.$player.textContent).toContain('全片已播完');
        findPromptButton(player, '观影小结').click();
        expect(params.onLastEpisodeEnded).toHaveBeenLastCalledWith(true);
        expect(player.template.$player.textContent).toContain('全片已播完');
        expect(player.template.$player.textContent).not.toContain(
          '本片即将看完',
        );
      },
    );

    it.each(['seek', 'replay', 'release', 'destroy'])(
      '末集结束的常驻入口在 %s 时清理',
      async (action) => {
        const { player, params, video } = await nearEnd();
        params.skipConfigRef.current = {
          enable: true,
          intro_time: 60,
          outro_time: 0,
        };
        findPromptButton(player, '观影小结').click();
        player.currentTime = 1000;
        player.emit('video:ended');
        expect(player.template.$player.textContent).toContain('全片已播完');
        if (action === 'seek') {
          player.currentTime = 950;
          player.emit('video:seeking');
        } else if (action === 'replay') {
          findPromptButton(player, '重看').click();
          expect(player.currentTime).toBe(60);
          expect(player.play).toHaveBeenCalled();
        } else if (action === 'release') {
          runManagedVideoCleanup(video);
        } else {
          player.emit('destroy');
        }
        expect(
          player.template.$player.querySelector('.ice-player-prompt-end'),
        ).toBeNull();
      },
    );

    it('连载末集真实结束保持静默', async () => {
      const params = completionParams();
      params.detailRef.current = {
        ...params.detailRef.current!,
        series_status: 'ongoing',
      };
      const { player } = await nearEnd(params);
      player.currentTime = 1000;
      player.emit('video:ended');
      expect(
        player.template.$player.querySelector('.ice-player-prompt-end'),
      ).toBeNull();
      expect(params.onLastEpisodeEnded).not.toHaveBeenCalled();
    });

    it('拖回阈值前立即隐藏，再进入也不重复出现', async () => {
      const { player } = await nearEnd();
      player.currentTime = 500;
      player.emit('video:seeking');
      expect(player.template.$player.textContent).not.toContain('本片即将看完');
      player.currentTime = 900;
      player.emit('video:timeupdate');
      expect(player.template.$player.textContent).not.toContain('本片即将看完');
    });

    it.each([
      'next',
      'parked',
      'pending',
      'not-started',
      'ineligible',
      'released',
    ])('%s 状态不提示', async (condition) => {
      const params = completionParams();
      if (condition === 'next') params.detailRef.current = DETAIL;
      if (condition === 'parked')
        params.startStateRef = {
          current: { parked: true, pendingDuration: null },
        };
      if (condition === 'ineligible')
        params.onLastEpisodeNearEnd = jest.fn().mockReturnValue(false);
      const { player, video } = await setupPlayer(params);
      if (condition !== 'not-started') emitPlaying(player);
      if (condition === 'pending')
        params.clearTargetEpisodeProgressRef.current = true;
      if (condition === 'released') runManagedVideoCleanup(video);
      player.duration = 1000;
      player.currentTime = 900;
      player.emit('video:timeupdate');
      expect(player.template.$player.textContent).not.toContain('本片即将看完');
      expect(params.onLastEpisodeEnded).not.toHaveBeenCalled();
    });

    it('线路末集即使后面还有其他线路也可提示，连播和预载都停住', async () => {
      const params = completionParams();
      params.autoPlayNextEnabledRef.current = true;
      params.detailRef.current = {
        ...DETAIL,
        episode_group_kind: 'lines',
        episode_groups: [
          { label: '原声', count: 1 },
          { label: '配音', count: 1 },
        ],
      };
      const { player } = await nearEnd(params);
      expect(scheduleNextEpisodePreload).toHaveBeenLastCalledWith(
        expect.objectContaining({ nextEpisodeUrl: null }),
      );
      expect(player.template.$player.textContent).toContain('本片即将看完');
      player.emit('video:ended');
      expect(params.handleNextEpisode).not.toHaveBeenCalled();
      expect(params.onLastEpisodeEnded).toHaveBeenCalledTimes(1);
    });

    it.each(['ended', 'threshold', 'outro'])(
      '季末 %s 预载并连播下一季，不提示全片完结',
      async (reason) => {
        const params = createParams();
        params.autoPlayNextEnabledRef.current = true;
        params.onLastEpisodeNearEnd = jest.fn().mockReturnValue(true);
        params.onLastEpisodeEnded = jest.fn();
        params.detailRef.current = {
          ...DETAIL,
          episode_group_kind: 'seasons',
          episode_groups: [
            { label: '第一季', count: 1 },
            { label: '第二季', count: 1 },
          ],
        };
        const { player } = await nearEnd(params);
        expect(scheduleNextEpisodePreload).toHaveBeenLastCalledWith(
          expect.objectContaining({ nextEpisodeUrl: EPISODE_2 }),
        );
        expect(params.onLastEpisodeNearEnd).not.toHaveBeenCalled();
        const outro = reason === 'outro';
        params.skipConfigRef.current = {
          enable: outro,
          intro_time: 0,
          outro_time: -60,
        };
        player.currentTime = outro ? 935 : 995;
        player.emit('video:timeupdate');
        expect(player.template.$player.textContent).toContain(
          '下一集 · 5 秒后播放',
        );
        jest.advanceTimersByTime(2000);
        player.currentTime = outro ? 941 : 999.8;
        player.emit(reason === 'ended' ? 'video:ended' : 'video:timeupdate');
        expect(params.handleNextEpisode).toHaveBeenCalledTimes(1);
        expect(params.onLastEpisodeEnded).not.toHaveBeenCalled();
      },
    );

    it('运行时释放立即隐藏，旧按钮无法打开新源的卡片', async () => {
      const { player, params, video } = await nearEnd();
      const oldButton = findPromptButton(player, '观影小结');
      runManagedVideoCleanup(video);
      expect(player.template.$player.textContent).not.toContain('本片即将看完');
      params.detailRef.current = { ...DETAIL, source: 'other' };
      oldButton.click();
      player.emit('video:timeupdate');
      expect(params.onLastEpisodeEnded).not.toHaveBeenCalled();
    });

    it('hook 换集与换源等待期间同步隐藏提示，复用播放器读取最新回调', async () => {
      const params = completionParams();
      const { rerender, unmount } = renderHook((props) => useArtPlayer(props), {
        initialProps: params,
      });
      await act(flushMicrotasks);
      const player = MockArtplayer.instances.at(-1)!;
      createdVideos.push(player.video);
      player.video.pause = jest.fn();
      player.option.customType.m3u8(player.video, player.option.url);
      emitPlaying(player);
      player.duration = 1000;
      player.currentTime = 900;
      player.emit('video:timeupdate');
      expect(player.template.$player.textContent).toContain('本片即将看完');
      rerender({ ...params, videoUrl: '' });
      expect(player.template.$player.textContent).not.toContain('本片即将看完');
      const nextDetail = { ...DETAIL, source: 'other', episodes: [EPISODE_2] };
      params.detailRef.current = nextDetail;
      const onLastEpisodeNearEnd = jest
        .fn()
        .mockReturnValueOnce(true)
        .mockReturnValue(false);
      const onLastEpisodeEnded = jest.fn();
      rerender({
        ...params,
        detail: nextDetail,
        videoUrl: EPISODE_2,
        onLastEpisodeNearEnd,
        onLastEpisodeEnded,
      });
      await act(flushMicrotasks);
      expect(MockArtplayer.instances).toHaveLength(1);
      emitPlaying(player);
      player.currentTime = 900;
      player.emit('video:timeupdate');
      expect(onLastEpisodeNearEnd).toHaveBeenCalledTimes(1);
      findPromptButton(player, '观影小结').click();
      expect(onLastEpisodeEnded).toHaveBeenCalledTimes(1);
      expect(params.onLastEpisodeEnded).not.toHaveBeenCalled();
      unmount();
    });
  });

  it('跟随观影室时不跳片头、不连播、不记倍速', async () => {
    const params = createParams();
    params.followerRef = { current: true };
    params.autoPlayNextEnabledRef.current = true;
    params.skipConfigRef.current = {
      enable: true,
      intro_time: 90,
      outro_time: 0,
    };
    const { player, video } = await setupPlayer(params);
    emitPlaying(player);
    player.duration = 1400;
    player.currentTime = 10;
    player.emit('video:timeupdate');
    expect(player.currentTime).toBe(10);

    video.playbackRate = 1.05;
    player.playbackRate = 1.05;
    player.emit('video:ratechange');
    expect(params.lastPlaybackRateRef.current).toBe(1);

    player.currentTime = 1399;
    player.emit('video:timeupdate');
    player.emit('video:ended');
    jest.advanceTimersByTime(10_000);
    expect(params.handleNextEpisode).not.toHaveBeenCalled();
  });

  it('自动跳过片头后，拖回片头重看不再被跳走', async () => {
    const params = createParams();
    params.skipConfigRef.current = {
      enable: true,
      intro_time: 90,
      outro_time: 0,
    };
    const { player } = await setupPlayer(params);
    player.duration = 1400;
    player.currentTime = 10;
    player.emit('video:timeupdate');
    expect(player.currentTime).toBe(90);

    jest.advanceTimersByTime(2000);
    player.currentTime = 10;
    player.emit('video:timeupdate');
    expect(player.currentTime).toBe(10);

    // 换集后播放器上暂留上一集的时间，不能当作新一集已越过片头
    player.option.url = EPISODE_2;
    player.currentTime = 1200;
    jest.advanceTimersByTime(2000);
    player.emit('video:timeupdate');
    player.currentTime = 0;
    jest.advanceTimersByTime(2000);
    player.emit('video:timeupdate');
    expect(player.currentTime).toBe(90);
  });

  it('临近片末显示连播倒计时，立即播放直接切到下一集', async () => {
    const params = createParams();
    params.autoPlayNextEnabledRef.current = true;
    const { player } = await setupPlayer(params);
    emitPlaying(player);
    player.duration = 1400;
    player.currentTime = 1392.5;
    player.emit('video:timeupdate');
    const prompt = player.template.$player.querySelector('.ice-player-prompt');
    expect(prompt?.textContent).toContain('下一集 · 8 秒后播放');

    player.currentTime = 1395.5;
    player.emit('video:timeupdate');
    expect(prompt?.textContent).toContain('5 秒后播放');

    findPromptButton(player, '立即播放').click();
    expect(params.handleNextEpisode).toHaveBeenCalledTimes(1);
    expect(player.template.$player.querySelector('.ice-player-prompt')).toBe(
      null,
    );
  });

  it('取消连播倒计时后本集播完不再自动切集', async () => {
    const params = createParams();
    params.autoPlayNextEnabledRef.current = true;
    const { player } = await setupPlayer(params);
    emitPlaying(player);
    player.duration = 1400;
    player.currentTime = 1395;
    player.emit('video:timeupdate');
    findPromptButton(player, '取消').click();
    expect(player.template.$player.querySelector('.ice-player-prompt')).toBe(
      null,
    );

    player.currentTime = 1399.8;
    player.emit('video:timeupdate');
    expect(player.template.$player.querySelector('.ice-player-prompt')).toBe(
      null,
    );
    player.emit('video:ended');
    expect(params.handleNextEpisode).not.toHaveBeenCalled();
  });

  it.each(['video:progress', 'video:ended', 'video:timeupdate'])(
    '停在结尾吸收 %s，不自动连播或展示完结卡片',
    async (event) => {
      const params = createParams();
      params.resumeTimeRef.current = 1398;
      params.resumeModeRef.current = 'forced';
      params.startStateRef = {
        current: { parked: true, pendingDuration: null },
      };
      params.autoPlayNextEnabledRef.current = true;
      params.onLastEpisodeEnded = jest.fn();
      const { player, video } = await setupPlayer(params);
      makeFirstFrameReady(video);
      video.play = jest.fn().mockResolvedValue(undefined);
      player.duration = 1400;
      player.emit(event);
      expect(player.currentTime).toBe(1398);
      expect(params.handleNextEpisode).not.toHaveBeenCalled();
      expect(params.onLastEpisodeEnded).not.toHaveBeenCalled();
      expect(video.play).not.toHaveBeenCalled();
      expect(player.template.$player.textContent).toContain('本集已播完');
      jest.advanceTimersByTime(10_000);
      expect(player.template.$player.textContent).toContain('本集已播完');
      findPromptButton(player, '下一集').click();
      expect(params.handleNextEpisode).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['last', 'next', 'ongoing', 'group-last'])(
    '停在结尾的 %s 集在右下提供对应操作',
    async (kind) => {
      const params = createParams();
      params.startStateRef = {
        current: { parked: true, pendingDuration: null },
      };
      params.resumeTimeRef.current = 1398;
      params.detailRef.current = {
        ...DETAIL,
        episodes:
          kind === 'next' || kind === 'group-last'
            ? DETAIL.episodes
            : [EPISODE_1],
        series_status: kind === 'ongoing' ? 'ongoing' : 'ended',
        ...(kind === 'group-last'
          ? {
              episode_group_kind: 'lines' as const,
              episode_groups: [
                { label: '原声', count: 1 },
                { label: '配音', count: 1 },
              ],
            }
          : {}),
      };
      params.onLastEpisodeEnded = jest.fn();
      const { player } = await setupPlayer(params);
      player.duration = 1400;
      player.emit('video:progress');
      const prompt = player.template.$player.querySelector(
        '.ice-player-prompt-end',
      );
      expect(prompt?.textContent).toContain('本集已播完');
      expect(
        player.template.$player.querySelectorAll('.ice-player-prompt-end'),
      ).toHaveLength(1);
      if (kind === 'last' || kind === 'group-last') {
        findPromptButton(player, '观影小结').click();
        expect(params.onLastEpisodeEnded).toHaveBeenCalledWith(true);
        expect(params.startStateRef.current.parked).toBe(true);
      } else {
        expect(prompt?.textContent).not.toContain('观影小结');
      }
    },
  );

  it.each([5, 600, 1395])(
    '迟到续播共用左下提示并检查位置 %s',
    async (position) => {
      const params = createParams();
      params.startStateRef = {
        current: { parked: false, pendingDuration: null },
      };
      params.skipConfigRef.current = {
        enable: true,
        intro_time: 60,
        outro_time: 0,
      };
      const { player } = await setupPlayer(params);
      player.duration = 1400;
      player.currentTime = position;
      params.startStateRef.current.showResumePrompt?.();
      const prompt = player.template.$player.querySelector(
        '.ice-player-prompt-start',
      );
      if (position === 600) {
        expect(prompt?.textContent).toContain('已从 10:00 继续播放');
        params.startStateRef.current.showResumePrompt?.();
        expect(
          player.template.$player.querySelectorAll('.ice-player-prompt-start'),
        ).toHaveLength(1);
        findPromptButton(player, '从头播放').click();
        expect(player.currentTime).toBe(60);
      } else {
        expect(prompt).toBeNull();
      }
      player.emit('destroy');
      expect(params.startStateRef.current.showResumePrompt).toBeUndefined();
    },
  );

  it('停在结尾后重看遵守片头设置，播放按钮也执行重看', async () => {
    const params = createParams();
    params.resumeTimeRef.current = 1398;
    params.startStateRef = { current: { parked: true, pendingDuration: null } };
    params.skipConfigRef.current = {
      enable: true,
      intro_time: 90,
      outro_time: 0,
    };
    const { player } = await setupPlayer(params);
    player.duration = 1400;
    player.emit('video:progress');
    findPromptButton(player, '重看').click();
    expect(params.startStateRef.current.parked).toBe(false);
    expect(player.currentTime).toBe(90);
    params.startStateRef.current.parked = true;
    player.emit('play');
    expect(params.startStateRef.current.parked).toBe(false);
    expect(player.currentTime).toBe(90);
  });

  it('停在末集时迟到详情只补下一集按钮，用户拖动后退出停住状态', async () => {
    const params = createParams();
    params.detailRef.current = { ...DETAIL, episodes: [EPISODE_1] };
    params.resumeTimeRef.current = 1398;
    params.startStateRef = { current: { parked: true, pendingDuration: null } };
    const { player } = await setupPlayer(params);
    player.duration = 1400;
    player.emit('video:progress');
    expect(player.template.$player.textContent).not.toContain('下一集');
    params.detailRef.current = DETAIL;
    params.startStateRef.current.refreshPrompt?.();
    expect(player.template.$player.textContent).toContain('下一集');
    expect(params.handleNextEpisode).not.toHaveBeenCalled();
    player.currentTime = 600;
    player.emit('video:seeking');
    expect(params.startStateRef.current.parked).toBe(false);
    expect(params.resumeTimeRef.current).toBeNull();
    expect(player.template.$player.textContent).not.toContain('本集已播完');
  });

  it('未开连播时自然播完补存进度', async () => {
    const params = createParams();
    const { player } = await setupPlayer(params);
    emitPlaying(player);
    player.duration = 1400;
    player.currentTime = 1400;
    (params.saveCurrentPlayProgress as jest.Mock).mockClear();
    player.emit('video:ended');
    expect(params.saveCurrentPlayProgress).toHaveBeenCalledTimes(1);
  });

  it('未开连播时片尾只暂停一次，继续播放不再被反复暂停', async () => {
    const params = createParams();
    params.skipConfigRef.current = {
      enable: true,
      intro_time: 0,
      outro_time: -60,
    };
    const { player } = await setupPlayer(params);
    emitPlaying(player);
    player.duration = 1400;
    player.currentTime = 1345;
    player.emit('video:timeupdate');
    expect(player.pause).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(2000);
    player.currentTime = 1347;
    player.emit('video:timeupdate');
    expect(player.pause).toHaveBeenCalledTimes(1);
  });

  it('统计事件独立于跳片头设置，并屏蔽已释放运行时的迟到采样', async () => {
    const params = createParams();
    params.handlePlaybackStatsEvent = jest.fn();
    const { player, video } = await setupPlayer(params);
    for (const event of [
      'playing',
      'timeupdate',
      'pause',
      'waiting',
      'stalled',
      'seeking',
      'seeked',
      'ended',
      'error',
    ]) {
      player.emit(`video:${event}`);
      expect(params.handlePlaybackStatsEvent).toHaveBeenLastCalledWith(event);
    }
    player.emit('pause');
    expect(params.handlePlaybackStatsEvent).toHaveBeenLastCalledWith('pause');
    jest.mocked(params.handlePlaybackStatsEvent).mockClear();
    runManagedVideoCleanup(video);
    emitPlaying(player);
    player.emit('video:timeupdate');
    player.emit('video:waiting');
    expect(params.handlePlaybackStatsEvent).not.toHaveBeenCalled();
  });

  it('西瓜分片排队时仅在缓冲耗尽后提示限流，恢复播放即收起', async () => {
    const params = createParams();
    params.detail = params.detailRef.current = { ...DETAIL, source: 'xigua' };
    params.onPlaybackStarted = jest.fn();
    const { player, video, hls } = await setupPlayer(params);
    Object.defineProperty(video, 'paused', { value: false, writable: true });
    emitPlaying(player);
    const Loader = hls.config.loader as new (config: unknown) => MockLoader;
    for (const sn of [1, 2]) {
      new Loader({}).load(
        { url: `https://xgct-video.bzcdn.net/${sn}.ts` },
        { loadPolicy: { errorRetry: null } },
        {},
      );
    }
    expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(true);

    Object.defineProperty(video, 'readyState', {
      configurable: true,
      value: HTMLMediaElement.HAVE_CURRENT_DATA,
    });
    video.dispatchEvent(new Event('waiting'));
    expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(true);
    video.currentTime = 10;
    Object.defineProperty(video, 'paused', { value: true });
    video.dispatchEvent(new Event('waiting'));
    expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(true);
    Object.defineProperty(video, 'paused', { value: false });
    video.dispatchEvent(new Event('waiting'));
    expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(true);
    expect(params.setRealtimeLoadSpeed).toHaveBeenLastCalledWith(
      '源站限流，稍后自动重试',
    );
    expect(hls.startLoad).not.toHaveBeenCalled();

    makeFirstFrameReady(video, 10, 20);
    player.emit('video:playing');
    expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(false);
    expect(params.setRealtimeLoadSpeed).toHaveBeenLastCalledWith('');
    expect(params.onPlaybackStarted).toHaveBeenCalledTimes(1);
  });

  it('分片排队期间起播，排队结束后补报一次线路成功', async () => {
    jest.mocked(reportSourceRouteStat).mockClear();
    const params = createParams();
    params.detail = params.detailRef.current = { ...DETAIL, source: 'xigua' };
    params.onPlaybackStarted = jest.fn();
    const { player, video, hls } = await setupPlayer(params);
    Object.defineProperty(video, 'paused', { value: false, writable: true });
    const Loader = hls.config.loader as new (
      config: unknown,
    ) => MockLoader & { abort: () => void };
    const loaders = [new Loader({}), new Loader({})];
    loaders.forEach((loader, sn) => {
      loader.load(
        { url: `https://xgct-video.bzcdn.net/${sn}.ts` },
        { loadPolicy: { errorRetry: null } },
        {},
      );
    });
    const successes = () =>
      jest
        .mocked(reportSourceRouteStat)
        .mock.calls.filter(([, , success]) => success);

    expect(isVodRuntimeWaitingForResource(video)).toBe(true);
    emitPlaying(player);
    expect(params.onPlaybackStarted).toHaveBeenCalledTimes(1);
    expect(successes()).toHaveLength(0);

    loaders.forEach((loader) => loader.abort());
    expect(isVodRuntimeWaitingForResource(video)).toBe(false);
    emitPlaying(player);
    emitPlaying(player);
    expect(successes()).toHaveLength(1);
    expect(params.onPlaybackStarted).toHaveBeenCalledTimes(1);
    runManagedVideoCleanup(video);
  });

  it.each(['hls', 'native'])(
    '%s 播放中回落开启加载，恢复只结束等待而不重复通知起播',
    async (kind) => {
      jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
        useServerProxy: false,
        directManifest: true,
        allowAutoFallback: true,
      });
      jest.mocked(reportSourceRouteStat).mockClear();
      const params = createParams();
      params.playbackIntentRef = { current: createVodPlaybackIntent() };
      params.onPlaybackStarted = jest.fn();
      params.startPlaybackStatsSession = jest.fn();
      params.onSourceProxyFallbackStarted = jest.fn();
      if (kind === 'native') params.videoUrl = 'https://cdn.example/movie.mp4';
      const { player, video } = await setupPlayer(params);
      if (kind === 'native') {
        player.switchUrl.mockImplementation(() => {
          video.dispatchEvent(new Event('loadstart'));
          return Promise.resolve();
        });
        video.play = jest.fn().mockResolvedValue(undefined);
      }
      Object.defineProperty(video, 'paused', { value: false });
      video.dispatchEvent(new Event('playing'));
      emitPlaying(player);
      expect(params.onPlaybackStarted).toHaveBeenCalledTimes(1);
      act(() => jest.advanceTimersByTime(300_000));
      const fallback = getManagedVideo(video).__icetvSwitchToServerProxy!;
      expect(fallback('page-loading-timeout')).toBe(true);
      expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(true);
      expect(params.onSourceProxyFallbackStarted).toHaveBeenCalledTimes(1);
      expect(
        params.playbackIntentRef.current.activeSource?.startedAt,
      ).toBeNull();

      Object.defineProperty(video, 'readyState', {
        configurable: true,
        get: () => 1,
      });
      player.emit('video:seeked');
      expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(true);
      video.dispatchEvent(new Event('playing'));
      emitPlaying(player);
      emitPlaying(player);
      expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(false);
      expect(params.setRealtimeLoadSpeed).toHaveBeenLastCalledWith('');
      expect(
        params.playbackIntentRef.current.activeSource?.startedAt,
      ).toBeNull();
      expect(params.onPlaybackStarted).toHaveBeenCalledTimes(1);
      expect(params.startPlaybackStatsSession).toHaveBeenCalledTimes(1);
      expect(
        jest
          .mocked(reportSourceRouteStat)
          .mock.calls.filter(([, , success]) => success),
      ).toEqual([
        [DETAIL.source, 'browser', true, 'primary'],
        [DETAIL.source, 'server', true, 'fallback'],
      ]);
      runManagedVideoCleanup(video);
      expect(getManagedVideo(video).__icetvSwitchToServerProxy).toBeNull();
      expect(fallback('late-timeout')).toBe(false);
    },
  );

  it('原生运行时释放后已捕获的回落入口与迟到 playing 均失效', async () => {
    jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
      useServerProxy: false,
      directManifest: true,
      allowAutoFallback: true,
    });
    const params = createParams();
    params.videoUrl = 'https://cdn.example/movie.mp4';
    params.onPlaybackStarted = jest.fn();
    const { player, video } = await setupPlayer(params);
    const fallback = getManagedVideo(video).__icetvSwitchToServerProxy!;
    runManagedVideoCleanup(video);
    expect(getManagedVideo(video).__icetvSwitchToServerProxy).toBeNull();
    expect(fallback('page-loading-timeout')).toBe(false);
    emitPlaying(player);
    expect(player.switchUrl).not.toHaveBeenCalled();
    expect(params.onPlaybackStarted).not.toHaveBeenCalled();
    expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(false);
  });

  it.each([true, false])(
    '预载主子清单只交付一次，按起播时开关过滤：%s',
    async (filterAds) => {
      const params = createParams();
      params.detailRef.current = { ...DETAIL, source: 'rycj' };
      params.blockAdEnabledRef.current = filterAds;
      params.playbackRequestModeRef.current = 'episode';
      const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=250000\nlevel.m3u8';
      const media = [
        '#EXTM3U',
        ...Array.from({ length: 8 }, (_, block) => [
          '#EXT-X-DISCONTINUITY',
          ...Array.from(
            { length: 5 },
            (_, fragment) => `#EXTINF:5,\nmain-${block}-${fragment}.ts`,
          ),
        ]).flat(),
        '#EXT-X-ENDLIST',
      ].join('\n');
      const final = 'https://redirect.example/video/';
      const level = final + 'level.m3u8';
      await preloadEpisodeFragments({
        sourceKey: 'rycj',
        episodeUrl: EPISODE_1,
        targetBitrate: null,
        startOffsetSeconds: 0,
        filterAds: !filterAds,
        signal: new AbortController().signal,
        fetcher: async (url) => ({
          ok: url.endsWith('m3u8') || url.includes('/api/proxy/'),
          status: 200,
          url: final + (url === level ? 'final.m3u8' : 'master.m3u8'),
          text: async () => (url === level ? media : master),
          arrayBuffer: async () => new ArrayBuffer(0),
        }),
      });
      jest.mocked(prefetchM3U8).mockClear();
      const { hls } = await setupPlayer(params);
      expect(prefetchM3U8).not.toHaveBeenCalled();
      const Loader = hls.config.loader as new (config: unknown) => MockLoader;
      const load = (type: string, url: string) => {
        const loader = new Loader({});
        const onSuccess = jest.fn();
        loader.load(
          { type, url },
          { loadPolicy: { errorRetry: null } },
          { onSuccess },
        );
        expect(onSuccess).not.toHaveBeenCalled();
        return { loader, onSuccess };
      };
      const url = hls.loadSource.mock.calls[0][0];
      const first = load('manifest', url);
      expect(first.loader.callbacks).toBeUndefined();
      await Promise.resolve();
      expect(first.onSuccess.mock.calls[0][0]).toMatchObject({
        url: final + 'master.m3u8',
        data: master,
      });
      const second = load('level', level);
      expect(second.loader.callbacks).toBeUndefined();
      await Promise.resolve();
      const [response, stats] = second.onSuccess.mock.calls[0];
      expect(response.url).toBe(final + 'final.m3u8');
      expect(response.data.includes('#EXT-X-DISCONTINUITY')).toBe(!filterAds);
      expect(stats.loaded).toBe(media.length);
      expect(load('manifest', url).loader.callbacks).toBeDefined();
      expect(load('level', level).loader.callbacks).toBeDefined();
    },
  );

  it('复用加载器按当前源选择规则，rycj 遵守去广告开关', async () => {
    const { params, player, video } = await setupPlayer();
    const content = [
      '#EXTM3U',
      ...Array.from({ length: 8 }, (_, block) => [
        '#EXT-X-DISCONTINUITY',
        ...Array.from(
          { length: 5 },
          (_, fragment) => `#EXTINF:5,\nmain-${block}-${fragment}.ts`,
        ),
      ]).flat(),
      '#EXT-X-ENDLIST',
    ].join('\n');
    const transform = (hls: MockHls) => {
      const Loader = hls.config.loader as new (config: unknown) => MockLoader;
      const loader = new Loader({});
      const callbacks = { onSuccess: jest.fn() };
      const context = { type: 'level', url: EPISODE_1 };
      loader.load(context, { loadPolicy: { errorRetry: null } }, callbacks);
      const response = { data: content, url: EPISODE_2 };
      loader.callbacks!.onSuccess(response, {}, context);
      return response.data;
    };
    params.blockAdEnabledRef.current = true;
    player.option.customType.m3u8(video, EPISODE_1);
    const hls = getManagedVideo(video).hls as unknown as MockHls;
    expect(transform(hls)).toBe(content);

    params.detailRef.current = { ...DETAIL, source: 'rycj' };
    player.option.customType.m3u8(video, EPISODE_2);
    expect(getManagedVideo(video).hls).toBe(hls);
    expect(transform(hls)).not.toContain('#EXT-X-DISCONTINUITY');
    expect(transform(hls).match(/#EXTINF:/g)).toHaveLength(40);

    params.detailRef.current = DETAIL;
    player.option.customType.m3u8(video, EPISODE_1);
    expect(getManagedVideo(video).hls).toBe(hls);
    expect(transform(hls)).toBe(content);

    params.detailRef.current = { ...DETAIL, source: 'rycj' };
    params.blockAdEnabledRef.current = false;
    player.option.customType.m3u8(video, EPISODE_2);
    const unfilteredHls = getManagedVideo(video).hls as unknown as MockHls;
    expect(unfilteredHls).not.toBe(hls);
    expect(transform(unfilteredHls)).toBe(content);
  });

  describe('routing and detail refresh', () => {
    async function mountHook(params = createParams()) {
      const hook = renderHook((value) => useArtPlayer(value), {
        initialProps: params,
      });
      await act(flushMicrotasks);
      const player = MockArtplayer.instances[0];
      if (player) {
        createdVideos.push(player.video);
        player.video.pause = jest.fn();
        player.option.customType.m3u8(player.video, player.option.url);
      }
      return { ...hook, params, player };
    }

    it('waits for the route and uses the same snapshot for HLS', async () => {
      let resolve!: (route: {
        useServerProxy: boolean;
        directManifest: boolean;
        allowAutoFallback: boolean;
      }) => void;
      jest.mocked(resolveSourcePlaybackRoute).mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      );
      const params = createParams();
      const hook = renderHook(() => useArtPlayer(params));
      await act(flushMicrotasks);
      expect(MockArtplayer.instances).toHaveLength(0);
      await act(async () => {
        resolve({
          useServerProxy: true,
          directManifest: false,
          allowAutoFallback: false,
        });
        await flushMicrotasks();
      });
      const player = MockArtplayer.instances[0];
      createdVideos.push(player.video);
      player.option.customType.m3u8(player.video, player.option.url);
      expect(getManagedVideo(player.video).__icetvUsingServerProxy).toBe(true);
      hook.unmount();
    });

    it('discards initialization when the route arrives after unmount', async () => {
      let resolve!: (route: {
        useServerProxy: boolean;
        directManifest: boolean;
        allowAutoFallback: boolean;
      }) => void;
      jest.mocked(resolveSourcePlaybackRoute).mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      );
      const hook = renderHook(() => useArtPlayer(createParams()));
      hook.unmount();
      await act(async () => {
        resolve({
          useServerProxy: true,
          directManifest: false,
          allowAutoFallback: false,
        });
        await flushMicrotasks();
      });
      expect(MockArtplayer.instances).toHaveLength(0);
    });

    it('显式直连把原始清单交给 HLS 和 AirPlay，失败仍留在直连', async () => {
      jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
        useServerProxy: false,
        directManifest: true,
        allowAutoFallback: false,
      });
      const { player, unmount } = await mountHook();
      const managed = getManagedVideo(player.video);
      expect(managed.hls?.loadSource).toHaveBeenCalledWith(EPISODE_1);
      expect(player.video.querySelector('source')?.src).toBe(EPISODE_1);
      expect(managed.__icetvSwitchToServerProxy?.('timeout')).toBe(false);
      expect(managed.hls?.loadSource).toHaveBeenCalledTimes(1);
      unmount();
    });

    it('keeps automatic fallback enabled for the lifetime of the HLS load', async () => {
      jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
        useServerProxy: false,
        directManifest: false,
        allowAutoFallback: true,
      });
      const { player } = await mountHook();
      const managed = getManagedVideo(player.video);
      expect(managed.__icetvSwitchToServerProxy?.('timeout')).toBe(true);
      expect(managed.__icetvUsingServerProxy).toBe(true);
    });

    it('discards an old route response after switching episodes', async () => {
      let resolve!: (route: {
        useServerProxy: boolean;
        directManifest: boolean;
        allowAutoFallback: boolean;
      }) => void;
      jest.mocked(resolveSourcePlaybackRoute).mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      );
      const params = createParams();
      const hook = renderHook((value) => useArtPlayer(value), {
        initialProps: params,
      });
      params.currentEpisodeIndexRef.current = 1;
      hook.rerender({ ...params, videoUrl: EPISODE_2, currentEpisodeIndex: 1 });
      await act(flushMicrotasks);
      await act(async () => {
        resolve({
          useServerProxy: true,
          directManifest: false,
          allowAutoFallback: false,
        });
        await flushMicrotasks();
      });
      expect(MockArtplayer.instances).toHaveLength(1);
      expect(MockArtplayer.instances[0].option.url).toBe(EPISODE_2);
    });

    it('keeps in-flight HLS on metadata refresh and consumes latest callbacks', async () => {
      const { params, player, rerender } = await mountHook();
      const hls = getManagedVideo(player.video).hls as unknown as MockHls;
      const started = jest.fn();
      const fresh = {
        ...DETAIL,
        title: 'Updated title',
        episodes: [...DETAIL.episodes, 'https://cdn.example/ep3.m3u8'],
      };
      params.detailRef.current = fresh;
      rerender({
        ...params,
        detail: fresh,
        totalEpisodes: 3,
        onPlaybackStarted: started,
      });
      await act(flushMicrotasks);
      expect(resolveSourcePlaybackRoute).toHaveBeenCalledTimes(1);
      expect(player.switchUrl).not.toHaveBeenCalled();
      expect(hls.stopLoad).not.toHaveBeenCalled();
      expect(reloadDanmaku).not.toHaveBeenCalled();
      emitPlaying(player);
      expect(started).toHaveBeenCalledTimes(1);
    });

    it('updates remapped episode identity without restarting the same URL', async () => {
      const { params, player, rerender } = await mountHook();
      const fresh = { ...DETAIL, episodes: [EPISODE_2, ...DETAIL.episodes] };
      params.detailRef.current = fresh;
      params.currentEpisodeIndexRef.current = 1;
      rerender({
        ...params,
        detail: fresh,
        currentEpisodeIndex: 1,
        totalEpisodes: 3,
      });
      await act(flushMicrotasks);
      expect(resolveSourcePlaybackRoute).toHaveBeenCalledTimes(1);
      expect(player.switchUrl).not.toHaveBeenCalled();
      expect(reloadDanmaku).toHaveBeenCalledWith(
        player,
        expect.objectContaining({ episodeIndex: 1 }),
        params.danmakuEnabledRef,
      );
    });

    it('reuses HLS and reloads danmaku when the actual episode URL changes', async () => {
      const { params, player, rerender } = await mountHook();
      params.currentEpisodeIndexRef.current = 1;
      rerender({ ...params, videoUrl: EPISODE_2, currentEpisodeIndex: 1 });
      await act(flushMicrotasks);
      expect(MockArtplayer.instances).toHaveLength(1);
      expect(player.switchUrl).toHaveBeenCalledWith(EPISODE_2);
      expect(reloadDanmaku).toHaveBeenCalledTimes(1);
      expect(reloadDanmaku).toHaveBeenCalledWith(
        player,
        expect.objectContaining({ episodeIndex: 1, matchEpisodeIndex: 1 }),
        params.danmakuEnabledRef,
      );
    });

    it('初始化 await 期间集索引变化时原地整包刷新弹幕上下文，挂载时同步读到最新 matchEpisodeIndex', async () => {
      const groupedDetail: SearchResult = {
        ...DETAIL,
        episodes: [
          EPISODE_1,
          EPISODE_2,
          'https://cdn.example/line2-ep1/index.m3u8',
          'https://cdn.example/line2-ep2/index.m3u8',
        ],
        episodes_titles: ['第1集', '第2集', '第1集', '第2集'],
        episode_group_kind: 'lines',
        episode_groups: [
          { label: '线路1', count: 2 },
          { label: '线路2', count: 2 },
        ],
      };
      jest.mocked(createDanmakuPluginIfEnabled).mockClear();
      let resolvePlugin!: () => void;
      let mountedContext: Record<string, unknown> | null = null;
      jest
        .mocked(createDanmakuPluginIfEnabled)
        .mockImplementationOnce((context) => {
          return new Promise((resolve) => {
            resolvePlugin = () =>
              resolve((() => {
                mountedContext = { ...context };
              }) as unknown as NonNullable<
                Awaited<ReturnType<typeof createDanmakuPluginIfEnabled>>
              >);
          });
        });

      const params = createParams();
      params.detail = groupedDetail;
      params.detailRef.current = groupedDetail;
      params.totalEpisodes = 4;
      params.currentEpisodeIndex = 1;
      params.currentEpisodeIndexRef.current = 1;
      params.videoUrl = groupedDetail.episodes[1];
      const container = document.createElement('div');
      params.artRef.current = container;

      const sessionMatchEpisodeIndexRef = { current: null as number | null };
      const initPromise = initializeArtPlayer(params, {
        loadingSessionRef: {
          current: {
            pendingInitialResumeTarget: null,
            playbackStartNotified: false,
          },
        },
        autoAdvanceArmedRef: { current: false },
        autoAdvancedRef: { current: false },
        playerMediaKindRef: { current: null },
        sessionEpisodeIndexRef: { current: null },
        sessionMatchEpisodeIndexRef,
        playbackRouteRef: { current: null },
        resumePromptHandledRef: { current: false },
        endPromptsRef: { current: null },
        isCancelled: () => false,
      });

      await flushMicrotasks();
      expect(createDanmakuPluginIfEnabled).toHaveBeenCalledTimes(1);

      // await createDanmakuPluginIfEnabled 期间集索引切到线路 2 第 1 集（全局索引 2）
      params.currentEpisodeIndexRef.current = 2;
      resolvePlugin();
      await initPromise;

      expect(createDanmakuPluginIfEnabled).toHaveBeenCalledTimes(1);
      expect(mountedContext).toMatchObject({
        episodeIndex: 2,
        matchEpisodeIndex: 0,
      });
      expect(sessionMatchEpisodeIndexRef.current).toBe(0);
      if (params.artPlayerRef.current?.video) {
        runManagedVideoCleanup(params.artPlayerRef.current.video);
      }
    });

    it('详情晚到补齐 lines 分组改变 matchEpisodeIndex 时触发一次弹幕重载', async () => {
      const ungroupedDetail: SearchResult = {
        ...DETAIL,
        episodes: [
          EPISODE_1,
          EPISODE_2,
          'https://cdn.example/line2-ep1/index.m3u8',
          'https://cdn.example/line2-ep2/index.m3u8',
        ],
        episodes_titles: ['第1集', '第2集', '第1集', '第2集'],
      };
      const baseParams = createParams();
      baseParams.detail = ungroupedDetail;
      baseParams.detailRef.current = ungroupedDetail;
      baseParams.totalEpisodes = 4;
      baseParams.currentEpisodeIndex = 2;
      baseParams.currentEpisodeIndexRef.current = 2;
      baseParams.videoUrl = ungroupedDetail.episodes[2];
      const { params, player, rerender } = await mountHook(baseParams);
      jest.mocked(reloadDanmaku).mockClear();

      const enriched: SearchResult = {
        ...ungroupedDetail,
        episode_group_kind: 'lines',
        episode_groups: [
          { label: '线路1', count: 2 },
          { label: '线路2', count: 2 },
        ],
      };
      params.detailRef.current = enriched;
      rerender({ ...params, detail: enriched });
      await act(flushMicrotasks);

      expect(reloadDanmaku).toHaveBeenCalledTimes(1);
      expect(reloadDanmaku).toHaveBeenCalledWith(
        player,
        expect.objectContaining({ episodeIndex: 2, matchEpisodeIndex: 0 }),
        params.danmakuEnabledRef,
      );

      // 再次以同一详情重渲染不重复重载
      rerender({ ...params, detail: enriched });
      await act(flushMicrotasks);
      expect(reloadDanmaku).toHaveBeenCalledTimes(1);
    });

    it('WebKit 下 HLS 换集复用播放器与 video，ManagedMediaSource 同步更新 option.url 并驱动起播与续集连播', async () => {
      const key = 'webkitConvertPointFromNodeToPage';
      const previous = Object.getOwnPropertyDescriptor(window, key);
      Object.defineProperty(window, key, {
        configurable: true,
        value: () => undefined,
      });
      try {
        const threeEpisodeDetail: SearchResult = {
          ...DETAIL,
          episodes: [
            EPISODE_1,
            EPISODE_2,
            'https://cdn.example/ep3/index.m3u8',
          ],
          episodes_titles: ['第1集', '第2集', '第3集'],
        };
        const params = createParams();
        params.detail = threeEpisodeDetail;
        params.detailRef.current = threeEpisodeDetail;
        params.totalEpisodes = threeEpisodeDetail.episodes.length;
        params.autoPlayNextEnabled = true;
        params.autoPlayNextEnabledRef.current = true;
        const { player, rerender } = await mountHook(params);
        const video = player.video;
        // 模拟 iOS Safari ManagedMediaSource：video.src 恒为空，Artplayer switchUrl 不会回写 option.url
        player.url = '';
        player.switchUrl.mockImplementation((url: string) => {
          player.option.customType.m3u8(video, url);
          return Promise.resolve();
        });
        params.currentEpisodeIndexRef.current = 1;
        rerender({ ...params, videoUrl: EPISODE_2, currentEpisodeIndex: 1 });
        await act(flushMicrotasks);
        expect(params.cleanupPlayer).not.toHaveBeenCalled();
        expect(MockArtplayer.instances).toHaveLength(1);
        expect(player.switchUrl).toHaveBeenCalledWith(EPISODE_2);
        expect(player.video).toBe(video);
        expect(player.option.url).toBe(EPISODE_2);
        expect(video.autoplay).toBe(false);
        video.play = jest.fn(() => Promise.resolve());
        makeFirstFrameReady(video, 0, 0.36);
        player.emit('video:canplay');
        expect(video.play).not.toHaveBeenCalled();
        makeFirstFrameReady(video);
        player.emit('video:progress');
        await act(flushMicrotasks);
        expect(video.play).toHaveBeenCalledTimes(1);
        expect(video.autoplay).toBe(true);
        // 第 2 集结束后仍能正常触发自动连播进入第 3 集
        player.duration = 120;
        player.currentTime = 120;
        player.emit('video:ended');
        expect(params.handleNextEpisode).toHaveBeenCalledTimes(1);
      } finally {
        if (previous) Object.defineProperty(window, key, previous);
        else Reflect.deleteProperty(window, key);
      }
    });

    it('停靠起播后换集先等缓冲，起播确认才恢复 autoplay', async () => {
      const params = createParams();
      params.startStateRef = {
        current: { parked: true, pendingDuration: null },
      };
      const { player, rerender } = await mountHook(params);
      expect(player.option.autoplay).toBe(false);
      player.video.autoplay = false;
      params.startStateRef.current.parked = false;
      params.currentEpisodeIndexRef.current = 1;
      rerender({ ...params, videoUrl: EPISODE_2, currentEpisodeIndex: 1 });
      await act(flushMicrotasks);
      expect(player.switchUrl).toHaveBeenCalledWith(EPISODE_2);
      expect(player.video.autoplay).toBe(false);
      expect(player.pause).toHaveBeenCalled();
      player.video.play = jest.fn(() => Promise.resolve());
      makeFirstFrameReady(player.video, 0, 0.36);
      player.emit('video:canplay');
      expect(player.video.play).not.toHaveBeenCalled();
      makeFirstFrameReady(player.video);
      const hls = getManagedVideo(player.video).hls as unknown as MockHls;
      hls.emit(MockHls.Events.FRAG_BUFFERED, {});
      await act(flushMicrotasks);
      expect(player.video.play).toHaveBeenCalledTimes(1);
      expect(player.video.autoplay).toBe(true);
    });

    it.each(['source', 'id', 'retry', 'ad'] as const)(
      'reinitializes when %s changes',
      async (field) => {
        const { params, rerender } = await mountHook();
        const updated = { ...params };
        if (field === 'source' || field === 'id') {
          updated.detail = { ...DETAIL, [field]: 'changed' };
          updated.detailRef.current = updated.detail;
        } else if (field === 'retry') {
          updated.playbackRetryNonce = 1;
        } else {
          updated.blockAdEnabled = true;
        }
        rerender(updated);
        await act(flushMicrotasks);
        expect(resolveSourcePlaybackRoute).toHaveBeenCalledTimes(2);
        expect(params.cleanupPlayer).toHaveBeenCalledTimes(1);
        expect(MockArtplayer.instances).toHaveLength(2);
      },
    );
  });

  describe('play 事件', () => {
    it('hls 仍在加载时不重新拉流', async () => {
      const { params, player, hls } = await setupPlayer();

      player.emit('play');

      expect(hls.startLoad).not.toHaveBeenCalled();
      expect(params.setIsPlaying).toHaveBeenCalledWith(true);
    });

    it('自动起播被拦截停止加载后，用户点播放只补拉一次', async () => {
      const { player, video, hls } = await setupPlayer();
      makeFirstFrameReady(video);
      video.play = jest.fn(() =>
        Promise.reject(new DOMException('blocked', 'NotAllowedError')),
      );

      player.emit('video:loadeddata');
      await flushMicrotasks();
      expect(hls.stopLoad).toHaveBeenCalledTimes(1);
      expect(hls.startLoad).not.toHaveBeenCalled();

      player.emit('play');
      player.emit('pause');
      player.emit('play');

      expect(hls.startLoad).toHaveBeenCalledTimes(1);
    });

    it('运行时已释放时保持暂停，不重新拉流', async () => {
      const { player, video, hls } = await setupPlayer();
      hls.stopLoad();
      runManagedVideoCleanup(video);

      player.emit('play');

      expect(video.pause).toHaveBeenCalled();
      expect(hls.startLoad).not.toHaveBeenCalled();
    });
  });

  describe('已起播会话的暂停', () => {
    function trackPaused(video: HTMLVideoElement, initial: boolean) {
      let paused = initial;
      Object.defineProperty(video, 'paused', {
        configurable: true,
        get: () => paused,
      });
      return (next: boolean) => {
        paused = next;
      };
    }

    it('自动起播被拦截后，之后的就绪事件不再代为播放', async () => {
      const { player, video } = await setupPlayer();
      makeFirstFrameReady(video);
      video.play = jest.fn(() =>
        Promise.reject(new DOMException('blocked', 'NotAllowedError')),
      );
      player.emit('video:loadeddata');
      await flushMicrotasks();

      video.play = jest.fn(() => Promise.resolve());
      player.emit('video:progress');
      player.emit('video:canplay');

      expect(video.play).not.toHaveBeenCalled();
    });

    it('播放中回落后用户暂停，画面就绪即收起加载层', async () => {
      jest.mocked(resolveSourcePlaybackRoute).mockResolvedValueOnce({
        useServerProxy: false,
        directManifest: true,
        allowAutoFallback: true,
      });
      const params = createParams();
      params.playbackIntentRef = { current: createVodPlaybackIntent() };
      const { player, video } = await setupPlayer(params);
      const setPaused = trackPaused(video, false);
      video.dispatchEvent(new Event('playing'));
      emitPlaying(player);
      expect(
        getManagedVideo(video).__icetvSwitchToServerProxy!(
          'page-loading-timeout',
        ),
      ).toBe(true);
      expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(true);

      Object.defineProperty(video, 'readyState', {
        configurable: true,
        get: () => 1,
      });
      setPaused(true);
      player.emit('pause');
      expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(true);

      makeFirstFrameReady(video, 0, 0.36);
      player.emit('video:progress');
      expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(false);
    });

    it('资源限流退避期间用户点播放不提前补拉', async () => {
      const { player, hls } = await setupPlayer();
      hls.emit(MockHls.Events.ERROR, {
        type: MockHls.ErrorTypes.NETWORK_ERROR,
        details: 'manifestLoadError',
        fatal: true,
        response: { code: 429 },
        networkDetails: {
          getResponseHeader: (name: string) =>
            name === 'x-icetv-resource-limited' ? '1' : '20',
        },
      });
      expect(hls.stopLoad).toHaveBeenCalled();

      player.emit('play');

      expect(hls.startLoad).not.toHaveBeenCalled();
    });
  });

  describe('起播', () => {
    it.each([false, true])(
      '续播分片末尾等第二片写入才播放并收起遮罩（自动播放被拒：%s）',
      async (blocked) => {
        const params = createParams();
        params.resumeTimeRef.current = 1436;
        params.resumeModeRef.current = 'forced';
        params.onPlaybackStarted = jest.fn();
        const { player, video, hls, loadingSessionRef } =
          await setupPlayer(params);
        player.duration = 1800;
        video.currentTime = 1436;
        makeFirstFrameReady(video, 1432.47, 1436.36);
        video.play = jest.fn(() =>
          blocked
            ? Promise.reject(new DOMException('blocked', 'NotAllowedError'))
            : Promise.resolve(),
        );
        expect(video.autoplay).toBe(false);
        for (const event of [
          'video:loadeddata',
          'video:canplay',
          'video:progress',
        ]) {
          player.emit(event);
        }
        hls.emit(MockHls.Events.FRAG_BUFFERED, {});
        jest.advanceTimersByTime(500);
        expect(video.play).not.toHaveBeenCalled();
        expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(false);
        expect(params.resumeTimeRef.current).toBe(1436);
        expect(loadingSessionRef.current.playbackStartNotified).toBe(false);
        expect(hls.stopLoad).not.toHaveBeenCalled();

        makeFirstFrameReady(video, 1432.47, 1440.25);
        // 不派发 progress/canplay，模拟 MSE 仅通过分片追加通知缓冲增长。
        hls.emit(MockHls.Events.FRAG_BUFFERED, {});
        expect(video.play).toHaveBeenCalledTimes(1);
        expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(false);
        await flushMicrotasks();
        expect(video.autoplay).toBe(true);
        expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(false);
        expect(params.onPlaybackStarted).toHaveBeenCalledTimes(1);
        expect(player.currentTime).toBe(1436);
        expect(hls.startLoad).not.toHaveBeenCalled();
        expect(hls.stopLoad).toHaveBeenCalledTimes(blocked ? 1 : 0);
      },
    );

    it('首次 playing 与 timeupdate 也须经过前向缓冲门禁', async () => {
      const { player, video, params, loadingSessionRef } = await setupPlayer();
      makeFirstFrameReady(video, 0, 0.36);
      Object.defineProperty(video, 'paused', { get: () => false });
      player.emit('video:playing');
      player.emit('video:timeupdate');
      expect(loadingSessionRef.current.playbackStartNotified).toBe(false);
      expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(false);
      expect(video.autoplay).toBe(false);
    });

    it.each(['https://cdn.example/movie.mp4', EPISODE_1])(
      '%s 原生媒体事件在缓冲达标后主动请求起播',
      async (url) => {
        const params = createParams();
        params.videoUrl = url;
        const { player, video } = await setupPlayer(params);
        expect(video.preload).toBe('auto');
        expect(video.autoplay).toBe(false);
        video.play = jest.fn(() => Promise.resolve());
        makeFirstFrameReady(video, 0, 0.36);
        player.emit('video:loadeddata');
        expect(video.play).not.toHaveBeenCalled();
        makeFirstFrameReady(video);
        player.emit('video:progress');
        await flushMicrotasks();
        expect(video.play).toHaveBeenCalledTimes(1);
        expect(video.autoplay).toBe(true);
      },
    );

    it.each([EPISODE_1, 'https://cdn.example/movie.mp4'])(
      '%s 从头播在定时检查与 progress 时保留遮罩，首帧起播后才关闭',
      async (url) => {
        const params = createParams();
        params.videoUrl = url;
        params.clearTargetEpisodeProgressRef.current = true;
        params.resumeModeRef.current = 'forced';
        params.onPlaybackStarted = jest.fn();
        const { player, video, loadingSessionRef } = await setupPlayer(params);
        let resolvePlay!: () => void;
        video.play = jest.fn(
          () =>
            new Promise<void>((resolve) => {
              resolvePlay = resolve;
            }),
        );
        for (const elapsed of [0, 500]) {
          jest.advanceTimersByTime(elapsed);
          player.emit('video:progress');
          expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(false);
          expect(loadingSessionRef.current.playbackStartNotified).toBe(false);
        }
        makeFirstFrameReady(video);
        player.emit('video:loadeddata');
        expect(video.play).toHaveBeenCalledTimes(1);
        expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(false);
        resolvePlay();
        await flushMicrotasks();
        expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(false);
        expect(params.onPlaybackStarted).toHaveBeenCalledTimes(1);
        expect(loadingSessionRef.current.pendingInitialResumeTarget).toBeNull();
      },
    );

    it.each(['video:loadeddata', 'video:seeked'])(
      '续播 seek 落地前保留遮罩，%s 就绪后仍请求播放',
      async (event) => {
        const params = createParams();
        params.resumeTimeRef.current = 237;
        params.resumeModeRef.current = 'forced';
        params.playbackRequestModeRef.current = 'manual-source';
        const { player, video, loadingSessionRef } = await setupPlayer(params);
        player.duration = 1000;
        let seeking = true;
        Object.defineProperty(video, 'seeking', { get: () => seeking });
        Object.defineProperty(video, 'readyState', {
          configurable: true,
          get: () => 1,
        });
        video.play = jest.fn(() => Promise.resolve());
        player.emit('video:progress');
        expect(player.currentTime).toBe(237);
        video.currentTime = 237;
        player.emit('video:progress');
        jest.advanceTimersByTime(500);
        expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(false);
        expect(loadingSessionRef.current.playbackStartNotified).toBe(false);
        expect(video.play).not.toHaveBeenCalled();
        makeFirstFrameReady(video);
        Object.defineProperty(video, 'buffered', {
          get: () => ({ length: 1, start: () => 234, end: () => 250 }),
        });
        player.emit('video:progress');
        expect(video.play).not.toHaveBeenCalled();
        seeking = false;
        player.emit(event);
        expect(video.play).toHaveBeenCalledTimes(1);
        expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(false);
        await flushMicrotasks();
        expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(false);
        expect(loadingSessionRef.current.pendingInitialResumeTarget).toBeNull();
      },
    );

    it.each([0, 1])(
      '未暂停但 readyState=%s 时不关闭遮罩',
      async (readyState) => {
        const { player, video, params, loadingSessionRef } =
          await setupPlayer();
        makeFirstFrameReady(video);
        Object.defineProperties(video, {
          readyState: { get: () => readyState },
          paused: { get: () => false },
        });
        for (const event of [
          'video:progress',
          'video:timeupdate',
          'video:playing',
        ]) {
          player.emit(event);
        }
        jest.advanceTimersByTime(500);
        expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(false);
        expect(loadingSessionRef.current.playbackStartNotified).toBe(false);
      },
    );

    it('历史续播在时长未知时保留恢复资格，seek 成功后才消费', async () => {
      const params = createParams();
      params.resumeTimeRef.current = 540;
      params.resumeModeRef.current = 'history';
      params.allowAutoResumeRef.current = true;
      const { player, loadingSessionRef } = await setupPlayer(params);
      jest.advanceTimersByTime(500);
      expect(player.currentTime).toBe(0);
      expect(params.allowAutoResumeRef.current).toBe(true);
      expect(params.resumeTimeRef.current).toBe(540);
      expect(loadingSessionRef.current.pendingInitialResumeTarget).toBe(540);
      player.duration = 1800;
      player.emit('video:progress');
      expect(player.currentTime).toBe(540);
      expect(params.allowAutoResumeRef.current).toBe(false);
      expect(params.setIsVideoLoading).not.toHaveBeenCalledWith(false);
    });

    it('hls 仍在加载时直接播放，不重新拉流', async () => {
      const { player, video, hls } = await setupPlayer();
      makeFirstFrameReady(video);
      video.play = jest.fn(() => Promise.resolve());

      player.emit('video:loadeddata');

      expect(video.play).toHaveBeenCalledTimes(1);
      expect(hls.startLoad).not.toHaveBeenCalled();
    });

    it('加载已停止时先补拉一次再播放', async () => {
      const { player, video, hls } = await setupPlayer();
      makeFirstFrameReady(video);
      video.play = jest.fn(() => Promise.resolve());
      hls.stopLoad();

      player.emit('video:loadeddata');

      expect(hls.startLoad).toHaveBeenCalledTimes(1);
      expect(video.play).toHaveBeenCalledTimes(1);
    });
  });
});

it('移除内建 video:error 重连后保留项目统计监听', async () => {
  const params = createParams();
  params.handlePlaybackStatsEvent = jest.fn();
  const { player } = await setupPlayer(params);
  expect(player.off).toHaveBeenCalledWith('video:error');
  player.emit('video:error', new Error('media'));
  expect(params.handlePlaybackStatsEvent).toHaveBeenCalledWith('error');
});

it('起播后的显式 seek 可归零稳定进度，程序性续播 seek 保持保护', async () => {
  const { resolveSavedPlaybackTime } = jest.requireActual(
    '@/features/play/lib/playProgressRestore',
  );
  const { applyResumeTime } = jest.requireActual(
    '@/features/play/lib/resumePlayback',
  );
  const { player, params, video } = await setupPlayer();
  makeFirstFrameReady(video);
  player.duration = 1500;
  player.currentTime = 120;
  emitPlaying(player);
  params.stableCurrentTimeRef.current = 120;
  player.currentTime = 0;
  player.emit('video:seeking');
  player.emit('video:seeked');
  expect(params.stableCurrentTimeRef.current).toBe(0);
  expect(resolveSavedPlaybackTime(0, params.stableCurrentTimeRef)).toBe(2);
  applyResumeTime(player, 300);
  player.emit('video:seeking');
  player.emit('video:seeked');
  expect(params.stableCurrentTimeRef.current).toBe(300);
  runManagedVideoCleanup(video);
});

it('禁用内建重连后 video:error 仍驱动原生媒体错误处理', async () => {
  jest.mocked(resolveSourcePlaybackRoute).mockResolvedValue({
    useServerProxy: false,
    directManifest: false,
    allowAutoFallback: false,
  });
  const params = createParams();
  params.videoUrl = 'https://cdn.example/movie.mp4';
  params.onPlaybackRecoveryExhausted = jest.fn();
  const { player, video } = await setupPlayer(params);
  Object.defineProperty(video, 'error', { value: { code: 3 } });
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  player.emit('video:error', new Error('decode'));
  expect(params.onPlaybackRecoveryExhausted).toHaveBeenCalledWith(
    'native-media-error',
    'decode',
  );
  runManagedVideoCleanup(video);
  log.mockRestore();
});

it('原生 MP4 元数据没有画面尺寸时按解码失败交给换源', async () => {
  jest.mocked(resolveSourcePlaybackRoute).mockResolvedValue({
    useServerProxy: false,
    directManifest: true,
    allowAutoFallback: false,
  });
  const params = createParams();
  params.videoUrl = 'https://cdn.example/hevc.mp4';
  params.onPlaybackRecoveryExhausted = jest.fn(() => false);
  const { player, video } = await setupPlayer(params);
  Object.defineProperties(video, {
    videoWidth: { configurable: true, get: () => 0 },
    videoHeight: { configurable: true, get: () => 0 },
  });
  player.emit('video:loadedmetadata');
  expect(params.onPlaybackRecoveryExhausted).toHaveBeenCalledWith(
    'native-video-unsupported',
    'decode',
  );
  expect(params.setError).toHaveBeenCalledWith('当前源加载失败');
  runManagedVideoCleanup(video);
});

it('原生 MP4 播放在 loadedmetadata 后回写真实分辨率并沿用已有速度与延迟', async () => {
  const { resetProbes, seedProbeResults } =
    await import('@/features/play/lib/sourceProbeStore');
  resetProbes();
  jest.mocked(resolveSourcePlaybackRoute).mockResolvedValue({
    useServerProxy: false,
    directManifest: true,
    allowAutoFallback: false,
  });

  // 无已有测速记录：速度回写为未知、延迟为 0
  const params1 = createParams();
  params1.videoUrl = 'https://cdn.example/movie-1.mp4';
  params1.onCurrentSourceVideoInfo = jest.fn();
  const first = await setupPlayer(params1);
  Object.defineProperties(first.video, {
    videoWidth: { configurable: true, get: () => 1920 },
    videoHeight: { configurable: true, get: () => 804 },
  });
  first.player.emit('video:loadedmetadata');
  expect(params1.onCurrentSourceVideoInfo).toHaveBeenCalledWith(
    { quality: '1080p', loadSpeed: '未知', pingTime: 0 },
    { source: DETAIL.source, id: DETAIL.id, videoUrl: params1.videoUrl },
  );
  runManagedVideoCleanup(first.video);

  // 已有有效测速记录：保留速度与延迟，只更新真实分辨率
  seedProbeResults([
    [
      `${DETAIL.source}-${DETAIL.id}`,
      { quality: 'MP4', loadSpeed: '3.2 MB/s', pingTime: 180 },
    ],
  ]);
  const params2 = createParams();
  params2.videoUrl = 'https://cdn.example/movie-2.mp4';
  params2.onCurrentSourceVideoInfo = jest.fn();
  const second = await setupPlayer(params2);
  Object.defineProperties(second.video, {
    videoWidth: { configurable: true, get: () => 1280 },
    videoHeight: { configurable: true, get: () => 536 },
  });
  second.player.emit('video:loadedmetadata');
  expect(params2.onCurrentSourceVideoInfo).toHaveBeenCalledWith(
    { quality: '720p', loadSpeed: '3.2 MB/s', pingTime: 180 },
    { source: DETAIL.source, id: DETAIL.id, videoUrl: params2.videoUrl },
  );
  runManagedVideoCleanup(second.video);
  resetProbes();
});

it('复用换集 B（有续播点）元数据未到就切到 C 时，C 不会被跳到 B 的进度', async () => {
  jest.mocked(resolveSourcePlaybackRoute).mockResolvedValue({
    useServerProxy: false,
    directManifest: true,
    allowAutoFallback: false,
  });
  const EPISODE_3 = 'https://cdn.example/ep3/index.m3u8';
  const detail3: SearchResult = {
    ...DETAIL,
    episodes: [EPISODE_1, EPISODE_2, EPISODE_3],
    episodes_titles: ['第1集', '第2集', '第3集'],
  };
  const params = createParams();
  params.detail = detail3;
  params.detailRef.current = detail3;
  params.totalEpisodes = 3;

  const loadingSessionRef = {
    current: {
      pendingInitialResumeTarget: null as number | null,
      playbackStartNotified: false,
    },
  };
  const sharedState = {
    loadingSessionRef,
    autoAdvanceArmedRef: { current: false },
    autoAdvancedRef: { current: false },
    playerMediaKindRef: { current: null as 'hls' | 'native' | null },
    sessionEpisodeIndexRef: { current: null as number | null },
    sessionMatchEpisodeIndexRef: { current: null as number | null },
    playbackRouteRef: { current: null },
    resumePromptHandledRef: { current: false },
    endPromptsRef: { current: null },
  };

  // A 集建好播放器
  let activeUrl = EPISODE_1;
  await initializeArtPlayer(params, {
    ...sharedState,
    isCancelled: () => activeUrl !== EPISODE_1,
  });
  const player = MockArtplayer.instances[MockArtplayer.instances.length - 1];
  createdVideos.push(player.video);
  player.video.pause = jest.fn();
  player.option.customType.m3u8(player.video, EPISODE_1);

  // 切到 B 集（有续播点 180 秒），但 B 集元数据尚未到达
  activeUrl = EPISODE_2;
  params.videoUrl = EPISODE_2;
  params.currentEpisodeIndex = 1;
  params.currentEpisodeIndexRef.current = 1;
  params.resumeTimeRef.current = 180;
  params.resumeModeRef.current = 'forced';
  await initializeArtPlayer(params, {
    ...sharedState,
    isCancelled: () => activeUrl !== EPISODE_2,
  });

  // 元数据未到就切到 C 集（从头播放）
  activeUrl = EPISODE_3;
  params.videoUrl = EPISODE_3;
  params.currentEpisodeIndex = 2;
  params.currentEpisodeIndexRef.current = 2;
  params.resumeTimeRef.current = null;
  params.resumeModeRef.current = null;
  await initializeArtPlayer(params, {
    ...sharedState,
    isCancelled: () => activeUrl !== EPISODE_3,
  });

  player.currentTime = 0;
  player.duration = 600;
  player.emit('video:loadedmetadata');

  expect(player.currentTime).toBe(0);
  expect(loadingSessionRef.current.pendingInitialResumeTarget).toBeNull();
  runManagedVideoCleanup(player.video);
});

it('canplay 内的延时恢复在播放器失效或运行时释放后不再修改旧实例', async () => {
  jest.mocked(resolveSourcePlaybackRoute).mockResolvedValue({
    useServerProxy: false,
    directManifest: true,
    allowAutoFallback: false,
  });
  jest.useFakeTimers();
  try {
    const params = createParams();
    params.lastVolumeRef.current = 0.3;
    params.lastPlaybackRateRef.current = 1.5;
    const { player, video } = await setupPlayer(params);
    player.volume = 0.7;
    player.playbackRate = 1;
    player.notice.show = '保留提示';

    player.emit('video:canplay');
    // 下一帧回调执行前，运行时已释放（换源/卸载）
    runManagedVideoCleanup(video);
    jest.advanceTimersByTime(10);

    expect(player.volume).toBe(0.7);
    expect(player.playbackRate).toBe(1);
    expect(player.notice.show).toBe('保留提示');
  } finally {
    jest.useRealTimers();
  }
});

it('已起播且无恢复等待时，后续分片缓冲与 progress 不再重复 setState 或派发起播事件', async () => {
  jest.mocked(resolveSourcePlaybackRoute).mockResolvedValue({
    useServerProxy: false,
    directManifest: true,
    allowAutoFallback: true,
  });
  const params = createParams();
  const { player, video, hls } = await setupPlayer(params);
  Object.defineProperty(video, 'paused', {
    configurable: true,
    get: () => false,
  });
  makeFirstFrameReady(video, 0, 20);
  const routeStartedSpy = jest.fn();
  video.addEventListener('icetv:vod-route-started', routeStartedSpy);

  // 首次起播完成
  player.emit('video:playing');
  expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(false);
  expect(params.setRealtimeLoadSpeed).toHaveBeenLastCalledWith('');
  expect(routeStartedSpy).toHaveBeenCalledTimes(1);

  jest.mocked(params.setIsVideoLoading).mockClear();
  jest.mocked(params.setRealtimeLoadSpeed).mockClear();
  routeStartedSpy.mockClear();

  // 正常播放期间反复分片加载、缓冲与 progress：零 setState、零事件派发
  hls.emit(MockHls.Events.FRAG_LOADED, {
    frag: {
      sn: 2,
      type: 'main',
      level: 0,
      stats: {
        loaded: 2 * 1024 * 1024,
        total: 2 * 1024 * 1024,
        loading: { start: 100, first: 120, end: 1120 },
      },
    },
  });
  hls.emit(MockHls.Events.FRAG_BUFFERED, {});
  player.emit('video:progress');
  player.emit('video:loadeddata');

  expect(params.setIsVideoLoading).not.toHaveBeenCalled();
  expect(params.setRealtimeLoadSpeed).not.toHaveBeenCalled();
  expect(routeStartedSpy).not.toHaveBeenCalled();

  // 线路回落进入恢复等待后，恢复完成会收起加载层并补报一次新线路成功
  hls.emit(MockHls.Events.ERROR, {
    type: MockHls.ErrorTypes.NETWORK_ERROR,
    details: 'manifestLoadError',
    fatal: true,
    response: { code: 502 },
  });
  expect(params.setIsVideoLoading).toHaveBeenLastCalledWith(true);
  jest.mocked(params.setIsVideoLoading).mockClear();
  jest.mocked(params.setRealtimeLoadSpeed).mockClear();

  hls.emit(MockHls.Events.FRAG_BUFFERED, {});
  expect(params.setIsVideoLoading).toHaveBeenCalledTimes(1);
  expect(params.setIsVideoLoading).toHaveBeenCalledWith(false);
  expect(params.setRealtimeLoadSpeed).toHaveBeenCalledTimes(1);
  expect(params.setRealtimeLoadSpeed).toHaveBeenCalledWith('');
  expect(routeStartedSpy).toHaveBeenCalledTimes(1);

  runManagedVideoCleanup(video);
});
