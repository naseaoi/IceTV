import {
  act,
  fireEvent,
  render as renderView,
  screen,
} from '@testing-library/react';
import type Artplayer from 'artplayer';
import type { ComponentProps, ReactNode } from 'react';
import { Activity } from 'react';

import { DocumentTitleProvider } from '@/components/DocumentTitle';
import type { PlayMainContent } from '@/features/play/components/PlayMainContent';
import type { useArtPlayer } from '@/features/play/hooks/useArtPlayer';
import type {
  updateVideoUrl,
  usePlayInit,
} from '@/features/play/hooks/usePlayInit';
import type { usePlayProgress } from '@/features/play/hooks/usePlayProgress';
import type { useSourceSwitch } from '@/features/play/hooks/useSourceSwitch';
import { fetchCompletion } from '@/features/play/lib/completion-client';
import {
  holdBackgroundSourceProbes,
  releaseBackgroundSourceProbes,
} from '@/features/play/lib/sourceProbeStore';
import { createVodPlaybackIntent } from '@/features/play/lib/vodPlaybackIntent';
import { PlayPageClient } from '@/features/play/PlayPageClient';
import { useParty } from '@/features/watch-party/hooks/party-context';
import type { PartySession } from '@/features/watch-party/lib/party-session';
import { usePlayerKeyboard } from '@/hooks/usePlayerKeyboard';
import { deduplicatePlayRecords } from '@/lib/db.client';
import { buildLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { PLAYER_EXIT_EVENT } from '@/lib/navigation-return';
import type { SearchResult } from '@/lib/types';

function render(ui: ReactNode) {
  return renderView(ui, { wrapper: DocumentTitleProvider });
}

type PlayInitParams = Parameters<typeof usePlayInit>[0];
type ArtPlayerParams = Parameters<typeof useArtPlayer>[0];
type LazyResolveOptions = { signal?: AbortSignal; forceRefresh?: boolean };
type SourceSwitchParams = Parameters<typeof useSourceSwitch>[0];
type MainContentProps = ComponentProps<typeof PlayMainContent>;

const mockSearchParams = new URLSearchParams(
  'source=giri&id=giri-id&title=测试剧',
);
const mockSourceSwitch = {
  playbackIntentRef: { current: createVodPlaybackIntent() },
  handleSourceChange: jest.fn(),
  handleLoadingTimeout: jest.fn(),
  handlePlaybackRecoveryExhausted: jest.fn(),
  handlePlaybackResourceDeferred: jest.fn(),
  handleEpisodeUrlResolveFailed: jest.fn(),
  resetAutoSourceSwitch: jest.fn(),
  finalizePendingSourceSwitchCleanup: jest.fn(),
  stopActiveHlsLoading: jest.fn(),
  restartCurrentPlayback: jest.fn(),
  showPendingPlaybackNotice: jest.fn(),
  clearSourceSwitchTarget: jest.fn(),
};
const mockUseSourceSwitch = jest.fn<
  typeof mockSourceSwitch,
  [SourceSwitchParams]
>(() => mockSourceSwitch);
const mockUsePlayInit = jest.fn<void, [PlayInitParams]>();
const mockUpdateVideoUrl = jest.fn<void, Parameters<typeof updateVideoUrl>>();
const mockUseArtPlayer = jest.fn<void, [ArtPlayerParams]>();
const mockPlayMainContent = jest.fn<null, [MainContentProps]>(() => null);
const mockPlayProgress = {
  startStateRef: { current: { parked: false, pendingDuration: null } },
  resolveStartDuration: jest.fn(),
  cancelPlaybackStart: jest.fn(),
  saveCurrentPlayProgress: jest.fn(),
  savePlaybackCheckpoint: jest.fn(),
  requestWakeLock: jest.fn(),
  releaseWakeLock: jest.fn(),
};
const mockUsePlayProgress = jest.fn<
  typeof mockPlayProgress,
  [Parameters<typeof usePlayProgress>[0]]
>(() => mockPlayProgress);
const mockPlaybackStatsReporter = {
  viewerCount: 0,
  updateViewerCount: jest.fn(),
  startPlaybackStatsSession: jest.fn(),
  reportPlaybackStats: jest.fn(),
  handlePlaybackStatsEvent: jest.fn(),
};
const mockPlaybackStatsRecorder = {
  recordPlaybackStarted: jest.fn(),
  recordPlaybackFailed: jest.fn(),
};
const mockEpisodeSwitch = {
  handleEpisodeChange: jest.fn(),
  handlePreviousEpisode: jest.fn(),
  handleNextEpisode: jest.fn(),
};
const mockDanmakuPreference = {
  enabledRef: { current: false },
  onEnabledChange: jest.fn(),
};
const mockPeekResolvedLazyEpisodeUrl = jest.fn<string | null, [string, string]>(
  () => null,
);
const mockPendingLazyResolutions = new Map<
  string,
  { resolve: (url: string) => void; reject: (error: unknown) => void }
>();
const mockResolveLazyEpisodeUrl = jest.fn(
  (_source: string, lazyUrl: string, _options?: LazyResolveOptions) =>
    new Promise<string>((resolve, reject) => {
      mockPendingLazyResolutions.set(lazyUrl, { resolve, reject });
    }),
);
const mockCancelNextEpisodePreload = jest.fn();
const mockClearFragmentMemoryCache = jest.fn();
const mockGetVodRuntimeSourceUrl = jest.fn<string | null, [HTMLVideoElement]>(
  () => null,
);

jest.mock('next/navigation', () => ({
  usePathname: () => '/play',
  useSearchParams: () => mockSearchParams,
}));

jest.mock('@/components/AuthenticatedRoute', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

jest.mock(
  '@/features/play/components/EpisodeSelector/FollowedOpinions',
  () => ({
    useFollowedOpinions: () => null,
  }),
);

jest.mock('@/features/play/components/PlayMainContent', () => ({
  PlayMainContent: (props: MainContentProps) => mockPlayMainContent(props),
}));

jest.mock('@/features/play/components/PlayStateViews', () => ({
  PlayErrorView: () => null,
}));

jest.mock('@/features/play/hooks/useArtPlayer', () => ({
  useArtPlayer: (params: ArtPlayerParams) => mockUseArtPlayer(params),
}));

jest.mock('@/features/play/hooks/useAuthRecovery', () => ({
  useAuthRecovery: () => ({
    authRecoveryVisible: false,
    authRecoveryReasonMessage: '',
    dismissAuthRecovery: jest.fn(),
    handleReloginAndRecover: jest.fn(),
  }),
}));

jest.mock('@/features/play/hooks/useDanmakuPreference', () => ({
  useDanmakuPreference: () => mockDanmakuPreference,
}));

jest.mock('@/features/play/hooks/useDanmakuWarmup', () => ({
  useDanmakuWarmup: jest.fn(),
}));

jest.mock('@/features/play/hooks/useEpisodeSwitch', () => ({
  useEpisodeSwitch: () => mockEpisodeSwitch,
}));

jest.mock('@/features/play/hooks/usePlayFavorite', () => ({
  usePlayFavorite: () => ({ handleToggleFavorite: jest.fn() }),
}));

jest.mock('@/features/play/hooks/usePlayInit', () => ({
  updateVideoUrl: (...args: Parameters<typeof updateVideoUrl>) =>
    mockUpdateVideoUrl(...args),
  usePlayInit: (params: PlayInitParams) => mockUsePlayInit(params),
}));

jest.mock('@/features/play/hooks/usePlayProgress', () => ({
  usePlayProgress: (params: Parameters<typeof usePlayProgress>[0]) =>
    mockUsePlayProgress(params),
}));

jest.mock('@/features/play/hooks/useSkipConfig', () => ({
  useSkipConfig: () => ({
    handleSkipConfigChange: jest.fn(),
    registerSkipConfigMigration: jest.fn().mockResolvedValue(true),
  }),
}));

jest.mock('@/features/play/hooks/useSourcePlaybackStatsRecorder', () => ({
  useSourcePlaybackStatsRecorder: () => mockPlaybackStatsRecorder,
}));

jest.mock('@/features/play/hooks/useSourceSwitch', () => ({
  useSourceSwitch: (params: SourceSwitchParams) => mockUseSourceSwitch(params),
}));

jest.mock('@/features/play/lib/completion-client', () => ({
  fetchCompletion: jest.fn(),
  markCompletionCelebrated: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/video-reviews.client', () => ({
  fetchMyVideoReview: jest.fn().mockResolvedValue(null),
  saveVideoReview: jest.fn(),
}));

jest.mock('@/features/play/lib/danmaku/attach', () => ({
  applyDanmakuHeatmapVisibility: jest.fn(),
  emitUserDanmaku: jest.fn(),
  ensureDanmakuLoaded: jest.fn(),
  getDanmakuPluginApi: jest.fn(),
  preloadDanmakuPluginIfEnabled: jest.fn(),
  reloadDanmaku: jest.fn(),
}));

jest.mock('@/features/play/lib/fragmentMemoryCache', () => ({
  fragmentMemoryCache: { clear: () => mockClearFragmentMemoryCache() },
}));

jest.mock('@/features/play/lib/lazyEpisode', () => ({
  peekResolvedLazyEpisodeUrl: (source: string, lazyUrl: string) =>
    mockPeekResolvedLazyEpisodeUrl(source, lazyUrl),
  resolveLazyEpisodeUrl: (
    source: string,
    lazyUrl: string,
    options?: LazyResolveOptions,
  ) => mockResolveLazyEpisodeUrl(source, lazyUrl, options),
}));

jest.mock('@/features/play/lib/nextEpisodePreload', () => ({
  cancelNextEpisodePreload: () => mockCancelNextEpisodePreload(),
}));

jest.mock('@/features/play/lib/sourceProbeStore', () => ({
  writePlayerInfo: jest.fn(),
  holdBackgroundSourceProbes: jest.fn(),
  releaseBackgroundSourceProbes: jest.fn(),
}));

jest.mock('@/features/play/lib/vodHlsRuntime', () => ({
  getVodRuntimeSourceUrl: (video: HTMLVideoElement) =>
    mockGetVodRuntimeSourceUrl(video),
}));

jest.mock('@/features/playback-stats/hooks/usePlaybackStatsReporter', () => ({
  usePlaybackStatsReporter: () => mockPlaybackStatsReporter,
}));

jest.mock('@/hooks/useBackNavigation', () => ({
  useBackNavigation: () => jest.fn(),
}));

jest.mock('@/hooks/usePlayerKeyboard', () => ({
  usePlayerKeyboard: jest.fn(),
}));

jest.mock('@/lib/db.client', () => ({
  ...jest.requireActual('@/lib/db.client'),
  deduplicatePlayRecords: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/player-runtime', () => ({
  destroyManagedHls: jest.fn(),
  preloadPlayerModules: jest.fn(),
  runManagedVideoCleanup: jest.fn(),
}));

jest.mock('@/lib/proxy-modes', () => ({
  preloadProxyModes: jest.fn(),
}));

const LAZY_EPISODES = [1, 2, 3].map((episode) =>
  buildLazyEpisodeUrl('giri', `/playGV100-1-${episode}/`),
);

const LAZY_DETAIL: SearchResult = {
  id: 'giri-id',
  title: '测试剧',
  poster: '',
  episodes: LAZY_EPISODES,
  episodes_titles: ['第1集', '第2集', '第3集'],
  source: 'giri',
  source_name: 'Giri',
  year: '2024',
};

function lastArg<T>(mock: jest.Mock<unknown, [T]>): T {
  const { calls } = mock.mock;
  return calls[calls.length - 1][0];
}

const latestPlayInit = () => lastArg(mockUsePlayInit);
const latestSourceSwitch = () => lastArg(mockUseSourceSwitch);
const latestVideoUrl = () => lastArg(mockUseArtPlayer).videoUrl;

function renderLoadedPage() {
  const view = render(<PlayPageClient />);
  act(() => {
    latestPlayInit().setDetail(LAZY_DETAIL);
    latestPlayInit().setLoading(false);
  });
  return view;
}

function switchToEpisode(index: number) {
  act(() => {
    latestPlayInit().setCurrentEpisodeIndex(index);
  });
}

async function settleLazyEpisode(lazyUrl: string, resolvedUrl: string | null) {
  const pending = mockPendingLazyResolutions.get(lazyUrl);
  await act(async () => {
    if (resolvedUrl) {
      pending?.resolve(resolvedUrl);
    } else {
      pending?.reject(new Error('解析失败'));
    }
  });
}

describe('PlayPageClient', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSourceSwitch.playbackIntentRef.current = createVodPlaybackIntent();
    mockPendingLazyResolutions.clear();
    mockPeekResolvedLazyEpisodeUrl.mockImplementation(() => null);
    mockGetVodRuntimeSourceUrl.mockImplementation(() => null);
    sessionStorage.clear();
  });

  it('首次决策期间选集回调与键盘切集不改变目标，放行后恢复', () => {
    render(<PlayPageClient />);
    const changeTargets = () => {
      lastArg(mockPlayMainContent).onEpisodeChange(1);
      const handlers = jest
        .mocked(usePlayerKeyboard)
        .mock.calls.at(-1)?.[0].episodeHandlers;
      handlers?.handlePreviousEpisode();
      handlers?.handleNextEpisode();
    };
    act(changeTargets);
    expect(mockEpisodeSwitch.handleEpisodeChange).not.toHaveBeenCalled();
    expect(mockEpisodeSwitch.handlePreviousEpisode).not.toHaveBeenCalled();
    expect(mockEpisodeSwitch.handleNextEpisode).not.toHaveBeenCalled();
    act(() => latestPlayInit().setLoading(false));
    act(changeTargets);
    expect(mockEpisodeSwitch.handleEpisodeChange).toHaveBeenCalledTimes(1);
    expect(mockEpisodeSwitch.handlePreviousEpisode).toHaveBeenCalledTimes(1);
    expect(mockEpisodeSwitch.handleNextEpisode).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    '标题入口 prefer=%s 从搜索到媒体就绪始终由播放器内加载状态承接',
    (prefer) => {
      const originalQuery = mockSearchParams.toString();
      mockSearchParams.delete('source');
      mockSearchParams.delete('id');
      if (prefer) mockSearchParams.set('prefer', 'true');
      try {
        render(<PlayPageClient />);
        expect(lastArg(mockPlayMainContent)).toMatchObject({
          isVideoLoading: true,
          startupMessage: '正在搜索播放源...',
          currentEpisodeIndex: -1,
        });
        act(() => {
          latestPlayInit().setDetail(LAZY_DETAIL);
          latestPlayInit().setLoadingStage('ready');
        });
        expect(lastArg(mockPlayMainContent)).toMatchObject({
          isVideoLoading: true,
          startupMessage: '正在准备播放...',
          currentEpisodeIndex: -1,
        });
        act(() => latestPlayInit().setLoading(false));
        expect(lastArg(mockPlayMainContent)).toMatchObject({
          isVideoLoading: true,
          startupMessage: undefined,
        });
        act(() => lastArg(mockUseArtPlayer).setIsVideoLoading(false));
        expect(lastArg(mockPlayMainContent).isVideoLoading).toBe(false);
      } finally {
        mockSearchParams.delete('prefer');
        new URLSearchParams(originalQuery).forEach((value, key) => {
          mockSearchParams.set(key, value);
        });
      }
    },
  );

  it('决策等待期间标题只显示作品名且选集没有当前集高亮', () => {
    render(<PlayPageClient />);
    act(() => latestPlayInit().setDetail(LAZY_DETAIL));
    expect(document.title).toContain('测试剧');
    expect(document.title).not.toContain('第1集');
    expect(lastArg(mockPlayMainContent).currentEpisodeIndex).toBe(-1);
    act(() => {
      latestPlayInit().setCurrentEpisodeIndex(2);
      latestPlayInit().setLoading(false);
    });
    expect(document.title).toContain('第3集');
    expect(lastArg(mockPlayMainContent).currentEpisodeIndex).toBe(2);
  });

  it('门禁或加载回退没有播放组件时保留唯一站点标题', () => {
    const { rerender } = render(<p>需要登录</p>);
    expect(document.title).toBe('IceTV');
    expect(document.querySelectorAll('title')).toHaveLength(1);
    rerender(<PlayPageClient />);
    expect(document.title).toContain('测试剧');
    expect(document.querySelectorAll('title')).toHaveLength(1);
    rerender(<p>正在加载</p>);
    expect(document.title).toBe('IceTV');
    expect(document.querySelectorAll('title')).toHaveLength(1);
  });

  it('路由隐藏后重新显示恢复 React 标题，离开后移除播放标题', () => {
    const page = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <PlayPageClient />
      </Activity>
    );
    const { rerender, unmount } = render(page('visible'));
    act(() => {
      latestPlayInit().setDetail(LAZY_DETAIL);
      latestPlayInit().setCurrentEpisodeIndex(2);
      latestPlayInit().setLoading(false);
    });
    const title = document.title;
    expect(title).toContain('第3集');
    expect(document.querySelectorAll('title')).toHaveLength(1);
    rerender(page('hidden'));
    expect(document.title).toBe('IceTV');
    expect(document.querySelectorAll('title')).toHaveLength(1);
    rerender(page('visible'));
    expect(document.title).toBe(title);
    expect(document.querySelectorAll('title')).toHaveLength(1);
    unmount();
    expect(document.querySelectorAll('title')).toHaveLength(0);
  });

  it('首播和换集暂缓测速，当前源起播、失败或错误后放行', async () => {
    renderLoadedPage();
    expect(holdBackgroundSourceProbes).toHaveBeenCalledTimes(1);
    act(() => lastArg(mockUsePlayProgress).onRestoreEpisodeChange?.());
    expect(holdBackgroundSourceProbes).toHaveBeenCalledTimes(2);
    await settleLazyEpisode(LAZY_EPISODES[0], 'https://cdn.example/ep1.m3u8');
    const player = lastArg(mockUseArtPlayer);
    player.artPlayerRef.current = {
      video: document.createElement('video'),
    } as Artplayer;
    mockGetVodRuntimeSourceUrl.mockReturnValue(player.videoUrl);
    act(() => player.onPlaybackStarted?.());
    expect(releaseBackgroundSourceProbes).toHaveBeenCalledTimes(1);
    act(() => latestSourceSwitch().onPlaybackStartFailed?.());
    expect(releaseBackgroundSourceProbes).toHaveBeenCalledTimes(2);
    act(() => latestPlayInit().setError('请切换源站'));
    expect(releaseBackgroundSourceProbes).toHaveBeenCalledTimes(3);
  });

  it('离开事件在卸载前重置播放意图，取消候选等待，卸载后移除监听', () => {
    const { unmount } = renderLoadedPage();
    act(() => window.dispatchEvent(new Event(PLAYER_EXIT_EVENT)));
    expect(mockSourceSwitch.resetAutoSourceSwitch).toHaveBeenCalledTimes(1);
    unmount();
    act(() => window.dispatchEvent(new Event(PLAYER_EXIT_EVENT)));
    expect(mockSourceSwitch.resetAutoSourceSwitch).toHaveBeenCalledTimes(1);
  });

  it('历史恢复换集回调同步重置意图，换源提交索引不触发通用重置', () => {
    renderLoadedPage();
    const restore = lastArg(mockUsePlayProgress);
    act(() => lastArg(mockUseArtPlayer).setIsVideoLoading(false));
    expect(lastArg(mockPlayMainContent).isVideoLoading).toBe(false);
    act(() => restore.onRestoreEpisodeChange?.());
    expect(lastArg(mockPlayMainContent).isVideoLoading).toBe(true);
    expect(mockSourceSwitch.resetAutoSourceSwitch).toHaveBeenCalledTimes(1);
    act(() => latestSourceSwitch().setCurrentEpisodeIndex(1));
    expect(mockSourceSwitch.resetAutoSourceSwitch).toHaveBeenCalledTimes(1);
  });

  it('换集、换源开始和卸载向懒解析传递取消信号', () => {
    const { unmount } = renderLoadedPage();
    const firstSignal =
      mockResolveLazyEpisodeUrl.mock.calls.at(-1)?.[2]?.signal;
    expect(firstSignal?.aborted).toBe(false);
    switchToEpisode(1);
    expect(firstSignal?.aborted).toBe(true);
    const secondSignal =
      mockResolveLazyEpisodeUrl.mock.calls.at(-1)?.[2]?.signal;
    act(() => latestSourceSwitch().cancelEpisodeResolve?.());
    expect(secondSignal?.aborted).toBe(true);
    switchToEpisode(2);
    const thirdSignal =
      mockResolveLazyEpisodeUrl.mock.calls.at(-1)?.[2]?.signal;
    unmount();
    expect(thirdSignal?.aborted).toBe(true);
    expect(
      mockSourceSwitch.handleEpisodeUrlResolveFailed,
    ).not.toHaveBeenCalled();
  });

  it.each([
    'https://cdn.example/fresh.m3u8',
    'https://cdn.example/rejected.m3u8',
  ])(
    'refreshes a cached lazy URL only once per playback intent and reloads %s',
    async (freshUrl) => {
      const rejectedUrl = 'https://cdn.example/rejected.m3u8';
      mockPeekResolvedLazyEpisodeUrl.mockReturnValueOnce(rejectedUrl);
      renderLoadedPage();
      const forbidden = lastArg(mockUseArtPlayer).onPlaybackUrlForbidden!;
      const signal = new AbortController().signal;
      const refresh = forbidden(rejectedUrl, signal);
      expect(mockResolveLazyEpisodeUrl).toHaveBeenCalledWith(
        LAZY_DETAIL.source,
        LAZY_EPISODES[0],
        expect.objectContaining({ forceRefresh: true }),
      );
      expect(forbidden(rejectedUrl, signal)).toBeUndefined();
      await settleLazyEpisode(LAZY_EPISODES[0], freshUrl);
      await expect(refresh).resolves.toBe(true);
      expect(latestVideoUrl()).toBe(freshUrl);
      expect(mockSourceSwitch.restartCurrentPlayback).toHaveBeenCalledTimes(1);
      expect(forbidden(freshUrl, signal)).toBeUndefined();
    },
  );

  it.each([429, 503])(
    '403 强刷解析 HTTP %s 资源受限时向运行时返回明确暂缓类别',
    async (status) => {
      const rejectedUrl = 'https://cdn.example/quota.m3u8';
      mockPeekResolvedLazyEpisodeUrl.mockReturnValueOnce(rejectedUrl);
      renderLoadedPage();
      const originalFetch = global.fetch;
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status,
        headers: {
          get: (name: string) =>
            name === 'x-icetv-resource-limited' ? '1' : null,
        },
        json: async () => ({ error: '暂缓' }),
      });
      const realResolve = jest.requireActual<
        typeof import('@/features/play/lib/lazyEpisode')
      >('@/features/play/lib/lazyEpisode').resolveLazyEpisodeUrl;
      mockResolveLazyEpisodeUrl.mockImplementationOnce(realResolve);
      try {
        const player = lastArg(mockUseArtPlayer);
        await expect(
          player.onPlaybackUrlForbidden!(
            rejectedUrl,
            new AbortController().signal,
          ),
        ).resolves.toBe('deferred');
        expect(global.fetch).toHaveBeenCalledWith(
          expect.stringContaining('&refresh=1'),
          expect.anything(),
        );
        expect(player.onPlaybackResourceDeferred).toBe(
          mockSourceSwitch.handlePlaybackResourceDeferred,
        );
        expect(
          mockSourceSwitch.handleEpisodeUrlResolveFailed,
        ).not.toHaveBeenCalled();
        expect(mockSourceSwitch.restartCurrentPlayback).not.toHaveBeenCalled();
        expect(latestVideoUrl()).toBe(rejectedUrl);
      } finally {
        global.fetch = originalFetch;
      }
    },
  );

  it('does not force-resolve a direct URL or apply a refresh after switching episodes', async () => {
    const rejectedUrl = 'https://cdn.example/rejected.m3u8';
    mockPeekResolvedLazyEpisodeUrl.mockReturnValueOnce(rejectedUrl);
    renderLoadedPage();
    const forbidden = lastArg(mockUseArtPlayer).onPlaybackUrlForbidden!;
    const signal = new AbortController().signal;
    expect(
      forbidden('https://cdn.example/direct.m3u8', signal),
    ).toBeUndefined();
    const refresh = forbidden(rejectedUrl, signal);
    switchToEpisode(1);
    await settleLazyEpisode(LAZY_EPISODES[0], 'https://cdn.example/stale.m3u8');
    await expect(refresh).resolves.toBe(true);
    expect(latestVideoUrl()).not.toBe('https://cdn.example/stale.m3u8');
    expect(mockSourceSwitch.restartCurrentPlayback).not.toHaveBeenCalled();
  });

  it('普通详情等待不创建预算，懒解析开始登记源尝试且解析完成保留起点', async () => {
    const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
    render(<PlayPageClient />);
    act(() => latestPlayInit().setDetail(LAZY_DETAIL));
    expect(mockSourceSwitch.playbackIntentRef.current.activeSource).toBeNull();
    clock.mockReturnValue(50_000);
    act(() => latestPlayInit().setLoading(false));
    const attempt = mockSourceSwitch.playbackIntentRef.current.activeSource;
    expect(attempt?.source).toBe('giri');
    expect(attempt?.startedAt).toBe(50_000);
    clock.mockReturnValue(55_000);
    await settleLazyEpisode(LAZY_EPISODES[0], 'https://cdn.example/ep1.m3u8');
    expect(mockSourceSwitch.playbackIntentRef.current.activeSource).toBe(
      attempt,
    );
    expect(attempt?.startedAt).toBe(50_000);
    clock.mockRestore();
  });

  describe('起播放行前不派生播放地址', () => {
    // 模拟起播提交详情后历史恢复改到第 3 集，起播随后才放行
    function renderRestoredBeforeRelease(detail: SearchResult) {
      render(<PlayPageClient />);
      act(() => {
        latestPlayInit().setDetail(detail);
      });
      act(() => {
        latestPlayInit().setCurrentEpisodeIndex(2);
      });
    }

    function releaseStartup() {
      act(() => {
        latestPlayInit().setLoading(false);
      });
    }

    it('放行前不派生地址，放行后只按历史恢复定下的集派生', () => {
      const episodeUrls = [1, 2, 3].map(
        (episode) => `https://cdn.example/${episode}.m3u8`,
      );
      renderRestoredBeforeRelease({ ...LAZY_DETAIL, episodes: episodeUrls });
      expect(mockUpdateVideoUrl).not.toHaveBeenCalled();

      releaseStartup();

      const derivedIndexes = mockUpdateVideoUrl.mock.calls.map(
        ([, episodeIndex]) => episodeIndex,
      );
      expect(derivedIndexes.length).toBeGreaterThan(0);
      expect(new Set(derivedIndexes)).toEqual(new Set([2]));
    });

    it('逐集解析型源放行前不解析，放行后只解析历史恢复定下的集', async () => {
      renderRestoredBeforeRelease(LAZY_DETAIL);
      expect(mockResolveLazyEpisodeUrl).not.toHaveBeenCalled();

      releaseStartup();

      expect(
        mockResolveLazyEpisodeUrl.mock.calls.map(([, lazyUrl]) => lazyUrl),
      ).toEqual([LAZY_EPISODES[2]]);
      await settleLazyEpisode(LAZY_EPISODES[2], 'https://cdn.example/3.m3u8');
      expect(latestVideoUrl()).toBe('https://cdn.example/3.m3u8');
    });
  });

  it('逐集解析换到未缓存的集时停掉上一集的运行时并清空地址，解析后换上新地址', async () => {
    renderLoadedPage();
    await settleLazyEpisode(LAZY_EPISODES[0], 'https://cdn.example/1.m3u8');
    expect(latestVideoUrl()).toBe('https://cdn.example/1.m3u8');
    mockSourceSwitch.stopActiveHlsLoading.mockClear();

    switchToEpisode(1);
    expect(mockSourceSwitch.stopActiveHlsLoading).toHaveBeenCalledTimes(1);
    expect(latestVideoUrl()).toBe('');

    await settleLazyEpisode(LAZY_EPISODES[1], 'https://cdn.example/2.m3u8');
    expect(latestVideoUrl()).toBe('https://cdn.example/2.m3u8');
    expect(mockSourceSwitch.stopActiveHlsLoading).toHaveBeenCalledTimes(1);
  });

  it('命中解析缓存的集直接换上新地址，不停运行时也不清空', async () => {
    mockPeekResolvedLazyEpisodeUrl.mockImplementation((_source, lazyUrl) =>
      lazyUrl === LAZY_EPISODES[2] ? 'https://cdn.example/3.m3u8' : null,
    );
    renderLoadedPage();
    await settleLazyEpisode(LAZY_EPISODES[0], 'https://cdn.example/1.m3u8');
    mockSourceSwitch.stopActiveHlsLoading.mockClear();
    const renderedBefore = mockUseArtPlayer.mock.calls.length;

    switchToEpisode(2);

    expect(mockSourceSwitch.stopActiveHlsLoading).not.toHaveBeenCalled();
    expect(latestVideoUrl()).toBe('https://cdn.example/3.m3u8');
    const renderedUrls = mockUseArtPlayer.mock.calls
      .slice(renderedBefore)
      .map(([params]) => params.videoUrl);
    expect(renderedUrls).not.toContain('');
  });

  it('换源开始后作废进行中的逐集解析，解析结果和失败都不再落到页面', async () => {
    renderLoadedPage();
    const { sourceChangeRequestIdRef } = latestSourceSwitch();

    sourceChangeRequestIdRef.current += 1;
    await settleLazyEpisode(LAZY_EPISODES[0], 'https://cdn.example/1.m3u8');
    expect(latestVideoUrl()).toBe('');

    switchToEpisode(1);
    sourceChangeRequestIdRef.current += 1;
    await settleLazyEpisode(LAZY_EPISODES[1], null);
    expect(
      mockSourceSwitch.handleEpisodeUrlResolveFailed,
    ).not.toHaveBeenCalled();

    // 没有换源介入时解析失败照常交给换源逻辑
    switchToEpisode(2);
    await settleLazyEpisode(LAZY_EPISODES[2], null);
    expect(
      mockSourceSwitch.handleEpisodeUrlResolveFailed,
    ).toHaveBeenCalledTimes(1);
  });

  it('点击当前集与越界选集保留当前播放意图', () => {
    renderLoadedPage();
    const choose = (index: number) =>
      act(() => lastArg(mockPlayMainContent).onEpisodeChange(index));
    choose(0);
    choose(-1);
    choose(999);
    expect(mockSourceSwitch.resetAutoSourceSwitch).not.toHaveBeenCalled();
    mockEpisodeSwitch.handleEpisodeChange.mockImplementationOnce(() => {
      latestSourceSwitch().currentEpisodeIndexRef.current = 1;
    });
    choose(1);
    expect(mockSourceSwitch.resetAutoSourceSwitch).toHaveBeenCalledTimes(1);
  });

  it('重试按当前进度重新拉起，不再按换集清空进度；起播后补显示暂存提示', () => {
    renderLoadedPage();
    const { clearTargetEpisodeProgressRef, stableCurrentTimeRef } =
      latestSourceSwitch();
    stableCurrentTimeRef.current = 95;

    act(() => {
      lastArg(mockPlayMainContent).onRetryPlayback();
    });

    expect(mockSourceSwitch.resetAutoSourceSwitch).toHaveBeenCalledTimes(1);
    expect(mockSourceSwitch.restartCurrentPlayback).toHaveBeenCalledTimes(1);
    expect(clearTargetEpisodeProgressRef.current).toBe(false);
    expect(stableCurrentTimeRef.current).toBe(95);
    expect(latestSourceSwitch().playbackRequestModeRef.current).toBe('episode');

    act(() => {
      lastArg(mockUseArtPlayer).onPlaybackStarted?.();
    });
    expect(mockSourceSwitch.showPendingPlaybackNotice).toHaveBeenCalledTimes(1);
  });

  describe('起播统计', () => {
    const EPISODE_1_URL = 'https://cdn.example/1.m3u8';

    async function renderPlayingFirstEpisode() {
      renderLoadedPage();
      await settleLazyEpisode(LAZY_EPISODES[0], EPISODE_1_URL);
      const video = document.createElement('video');
      lastArg(mockUseArtPlayer).artPlayerRef.current = {
        video,
      } as unknown as Artplayer;
      return video;
    }

    function notifyPlaybackStarted() {
      act(() => {
        lastArg(mockUseArtPlayer).onPlaybackStarted?.();
      });
    }

    it('播放器上登记的运行时就是当前地址时才记为该源起播成功', async () => {
      const video = await renderPlayingFirstEpisode();
      mockGetVodRuntimeSourceUrl.mockImplementation((target) =>
        target === video ? EPISODE_1_URL : null,
      );

      notifyPlaybackStarted();

      expect(
        mockPlaybackStatsRecorder.recordPlaybackStarted,
      ).toHaveBeenCalledTimes(1);
    });

    it('运行时已释放或登记的是别的地址时起播不计入统计，其余起播处理照常', async () => {
      await renderPlayingFirstEpisode();

      notifyPlaybackStarted();
      mockGetVodRuntimeSourceUrl.mockImplementation(
        () => 'https://cdn.example/0.m3u8',
      );
      notifyPlaybackStarted();

      expect(
        mockPlaybackStatsRecorder.recordPlaybackStarted,
      ).not.toHaveBeenCalled();
      expect(mockSourceSwitch.showPendingPlaybackNotice).toHaveBeenCalledTimes(
        2,
      );
    });

    it('逐集解析等待新地址期间，上一集运行时的起播不计入新集统计', async () => {
      const video = await renderPlayingFirstEpisode();
      mockGetVodRuntimeSourceUrl.mockImplementation((target) =>
        target === video ? EPISODE_1_URL : null,
      );

      switchToEpisode(1);
      expect(latestVideoUrl()).toBe('');
      notifyPlaybackStarted();

      expect(
        mockPlaybackStatsRecorder.recordPlaybackStarted,
      ).not.toHaveBeenCalled();
    });

    it('当前地址真实起播后才登记当前源已起播，供后台测速跳过', async () => {
      const video = await renderPlayingFirstEpisode();
      const { playbackStartedSourceRef } = latestPlayInit();

      notifyPlaybackStarted();
      expect(playbackStartedSourceRef.current).toBeNull();

      mockGetVodRuntimeSourceUrl.mockImplementation((target) =>
        target === video ? EPISODE_1_URL : null,
      );
      notifyPlaybackStarted();
      expect(playbackStartedSourceRef.current).toEqual({
        source: LAZY_DETAIL.source,
        id: LAZY_DETAIL.id,
      });
    });
  });

  it('离开播放页才取消下一集预载并清空分片缓存，页面内换集和重渲染不释放', () => {
    const { rerender, unmount } = renderLoadedPage();
    switchToEpisode(1);
    rerender(<PlayPageClient />);

    expect(mockCancelNextEpisodePreload).not.toHaveBeenCalled();
    expect(mockClearFragmentMemoryCache).not.toHaveBeenCalled();

    unmount();

    expect(mockCancelNextEpisodePreload).toHaveBeenCalledTimes(1);
    expect(mockClearFragmentMemoryCache).toHaveBeenCalledTimes(1);
  });

  it('轻提示按源与编号仅出现一次，提示本身不读取汇总', () => {
    renderLoadedPage();
    expect(lastArg(mockUseArtPlayer).onLastEpisodeNearEnd?.()).toBe(true);
    expect(lastArg(mockUseArtPlayer).onLastEpisodeNearEnd?.()).toBe(false);
    expect(fetchCompletion).not.toHaveBeenCalled();
    act(() => latestPlayInit().setCurrentId('another-id'));
    expect(lastArg(mockUseArtPlayer).onLastEpisodeNearEnd?.()).toBe(true);
    act(() => latestPlayInit().setCurrentSource('another-source'));
    expect(lastArg(mockUseArtPlayer).onLastEpisodeNearEnd?.()).toBe(true);
    act(() => {
      latestPlayInit().setCurrentSource(LAZY_DETAIL.source);
      latestPlayInit().setCurrentId(LAZY_DETAIL.id);
    });
    expect(lastArg(mockUseArtPlayer).onLastEpisodeNearEnd?.()).toBe(false);
    expect(fetchCompletion).not.toHaveBeenCalled();
  });

  it('连载中既不提示也不打开卡片，详情变为完结后仍可提示', () => {
    renderLoadedPage();
    act(() =>
      latestPlayInit().setDetail({ ...LAZY_DETAIL, series_status: 'ongoing' }),
    );
    expect(lastArg(mockUseArtPlayer).onLastEpisodeNearEnd?.()).toBe(false);
    act(() => lastArg(mockUseArtPlayer).onLastEpisodeEnded?.());
    expect(fetchCompletion).not.toHaveBeenCalled();
    act(() =>
      latestPlayInit().setDetail({ ...LAZY_DETAIL, series_status: 'ended' }),
    );
    expect(lastArg(mockUseArtPlayer).onLastEpisodeNearEnd?.()).toBe(true);
  });

  it.each([
    { celebrated: true, manual: false },
    { celebrated: false, manual: false },
    { celebrated: true, manual: true },
    { celebrated: false, manual: true },
  ])(
    '已庆祝=$celebrated、主动打开=$manual 时按打开方式处理卡片',
    async ({ celebrated, manual }) => {
      jest.useFakeTimers();
      try {
        renderLoadedPage();
        const { artPlayerRef, onLastEpisodeEnded } = lastArg(mockUseArtPlayer);
        const player = { fullscreen: true, fullscreenWeb: true };
        artPlayerRef.current = player as unknown as Artplayer;
        jest.mocked(fetchCompletion).mockResolvedValue({
          title: LAZY_DETAIL.title,
          year: LAZY_DETAIL.year!,
          cover: '',
          episodes: 3,
          totalWatchSeconds: 1200,
          firstWatchedAt: null,
          completedAt: Date.now(),
          celebrated,
        });
        expect(lastArg(mockUseArtPlayer).onLastEpisodeNearEnd?.()).toBe(true);
        expect(fetchCompletion).not.toHaveBeenCalled();
        act(() => onLastEpisodeEnded?.(manual));
        const fullscreenBeforeSummary = player.fullscreen;
        const webFullscreenBeforeSummary = player.fullscreenWeb;
        await act(async () => jest.advanceTimersByTime(1200));
        const suppressed = celebrated && !manual;
        expect(player.fullscreen).toBe(suppressed);
        expect(player.fullscreenWeb).toBe(suppressed);
        expect(fullscreenBeforeSummary).toBe(true);
        expect(webFullscreenBeforeSummary).toBe(true);
        if (suppressed)
          expect(screen.queryByText('看完了')).not.toBeInTheDocument();
        else expect(screen.getByText('看完了')).toBeInTheDocument();
        expect(lastArg(mockUseArtPlayer).onLastEpisodeNearEnd?.()).toBe(false);
        act(() => lastArg(mockUseArtPlayer).onLastEpisodeEnded?.());
        await act(async () => jest.advanceTimersByTime(1200));
        expect(fetchCompletion).toHaveBeenCalledTimes(1);
        if (!suppressed) {
          fireEvent.click(screen.getByRole('button', { name: '完成' }));
          await act(async () => jest.advanceTimersByTime(300));
        }
        // 已被页面检查过的作品仍可主动反复打开，服务端已庆祝也一样。
        for (let attempt = 0; attempt < 2; attempt += 1) {
          act(() => lastArg(mockUseArtPlayer).onLastEpisodeEnded?.(true));
          await act(async () => jest.advanceTimersByTime(1200));
          expect(screen.getByText('看完了')).toBeInTheDocument();
          expect(fetchCompletion).toHaveBeenCalledTimes(attempt + 2);
          fireEvent.click(screen.getByRole('button', { name: '完成' }));
          await act(async () => jest.advanceTimersByTime(300));
          act(() => lastArg(mockUseArtPlayer).onLastEpisodeEnded?.());
          await act(async () => jest.advanceTimersByTime(1200));
          expect(fetchCompletion).toHaveBeenCalledTimes(attempt + 2);
        }
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('清理播放器时先退出网页全屏再销毁', () => {
    renderLoadedPage();
    const { artPlayerRef, cleanupPlayer } = lastArg(mockUseArtPlayer);
    const player = { fullscreenWeb: true, destroy: jest.fn() };
    const fullscreenWebOnDestroy: boolean[] = [];
    player.destroy.mockImplementation(() => {
      fullscreenWebOnDestroy.push(player.fullscreenWeb);
    });
    artPlayerRef.current = player as unknown as Artplayer;

    act(() => {
      cleanupPlayer();
    });

    expect(fullscreenWebOnDestroy).toEqual([false]);
    expect(artPlayerRef.current).toBeNull();
  });
});

it('A 换 B 再回 A 时，已去重的记录键仍合并另一源新增的集进度', async () => {
  renderLoadedPage();
  const { currentSourceRef, currentIdRef, pendingSourceSwitchCleanupRef } =
    latestSourceSwitch();
  const { saveStateRef } = lastArg(mockUsePlayProgress);
  const deduplicate = jest.mocked(deduplicatePlayRecords);
  deduplicate.mockClear();
  const saved = () =>
    saveStateRef.current.onSaved?.(
      currentSourceRef.current,
      currentIdRef.current,
    );
  const switchSource = (source: string, id: string) => {
    pendingSourceSwitchCleanupRef.current = {
      previousSource: currentSourceRef.current,
      previousId: currentIdRef.current,
      nextSource: source,
      nextId: id,
      skipConfigCleanupReady: Promise.resolve(true),
    };
    currentSourceRef.current = source;
    currentIdRef.current = id;
  };

  await act(async () => {
    await saved();
    switchSource('next', 'next-id');
    await saved();
    switchSource('giri', 'giri-id');
    await saved();
  });
  expect(deduplicate.mock.calls.map(([keepKey]) => keepKey)).toEqual([
    'giri+giri-id',
    'next+next-id',
    'giri+giri-id',
  ]);
});

it('常规保存每个记录键只去重一次，并保留换源任务指定的旧记录', async () => {
  renderLoadedPage();
  const { currentSourceRef, currentIdRef, pendingSourceSwitchCleanupRef } =
    latestSourceSwitch();
  const { saveStateRef } = lastArg(mockUsePlayProgress);
  const deduplicate = jest.mocked(deduplicatePlayRecords);
  deduplicate.mockClear();
  const error = new Error('offline');
  deduplicate.mockRejectedValueOnce(error);
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const saved = (source: string, id: string) =>
      saveStateRef.current.onSaved?.(source, id);
    await saved('stale', 'stale-id');
    expect(deduplicate).not.toHaveBeenCalled();
    await saved('giri', 'giri-id');
    await saved('giri', 'giri-id');
    expect(log).toHaveBeenCalledWith('播放记录去重失败', error);
    expect(deduplicate).toHaveBeenCalledTimes(1);

    currentSourceRef.current = 'next';
    currentIdRef.current = 'next-id';
    pendingSourceSwitchCleanupRef.current = {
      previousSource: 'giri',
      previousId: 'giri-id',
      nextSource: 'next',
      nextId: 'next-id',
      keepPreviousPlayRecord: true,
      skipConfigCleanupReady: Promise.resolve(true),
    };
    mockSourceSwitch.finalizePendingSourceSwitchCleanup.mockImplementationOnce(
      () => {
        pendingSourceSwitchCleanupRef.current = null;
      },
    );
    await act(async () => {
      await saved('next', 'next-id');
      await saved('next', 'next-id');
    });
    expect(deduplicate).toHaveBeenCalledTimes(2);
    expect(deduplicate).toHaveBeenNthCalledWith(
      1,
      'giri+giri-id',
      undefined,
      expect.any(Function),
    );
    expect(deduplicate).toHaveBeenNthCalledWith(
      2,
      'next+next-id',
      'giri+giri-id',
      expect.any(Function),
    );
    expect(deduplicate.mock.calls[0]?.[2]?.()).toBe(false);
    expect(
      mockSourceSwitch.finalizePendingSourceSwitchCleanup,
    ).toHaveBeenCalledWith('next', 'next-id');
  } finally {
    log.mockRestore();
  }
});

it('观影室聊天快捷键：普通页面展开侧栏并请求切到聊天，全屏/网页全屏/竖屏沉浸打开播放器内输入条', () => {
  const playerHost = document.createElement('div');
  const videoWrap = document.createElement('div');
  const artMount = document.createElement('div');
  videoWrap.appendChild(artMount);
  document.body.appendChild(playerHost);
  document.body.appendChild(videoWrap);

  const sessionRef: { current: PartySession | null } = { current: null };
  mockPlayMainContent.mockImplementation((props) => {
    sessionRef.current = useParty().session;
    void props;
    return null;
  });

  try {
    renderLoadedPage();
    expect(
      jest.mocked(usePlayerKeyboard).mock.calls.at(-1)?.[0].onOpenPartyChat,
    ).toBeUndefined();

    const artParams = lastArg(mockUseArtPlayer);
    artParams.artRef.current = artMount;
    const mockPlayer = {
      fullscreen: false,
      fullscreenWeb: false,
      template: { $player: playerHost },
      controls: { add: jest.fn(), remove: jest.fn() },
      notice: { show: '' },
      on: jest.fn(),
      off: jest.fn(),
    } as unknown as Artplayer;
    artParams.artPlayerRef.current = mockPlayer;
    act(() => {
      artParams.onPlayerReady?.(mockPlayer);
    });

    // 进入观影室并收起右侧面板
    act(() => {
      const internal = sessionRef.current as unknown as {
        state: Record<string, unknown>;
        listeners: Set<() => void>;
      };
      internal.state = {
        ...internal.state,
        status: 'joined',
        connected: true,
        roomId: 'r1',
        code: 'K7M2P9QX',
        selfId: 'u1',
        hostId: 'u1',
      };
      internal.listeners.forEach((listener) => listener());
      lastArg(mockPlayMainContent).setIsEpisodeSelectorCollapsed(true);
    });
    expect(lastArg(mockPlayMainContent).isEpisodeSelectorCollapsed).toBe(true);
    expect(lastArg(mockPlayMainContent).openPartyChatRequest).toBe(0);

    // 1. 普通页面按快捷键：展开右侧面板、递增 openPartyChatRequest，不弹播放器内输入条
    act(() => {
      jest.mocked(usePlayerKeyboard).mock.calls.at(-1)?.[0].onOpenPartyChat?.();
    });
    expect(lastArg(mockPlayMainContent).isEpisodeSelectorCollapsed).toBe(false);
    expect(lastArg(mockPlayMainContent).openPartyChatRequest).toBe(1);
    expect(
      playerHost.querySelector('form[aria-label="观影室聊天"]'),
    ).toBeNull();

    // 2. 系统全屏按快捷键：打开播放器内输入条，不递增 openPartyChatRequest
    mockPlayer.fullscreen = true;
    act(() => {
      jest.mocked(usePlayerKeyboard).mock.calls.at(-1)?.[0].onOpenPartyChat?.();
    });
    expect(lastArg(mockPlayMainContent).openPartyChatRequest).toBe(1);
    expect(
      playerHost.querySelector('form[aria-label="观影室聊天"]'),
    ).not.toBeNull();

    // 3. 关闭输入条后切网页全屏按快捷键：同样打开播放器内输入条
    act(() => {
      lastArg(mockPlayMainContent).onTogglePartyChat?.();
    });
    expect(
      playerHost.querySelector('form[aria-label="观影室聊天"]'),
    ).toBeNull();
    mockPlayer.fullscreen = false;
    mockPlayer.fullscreenWeb = true;
    act(() => {
      jest.mocked(usePlayerKeyboard).mock.calls.at(-1)?.[0].onOpenPartyChat?.();
    });
    expect(lastArg(mockPlayMainContent).openPartyChatRequest).toBe(1);
    expect(
      playerHost.querySelector('form[aria-label="观影室聊天"]'),
    ).not.toBeNull();

    // 4. 竖屏沉浸按快捷键：同样打开播放器内输入条
    act(() => {
      lastArg(mockPlayMainContent).onTogglePartyChat?.();
    });
    mockPlayer.fullscreenWeb = false;
    videoWrap.dataset.immersive = 'true';
    act(() => {
      jest.mocked(usePlayerKeyboard).mock.calls.at(-1)?.[0].onOpenPartyChat?.();
    });
    expect(lastArg(mockPlayMainContent).openPartyChatRequest).toBe(1);
    expect(
      playerHost.querySelector('form[aria-label="观影室聊天"]'),
    ).not.toBeNull();
  } finally {
    mockPlayMainContent.mockImplementation(() => null);
    playerHost.remove();
    videoWrap.remove();
  }
});
