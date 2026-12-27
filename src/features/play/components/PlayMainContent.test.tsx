import {
  act,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  Profiler,
} from 'react';

import { RuntimeConfigProvider } from '@/components/RuntimeConfigProvider';
import {
  buildLoadingTimeoutMessage,
  PlayMainContent,
} from '@/features/play/components/PlayMainContent';
import PlayPageLoading from '@/features/play/components/PlayPageLoading';
import {
  beginVodStartupProgress,
  clearVodStartupProgress,
  getVodStartupProgress,
} from '@/features/play/lib/playerLoading';
import type { SourcePlaybackDisplay } from '@/features/play/lib/playTypes';
import * as vodRuntime from '@/features/play/lib/vodHlsRuntime';
import {
  createVodPlaybackIntent,
  getVodSourceAttempt,
} from '@/features/play/lib/vodPlaybackIntent';
import { PartyContext } from '@/features/watch-party/hooks/party-context';
import { PartyProgressGuard } from '@/features/watch-party/lib/party-progress';
import type {
  PartySession,
  PartyState,
} from '@/features/watch-party/lib/party-session';
import {
  type RuntimeConfig,
  DEFAULT_RUNTIME_CONFIG,
} from '@/lib/runtime-config';
import type { SearchResult } from '@/lib/types';

jest.mock('@/lib/clipboard', () => ({
  copyTextToClipboard: jest.fn().mockResolvedValue(true),
}));

jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
}));

jest.mock('next/navigation', () => ({
  usePathname: () => '/play',
  useSearchParams: () => new URLSearchParams('title=测试视频'),
}));

jest.mock('@/features/play/lib/vodHlsRuntime', () => ({
  ...jest.requireActual('@/features/play/lib/vodHlsRuntime'),
  isVodRuntimeWaitingForResource: jest.fn(() => false),
}));

jest.mock('@/components/PlayerPageLayout', () => ({
  PlayerPageLayout: ({
    artRef,
    titleAside,
    playerOverlay,
    rightPanel,
  }: {
    artRef: RefObject<HTMLDivElement | null>;
    titleAside?: ReactNode;
    playerOverlay: ReactNode;
    rightPanel: ReactNode;
  }) => (
    <>
      {titleAside && <div data-testid='title-aside'>{titleAside}</div>}
      <div ref={artRef}>
        <video />
      </div>
      {playerOverlay}
      {rightPanel}
    </>
  ),
}));

function startMedia(sourceKey = '') {
  return beginVodStartupProgress(document.querySelector('video')!, sourceKey);
}

const PLAYER_LOADING_TIMEOUT_MS = 15_000;

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

jest.mock('@/components/BackButton', () => ({
  BackButton: () => <button type='button'>返回</button>,
}));

jest.mock('@/hooks/useBackNavigation', () => ({
  useBackNavigation: () => jest.fn(),
}));

jest.mock('@/features/play/components/EpisodeSelector', () => ({
  __esModule: true,
  default: ({
    detailLoading,
    sourcePlaybackDisplay,
    onSourceChange,
    onChange,
    onSourceDetailFetched,
    canCreateParty,
    creatingParty,
    onCreateParty,
  }: {
    detailLoading: boolean;
    sourcePlaybackDisplay: SourcePlaybackDisplay;
    onSourceChange: (source: string, id: string, title: string) => void;
    onChange: (episode: number) => void;
    onSourceDetailFetched?: (detail: SearchResult) => void;
    canCreateParty?: boolean;
    creatingParty?: boolean;
    onCreateParty?: () => void;
  }) => (
    <div
      data-detail-loading={detailLoading}
      data-source={sourcePlaybackDisplay.source}
      data-status={sourcePlaybackDisplay.status}
    >
      EpisodeSelector
      <button
        type='button'
        onClick={() => onSourceChange('b', 'b-id', '测试视频')}
      >
        换源
      </button>
      <button type='button' onClick={() => onChange(1)}>
        选集
      </button>
      <button
        type='button'
        onClick={() => onSourceDetailFetched?.({} as SearchResult)}
      >
        重新测速
      </button>
      {canCreateParty && onCreateParty && (
        <button type='button' disabled={creatingParty} onClick={onCreateParty}>
          一起看
        </button>
      )}
    </div>
  ),
}));

jest.mock('@/components/LoadingStatePanel', () => ({
  __esModule: true,
  default: ({
    title,
    message,
    children,
  }: {
    title: string;
    message?: string;
    children: ReactNode;
  }) => (
    <div>
      <div>{title}</div>
      {message ? <div>{message}</div> : null}
      {children}
    </div>
  ),
}));

const IDLE_PARTY_STATE: PartyState = {
  status: 'idle',
  connected: false,
  roomId: '',
  code: '',
  listed: false,
  hasPassword: false,
  password: null,
  selfId: '',
  hostId: '',
  members: [],
  messages: [],
  playback: null,
  closedReason: null,
};

function createTestPartySession(initial: Partial<PartyState> = {}) {
  let state: PartyState = { ...IDLE_PARTY_STATE, ...initial };
  const listeners = new Set<() => void>();
  const update = (patch: Partial<PartyState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  const create = jest.fn(async () => {
    update({
      status: 'joined',
      connected: true,
      roomId: 'r1',
      code: 'K7M2P9QX',
      selfId: 'self',
      hostId: 'self',
      members: [
        {
          id: 'self',
          nickname: '我',
          avatar: null,
          isHost: true,
          online: true,
        },
      ],
      messages: [],
      playback: {
        source: 'source-a',
        videoId: 'source-a-id',
        title: '测试视频',
        year: '2026',
        episode: { index: 0 },
        position: 0,
        playing: true,
        rate: 1,
        blockAd: false,
        serverAt: Date.now(),
        revision: 1,
      },
    });
  });
  const send = jest.fn().mockResolvedValue({ serverNow: Date.now() });
  const session = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isHost: () => state.status === 'joined' && state.selfId === state.hostId,
    create,
    send,
    leave: jest.fn(() => update(IDLE_PARTY_STATE)),
  } as unknown as PartySession;
  return { session, create, send, update };
}

function render(
  ui: ReactNode,
  options?: {
    session?: PartySession;
    runtimeConfig?: Partial<RuntimeConfig>;
  },
) {
  const session = options?.session ?? createTestPartySession().session;
  const config: RuntimeConfig = {
    ...DEFAULT_RUNTIME_CONFIG,
    ...options?.runtimeConfig,
  };
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <RuntimeConfigProvider initialConfig={config}>
      <PartyContext.Provider
        value={{
          session,
          progressGuard: new PartyProgressGuard(),
          detachedRef: { current: null },
          pageTargetRef: { current: null },
          remount: jest.fn(),
          chatDraftRef: { current: { roomId: '', text: '' } },
        }}
      >
        {children}
      </PartyContext.Provider>
    </RuntimeConfigProvider>
  );
  return renderView(ui, { wrapper: Wrapper });
}

describe('PlayMainContent', () => {
  const originalMatchMedia = window.matchMedia;
  const originalResizeObserver = global.ResizeObserver;

  const detail: SearchResult = {
    id: 'source-a-id',
    title: '测试视频',
    poster: '',
    episodes: ['https://example.com/a.m3u8'],
    episodes_titles: ['第1集'],
    source: 'source-a',
    source_name: '源站A',
    year: '2026',
    type_name: '剧集',
  };

  const createBaseProps = (): ComponentProps<typeof PlayMainContent> => ({
    videoTitle: '测试视频',
    totalEpisodes: 1,
    detail,
    portraitHint: false,
    detailLoading: false,
    currentEpisodeIndex: 0,
    isEpisodeSelectorCollapsed: false,
    setIsEpisodeSelectorCollapsed: jest.fn(),
    artRef: { current: null } as RefObject<HTMLDivElement | null>,
    isVideoLoading: false,
    videoLoadingStage: 'episodeChanging',
    videoLoadingAttempt: 0,
    realtimeLoadSpeed: '',
    authRecoveryVisible: false,
    authRecoveryReasonMessage: '',
    onReloginAndRecover: jest.fn(),
    onDismissAuthRecovery: jest.fn(),
    onEpisodeChange: jest.fn(),
    onRetryPlayback: jest.fn(),
    onOpenSources: jest.fn(),
    openSourcesRequest: 0,
    onSourceChange: jest.fn(),
    currentSource: 'source-a',
    currentId: 'source-a-id',
    searchTitle: '测试视频',
    availableSources: [
      detail,
      {
        ...detail,
        id: 'source-b-id',
        source: 'source-b',
        source_name: '源站B',
      },
    ],
    sourceSearchLoading: false,
    sourceSearchError: null,
    precomputedVideoInfo: new Map(),
    videoYear: '2026',
    viewerCount: 0,
    favorited: false,
    onToggleFavorite: jest.fn(),
    videoCover: '',
    videoDoubanId: 0,
  });

  beforeEach(() => {
    jest
      .mocked(vodRuntime.isVodRuntimeWaitingForResource)
      .mockReturnValue(false);
    jest.useFakeTimers();
    window.matchMedia = jest.fn().mockImplementation(() => ({
      matches: true,
      media: '(min-width: 768px)',
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      addListener: jest.fn(),
      removeListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    global.ResizeObserver = class ResizeObserver {
      observe() {}

      disconnect() {}

      unobserve() {}
    };
  });

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
    window.matchMedia = originalMatchMedia;
    global.ResizeObserver = originalResizeObserver;
  });

  it('首次决策完成前冻结换源、选集与测速操作，媒体缓冲期间已恢复可用', () => {
    const props = {
      ...createBaseProps(),
      isVideoLoading: true,
      onSourceDetailFetched: jest.fn(),
    };
    const { rerender } = render(
      <PlayMainContent {...props} currentEpisodeIndex={-1} />,
    );
    const controls = ['换源', '选集', '重新测速'].map((name) =>
      screen.getByRole('button', { name }),
    );
    for (const control of controls) {
      expect(control).toBeDisabled();
      control.click();
    }
    expect(props.onSourceChange).not.toHaveBeenCalled();
    expect(props.onEpisodeChange).not.toHaveBeenCalled();
    expect(props.onSourceDetailFetched).not.toHaveBeenCalled();

    rerender(<PlayMainContent {...props} />);
    for (const control of controls) {
      expect(control).toBeEnabled();
      control.click();
    }
    expect(props.onSourceChange).toHaveBeenCalledTimes(1);
    expect(props.onEpisodeChange).toHaveBeenCalledTimes(1);
    expect(props.onSourceDetailFetched).toHaveBeenCalledTimes(1);
  });

  it('路由回退交接后，搜索、准备与媒体加载复用持续可见的播放器遮罩', () => {
    const props = {
      ...createBaseProps(),
      isVideoLoading: true,
      videoLoadingStage: 'initing' as const,
    };
    const { container, rerender } = render(<PlayPageLoading />);
    const fallback = container.querySelector('[data-player-overlay]');
    expect(fallback).toHaveClass('opacity-100');
    expect(fallback).not.toHaveClass('animate-overlay-in');
    expect(screen.getByRole('status')).toHaveTextContent('正在搜索播放源');

    rerender(
      <PlayMainContent
        {...props}
        detail={null}
        detailLoading
        currentEpisodeIndex={-1}
        startupMessage='正在搜索播放源...'
      />,
    );
    const overlay = container.querySelector('[data-player-overlay]');
    const spinner = overlay?.querySelector('.ice-spinner');
    expect(overlay).toHaveClass('opacity-100');
    expect(overlay).not.toHaveClass('animate-overlay-in');
    for (const startupMessage of ['正在准备播放...', undefined]) {
      rerender(<PlayMainContent {...props} startupMessage={startupMessage} />);
      expect(container.querySelector('[data-player-overlay]')).toBe(overlay);
      expect(overlay?.querySelector('.ice-spinner')).toBe(spinner);
      expect(overlay).not.toHaveAttribute('aria-hidden');
    }

    rerender(<PlayMainContent {...props} isVideoLoading={false} />);
    expect(overlay).toHaveAttribute('aria-hidden', 'true');
    act(() => jest.advanceTimersByTime(220));
    expect(container.querySelector('[data-player-overlay]')).toBeNull();
  });

  it.each([
    ['xigua', true],
    ['source-a', true],
    ['xigua', false],
    ['source-a', false],
  ] as const)(
    '%s playbackStarted=%s freezes resource waits without reviving the startup total budget',
    (source, started) => {
      let waiting = false;
      const waitingSpy = jest
        .mocked(vodRuntime.isVodRuntimeWaitingForResource)
        .mockImplementation(() => waiting);
      const onLoadingTimeout = jest.fn(() => false);
      const intent = createVodPlaybackIntent();
      const attempt = getVodSourceAttempt(intent, source, 'id');
      const props = {
        ...createBaseProps(),
        currentSource: source,
        onLoadingTimeout,
        playbackIntentRef: { current: intent },
      };
      const { rerender } = render(
        <PlayMainContent {...props} isVideoLoading />,
      );
      const video = document.querySelector('video')!;
      let last = performance.now();
      const progress = beginVodStartupProgress(video, source, () => {
        const now = performance.now();
        if (waiting) {
          const elapsed = now - last;
          progress.startedAt += elapsed;
          progress.lastProgressAt += elapsed;
          if (attempt.startedAt !== null) attempt.startedAt += elapsed;
        }
        last = now;
      });
      attempt.startedAt = progress.startedAt;
      progress.playbackStarted = started;
      if (started)
        rerender(<PlayMainContent {...props} isVideoLoading={false} />);
      for (const duration of [40_000, 66_000, 60_000]) {
        waiting = true;
        rerender(<PlayMainContent {...props} isVideoLoading />);
        act(() => jest.advanceTimersByTime(duration));
        expect(onLoadingTimeout).not.toHaveBeenCalled();
        expect(screen.queryByText('加载视频超时')).not.toBeInTheDocument();
        getVodStartupProgress(video);
        waiting = false;
        act(() => jest.advanceTimersByTime(1000));
        expect(onLoadingTimeout).not.toHaveBeenCalled();
        if (started) {
          // 加载态持续存在，但视频正常推进；真实运行时间也超过 140 秒。
          for (let i = 0; i < 6; i++) {
            video.currentTime += 10;
            act(() => jest.advanceTimersByTime(10_000));
            expect(onLoadingTimeout).not.toHaveBeenCalled();
          }
        }
      }
      // 最后一次等待结束后保持加载；真实无进展仍按原窗口判失败。
      waiting = true;
      rerender(<PlayMainContent {...props} isVideoLoading />);
      act(() => jest.advanceTimersByTime(41_000));
      expect(onLoadingTimeout).not.toHaveBeenCalled();
      getVodStartupProgress(video);
      waiting = false;
      act(() =>
        jest.advanceTimersByTime((source === 'xigua' ? 35_000 : 15_000) + 250),
      );
      expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
      waitingSpy.mockRestore();
    },
  );

  it('deducts a 41-second recovery wait while retaining earlier real idle time', () => {
    let waiting = false;
    jest
      .mocked(vodRuntime.isVodRuntimeWaitingForResource)
      .mockImplementation(() => waiting);
    const onLoadingTimeout = jest.fn(() => false);
    render(
      <PlayMainContent
        {...createBaseProps()}
        currentSource='xigua'
        isVideoLoading
        onLoadingTimeout={onLoadingTimeout}
      />,
    );
    const progress = startMedia('xigua');
    progress.playbackStarted = true;
    act(() => jest.advanceTimersByTime(250));
    act(() => jest.advanceTimersByTime(20_000));
    waiting = true;
    act(() => jest.advanceTimersByTime(41_000));
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    waiting = false;
    act(() => jest.advanceTimersByTime(14_000));
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1500));
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
  });

  it('uses the configured timeout seconds in loading timeout copy', () => {
    expect(buildLoadingTimeoutMessage(20)).toBe(
      '媒体加载已连续 20 秒无进展，源站响应超时',
    );
  });

  it.each([false, true])('起播超时的接管结果 %s 决定列表展示', (handled) => {
    render(
      <PlayMainContent
        {...createBaseProps()}
        isVideoLoading
        onLoadingTimeout={() => handled}
      />,
    );
    startMedia();
    act(() => jest.advanceTimersByTime(PLAYER_LOADING_TIMEOUT_MS + 250));
    expect(screen.getByText('EpisodeSelector')).toHaveAttribute(
      'data-status',
      handled ? 'loading' : 'timeout',
    );
  });

  it('新源或新加载代次不继承旧源超时状态', () => {
    const props = {
      ...createBaseProps(),
      isVideoLoading: true,
      onLoadingTimeout: () => false,
    };
    const { rerender } = render(<PlayMainContent {...props} />);
    startMedia();
    act(() => jest.advanceTimersByTime(PLAYER_LOADING_TIMEOUT_MS + 250));
    expect(screen.getByText('EpisodeSelector')).toHaveAttribute(
      'data-status',
      'timeout',
    );
    rerender(
      <PlayMainContent
        {...props}
        currentSource='next'
        currentId='next-id'
        videoLoadingAttempt={1}
      />,
    );
    expect(screen.getByText('EpisodeSelector')).toHaveAttribute(
      'data-source',
      'next',
    );
    expect(screen.getByText('EpisodeSelector')).toHaveAttribute(
      'data-status',
      'loading',
    );
  });

  it('候选准备和暂缓状态覆盖旧源错误，保持目标身份', () => {
    const { rerender } = render(
      <PlayMainContent
        {...createBaseProps()}
        isVideoLoading
        sourceSwitchTarget={{ source: 'candidate', id: '2', status: 'loading' }}
      />,
    );
    expect(screen.getByText('EpisodeSelector')).toHaveAttribute(
      'data-source',
      'candidate',
    );
    expect(screen.getByText('EpisodeSelector')).toHaveAttribute(
      'data-status',
      'loading',
    );
    rerender(
      <PlayMainContent
        {...createBaseProps()}
        playbackError='本站资源暂时受限'
        sourceSwitchTarget={{
          source: 'candidate',
          id: '2',
          status: 'deferred',
        }}
      />,
    );
    expect(screen.getByText('EpisodeSelector')).toHaveAttribute(
      'data-status',
      'deferred',
    );
  });

  it('向详情面板传递详情加载状态', () => {
    render(<PlayMainContent {...createBaseProps()} detailLoading />);

    expect(screen.getByText('EpisodeSelector')).toHaveAttribute(
      'data-detail-loading',
      'true',
    );
  });

  it('首次详情加载门禁期间不启动媒体无进展超时，放行后才开始计时', () => {
    const onLoadingTimeout = jest.fn(() => false);
    const baseProps = {
      ...createBaseProps(),
      isVideoLoading: true,
      videoLoadingStage: 'initing' as const,
      onLoadingTimeout,
    };

    const { rerender } = render(
      <PlayMainContent
        {...baseProps}
        detail={null}
        detailLoading
        currentEpisodeIndex={-1}
      />,
    );

    act(() => {
      jest.advanceTimersByTime(PLAYER_LOADING_TIMEOUT_MS * 2);
    });
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    expect(screen.queryByText('加载视频超时')).not.toBeInTheDocument();

    rerender(
      <PlayMainContent
        {...baseProps}
        detail={detail}
        detailLoading={false}
        currentEpisodeIndex={0}
      />,
    );

    act(() => {
      jest.advanceTimersByTime(PLAYER_LOADING_TIMEOUT_MS - 250);
    });
    expect(onLoadingTimeout).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(250);
    });
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
    expect(screen.getByText('加载视频超时')).toBeInTheDocument();
  });

  it('在新的换源轮次开始后重置超时提示', () => {
    const baseProps = {
      ...createBaseProps(),
      isVideoLoading: true,
      videoLoadingStage: 'sourceChanging' as const,
      videoLoadingAttempt: 0,
      realtimeLoadSpeed: '测速中...',
    };

    const { rerender } = render(<PlayMainContent {...baseProps} />);

    startMedia();
    act(() => {
      jest.advanceTimersByTime(PLAYER_LOADING_TIMEOUT_MS);
    });

    expect(screen.getByText('切换播放源超时')).toBeInTheDocument();

    rerender(
      <PlayMainContent
        {...baseProps}
        currentSource='source-b'
        currentId='source-b-id'
        videoLoadingAttempt={1}
      />,
    );

    expect(screen.queryByText('切换播放源超时')).not.toBeInTheDocument();
    expect(screen.getByText('正在切换源站')).toBeInTheDocument();
  });

  it('uses the extended loading timeout for xigua', () => {
    render(
      <PlayMainContent
        {...createBaseProps()}
        currentSource='xigua'
        isVideoLoading
        videoLoadingStage='episodeChanging'
      />,
    );

    startMedia();
    act(() => {
      jest.advanceTimersByTime(PLAYER_LOADING_TIMEOUT_MS);
    });

    expect(screen.queryByText('切换剧集超时')).not.toBeInTheDocument();

    act(() => {
      jest.advanceTimersByTime(20_000);
    });

    expect(screen.getByText('切换剧集超时')).toBeInTheDocument();
    expect(
      screen.getByText('媒体加载已连续 35 秒无进展，源站响应超时'),
    ).toBeInTheDocument();
  });

  it('优源提示在父组件重渲染后仍按首次显示时间自动关闭', () => {
    const onDismissSourceRecommendation = jest.fn();
    const nextDismissSourceRecommendation = jest.fn();
    const sourceRecommendation = {
      source: 'source-b',
      id: 'source-b-id',
      title: '测试影片',
      sourceName: '源站B',
      quality: '1080P',
      loadSpeed: '1.2MB/s',
    };

    const { rerender } = render(
      <PlayMainContent
        {...createBaseProps()}
        sourceRecommendation={sourceRecommendation}
        onDismissSourceRecommendation={onDismissSourceRecommendation}
      />,
    );

    expect(screen.getByText('发现更优源：源站B')).toBeInTheDocument();

    act(() => {
      jest.advanceTimersByTime(2000);
    });

    rerender(
      <PlayMainContent
        {...createBaseProps()}
        sourceRecommendation={sourceRecommendation}
        onDismissSourceRecommendation={nextDismissSourceRecommendation}
      />,
    );

    act(() => {
      jest.advanceTimersByTime(2999);
    });

    expect(onDismissSourceRecommendation).not.toHaveBeenCalled();
    expect(nextDismissSourceRecommendation).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(1);
    });

    expect(onDismissSourceRecommendation).not.toHaveBeenCalled();
    expect(nextDismissSourceRecommendation).toHaveBeenCalledTimes(1);
  });

  it('优源提示可一键切换到推荐源', () => {
    const onSourceChange = jest.fn();
    const onDismissSourceRecommendation = jest.fn();

    render(
      <PlayMainContent
        {...createBaseProps()}
        onSourceChange={onSourceChange}
        sourceRecommendation={{
          source: 'source-b',
          id: 'source-b-id',
          title: '测试影片',
          sourceName: '源站B',
          quality: '1080P',
          loadSpeed: '1.2MB/s',
        }}
        onDismissSourceRecommendation={onDismissSourceRecommendation}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '切换' }));

    expect(onSourceChange).toHaveBeenCalledWith(
      'source-b',
      'source-b-id',
      '测试影片',
    );
    expect(onDismissSourceRecommendation).toHaveBeenCalledTimes(1);
  });

  it('在播放器失败层支持继续尝试', () => {
    const onRetryPlayback = jest.fn();

    render(
      <PlayMainContent
        {...createBaseProps()}
        videoLoadingAttempt={1}
        onRetryPlayback={onRetryPlayback}
        playbackError='当前源加载失败'
      />,
    );

    expect(screen.getByText('当前源加载失败')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '继续尝试' }));

    expect(onRetryPlayback).toHaveBeenCalledTimes(1);
  });

  it('播放器失败层可直接打开换源面板', () => {
    const onOpenSources = jest.fn();

    render(
      <PlayMainContent
        {...createBaseProps()}
        videoLoadingAttempt={1}
        onOpenSources={onOpenSources}
        playbackError='当前源加载失败'
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '选择其他源' }));

    expect(onOpenSources).toHaveBeenCalledTimes(1);
  });

  it('超时回调已接手（切线路或自动换源）时保持加载层', () => {
    const onLoadingTimeout = jest.fn(() => true);

    render(
      <PlayMainContent
        {...createBaseProps()}
        isVideoLoading
        videoLoadingStage='initing'
        onLoadingTimeout={onLoadingTimeout}
      />,
    );

    startMedia();
    act(() => {
      jest.advanceTimersByTime(PLAYER_LOADING_TIMEOUT_MS);
    });

    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('加载视频超时')).not.toBeInTheDocument();
    expect(screen.getByText('正在加载视频')).toBeInTheDocument();
  });

  it('没有 attempt 的准备阶段按 W 兜底超时', () => {
    const onLoadingTimeout = jest.fn(() => false);
    render(
      <PlayMainContent
        {...createBaseProps()}
        isVideoLoading
        onLoadingTimeout={onLoadingTimeout}
      />,
    );
    act(() => {
      jest.advanceTimersByTime(14_750);
    });
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(250);
    });
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText('媒体加载已连续 15 秒无进展，源站响应超时'),
    ).toBeInTheDocument();
  });

  it('未登记源尝试的准备耗时不回填媒体预算，媒体进展仍受总上限约束', () => {
    const onLoadingTimeout = jest.fn(() => false);
    render(
      <PlayMainContent
        {...createBaseProps()}
        isVideoLoading
        onLoadingTimeout={onLoadingTimeout}
      />,
    );
    act(() => {
      jest.advanceTimersByTime(10_000);
    });
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    const progress = startMedia('source-a');
    for (let i = 0; i < 5; i += 1) {
      act(() => {
        jest.advanceTimersByTime(10_000);
      });
      progress.lastProgressAt = performance.now();
    }
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(10_000);
    });
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText('媒体加载已达 60 秒，仍未能起播'),
    ).toBeInTheDocument();
  });

  it('页面轮询不把准备阶段起点写入后来创建的媒体 attempt', () => {
    const intent = createVodPlaybackIntent();
    const onLoadingTimeout = jest.fn(() => false);
    render(
      <PlayMainContent
        {...createBaseProps()}
        isVideoLoading
        playbackIntentRef={{ current: intent }}
        onLoadingTimeout={onLoadingTimeout}
      />,
    );
    act(() => jest.advanceTimersByTime(5_000));
    const attempt = getVodSourceAttempt(intent, 'source-a', 'a-id');
    act(() => jest.advanceTimersByTime(250));
    expect(attempt.startedAt).toBeNull();
    const progress = startMedia('source-a');
    attempt.startedAt = progress.startedAt;
    for (let i = 0; i < 5; i += 1) {
      act(() => jest.advanceTimersByTime(10_000));
      progress.lastProgressAt = performance.now();
    }
    act(() => jest.advanceTimersByTime(9_750));
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(250));
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
  });

  it('运行时释放后旧进度不触发超时，回落后的新运行时独立计时', () => {
    const onLoadingTimeout = jest.fn(() => true);
    render(
      <PlayMainContent
        {...createBaseProps()}
        isVideoLoading
        onLoadingTimeout={onLoadingTimeout}
      />,
    );
    startMedia('source-a');
    act(() => {
      jest.advanceTimersByTime(10_000);
    });
    clearVodStartupProgress(document.querySelector('video')!);
    act(() => {
      jest.advanceTimersByTime(4_000);
    });
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    startMedia('source-a');
    act(() => {
      jest.advanceTimersByTime(15_000);
    });
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
    const progress = getVodStartupProgress(document.querySelector('video')!);
    startMedia('source-a');
    expect(getVodStartupProgress(document.querySelector('video')!)).not.toBe(
      progress,
    );
    act(() => {
      jest.advanceTimersByTime(15_000);
    });
    expect(onLoadingTimeout).toHaveBeenCalledTimes(2);
  });

  it('换集时上一集遗留的起播进度不计入新一轮加载', () => {
    const onLoadingTimeout = jest.fn(() => false);
    const props = { ...createBaseProps(), onLoadingTimeout };
    const { rerender } = render(<PlayMainContent {...props} isVideoLoading />);
    startMedia('source-a');
    rerender(<PlayMainContent {...props} isVideoLoading={false} />);
    act(() => {
      jest.advanceTimersByTime(20 * 60_000);
    });
    rerender(
      <PlayMainContent {...props} isVideoLoading videoLoadingAttempt={1} />,
    );
    act(() => {
      jest.advanceTimersByTime(10_000);
    });
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    expect(screen.queryByText('加载视频超时')).not.toBeInTheDocument();
    startMedia('source-a');
    act(() => {
      jest.advanceTimersByTime(PLAYER_LOADING_TIMEOUT_MS);
    });
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
  });

  it('无进展窗口从最后一次真实进展计算', () => {
    const onLoadingTimeout = jest.fn(() => false);
    render(
      <PlayMainContent
        {...createBaseProps()}
        isVideoLoading
        onLoadingTimeout={onLoadingTimeout}
      />,
    );
    const progress = startMedia();
    act(() => {
      jest.advanceTimersByTime(10_000);
    });
    progress.lastProgressAt = performance.now();
    act(() => {
      jest.advanceTimersByTime(14_750);
    });
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(250);
    });
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
  });

  it('为回落保留完整窗口，同源总预算封顶且新候选重新计时', () => {
    const intent = createVodPlaybackIntent();
    const attempt = getVodSourceAttempt(intent, 'source-a', 'a-id');
    attempt.startedAt = performance.now();
    attempt.allowAutoFallback = true;
    const onLoadingTimeout = jest.fn(() => {
      if (!attempt.routeSwitched) {
        attempt.routeSwitched = true;
        startMedia('source-a');
        return true;
      }
      return false;
    });
    const props = {
      ...createBaseProps(),
      isVideoLoading: true,
      onLoadingTimeout,
      playbackIntentRef: { current: intent },
    };
    const { rerender } = render(<PlayMainContent {...props} />);
    const progress = startMedia('source-a');
    for (let i = 0; i < 4; i += 1) {
      act(() => jest.advanceTimersByTime(10_000));
      progress.lastProgressAt = performance.now();
    }
    act(() => jest.advanceTimersByTime(5_000));
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(14_750));
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(250));
    expect(onLoadingTimeout).toHaveBeenCalledTimes(2);
    const candidate = getVodSourceAttempt(intent, 'source-b', 'b-id');
    candidate.startedAt = performance.now();
    candidate.allowAutoFallback = true;
    rerender(
      <PlayMainContent
        {...props}
        currentSource='source-b'
        videoLoadingAttempt={1}
      />,
    );
    startMedia('source-b');
    act(() => jest.advanceTimersByTime(14_750));
    expect(onLoadingTimeout).toHaveBeenCalledTimes(2);
    act(() => jest.advanceTimersByTime(250));
    expect(onLoadingTimeout).toHaveBeenCalledTimes(3);
  });

  it('成功起播后的故障从恢复起点计时，不继承旧媒体起播时间', () => {
    const intent = createVodPlaybackIntent();
    const attempt = getVodSourceAttempt(intent, 'source-a', 'a-id');
    attempt.startedAt = performance.now();
    const onLoadingTimeout = jest.fn(() => false);
    const props = {
      ...createBaseProps(),
      playbackIntentRef: { current: intent },
      onLoadingTimeout,
    };
    const { rerender } = render(<PlayMainContent {...props} isVideoLoading />);
    startMedia('source-a');
    attempt.startedAt = null;
    rerender(<PlayMainContent {...props} isVideoLoading={false} />);
    act(() => jest.advanceTimersByTime(300_000));
    rerender(
      <PlayMainContent {...props} isVideoLoading videoLoadingAttempt={1} />,
    );
    act(() => jest.advanceTimersByTime(14_750));
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(250));
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
  });

  it('懒解析与媒体共用 T，准备阶段用 W 且不重置候选起点', () => {
    const intent = createVodPlaybackIntent();
    const attempt = getVodSourceAttempt(intent, 'source-a', 'a-id');
    attempt.startedAt = performance.now();
    const onLoadingTimeout = jest.fn(() => false);
    const props = {
      ...createBaseProps(),
      isVideoLoading: true,
      playbackIntentRef: { current: intent },
      onLoadingTimeout,
    };
    const { rerender } = render(<PlayMainContent {...props} />);
    act(() => jest.advanceTimersByTime(10_000));
    const progress = startMedia('source-a');
    rerender(<PlayMainContent {...props} videoLoadingAttempt={1} />);
    for (let i = 0; i < 4; i += 1) {
      act(() => jest.advanceTimersByTime(10_000));
      progress.lastProgressAt = performance.now();
    }
    act(() => jest.advanceTimersByTime(9_750));
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(250));
    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
    expect(attempt.startedAt).toBe(0);
  });

  it('回落恢复后关闭页面计时，缓冲不再增长也不换源', () => {
    const intent = createVodPlaybackIntent();
    const attempt = getVodSourceAttempt(intent, 'source-a', 'a-id');
    const onLoadingTimeout = jest.fn(() => false);
    const props = {
      ...createBaseProps(),
      playbackIntentRef: { current: intent },
      onLoadingTimeout,
    };
    const { rerender } = render(<PlayMainContent {...props} />);
    act(() => jest.advanceTimersByTime(300_000));
    attempt.startedAt = performance.now();
    attempt.routeSwitched = true;
    rerender(
      <PlayMainContent {...props} isVideoLoading videoLoadingAttempt={1} />,
    );
    startMedia('source-a');
    act(() => jest.advanceTimersByTime(5_000));
    attempt.startedAt = null;
    rerender(
      <PlayMainContent
        {...props}
        isVideoLoading={false}
        videoLoadingAttempt={1}
      />,
    );
    act(() => jest.advanceTimersByTime(120_000));
    expect(onLoadingTimeout).not.toHaveBeenCalled();
    expect(attempt.startedAt).toBeNull();
  });

  it('加载超时层支持继续尝试', () => {
    const onLoadingTimeout = jest.fn(() => false);
    const onRetryPlayback = jest.fn();

    render(
      <PlayMainContent
        {...createBaseProps()}
        isVideoLoading
        videoLoadingStage='initing'
        onLoadingTimeout={onLoadingTimeout}
        onRetryPlayback={onRetryPlayback}
      />,
    );

    startMedia();
    act(() => {
      jest.advanceTimersByTime(PLAYER_LOADING_TIMEOUT_MS);
    });

    expect(onLoadingTimeout).toHaveBeenCalledTimes(1);
    expect(screen.getByText('加载视频超时')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '继续尝试' }));

    expect(onRetryPlayback).toHaveBeenCalledTimes(1);
  });

  it('网页全屏将 video 移到 body 时仍按 artPlayerRef 跟踪起播进展', () => {
    const onLoadingTimeout = jest.fn(() => false);
    const bodyVideo = document.createElement('video');
    document.body.appendChild(bodyVideo);
    try {
      const artPlayerRef = {
        current: { video: bodyVideo },
      } as unknown as Parameters<typeof PlayMainContent>[0]['artPlayerRef'];
      render(
        <PlayMainContent
          {...createBaseProps()}
          artPlayerRef={artPlayerRef}
          isVideoLoading
          onLoadingTimeout={onLoadingTimeout}
        />,
      );
      const progress = beginVodStartupProgress(bodyVideo, 'source-a');
      act(() => {
        jest.advanceTimersByTime(10_000);
      });
      progress.lastProgressAt = performance.now();
      act(() => {
        jest.advanceTimersByTime(10_000);
      });
      expect(onLoadingTimeout).not.toHaveBeenCalled();
    } finally {
      bodyVideo.remove();
    }
  });

  it('标题行在看按钮在 2 人以上显示，startupLocked 时禁用，点击后弹窗确认创建并邀请', async () => {
    const party = createTestPartySession();
    const samplePlayback = jest.fn(() => ({
      source: 'source-a',
      videoId: 'source-a-id',
      title: '测试视频',
      year: '2026',
      episode: { index: 0 },
      position: 12,
      playing: true,
      rate: 1,
      blockAd: false,
      sampledAt: Date.now(),
    }));
    const props = {
      ...createBaseProps(),
      viewerCount: 2,
      samplePlayback,
    };

    const { rerender } = render(
      <PlayMainContent {...props} currentEpisodeIndex={-1} />,
      {
        session: party.session,
        runtimeConfig: { ENABLE_WATCH_PARTY: true },
      },
    );

    const lockedButton = screen.getByRole('button', { name: /2\s*人在看/ });
    expect(lockedButton).toBeDisabled();
    fireEvent.click(lockedButton);
    expect(screen.queryByText('邀请在看的人')).toBeNull();

    rerender(<PlayMainContent {...props} currentEpisodeIndex={0} />);
    const button = screen.getByRole('button', { name: /2\s*人在看/ });
    expect(button).toBeEnabled();
    fireEvent.click(button);

    expect(screen.getByText('邀请在看的人')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '创建并邀请' }));

    await waitFor(() => expect(party.create).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(party.send).toHaveBeenCalledWith({ action: 'invite' }),
    );
  });

  it('标题行邀请与「一起看」共用同一份 creating 状态，不会同时创建两个观影室', async () => {
    const party = createTestPartySession();
    let resolveCreate!: () => void;
    party.create.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const samplePlayback = jest.fn(() => ({
      source: 'source-a',
      videoId: 'source-a-id',
      title: '测试视频',
      year: '2026',
      episode: { index: 0 },
      position: 12,
      playing: true,
      rate: 1,
      blockAd: false,
      sampledAt: Date.now(),
    }));

    render(
      <PlayMainContent
        {...createBaseProps()}
        viewerCount={3}
        samplePlayback={samplePlayback}
      />,
      {
        session: party.session,
        runtimeConfig: { ENABLE_WATCH_PARTY: true },
      },
    );

    const watchTogetherBtn = screen.getByRole('button', { name: '一起看' });
    const watchingBtn = screen.getByRole('button', { name: /3\s*人在看/ });
    fireEvent.click(watchTogetherBtn);

    expect(party.create).toHaveBeenCalledTimes(1);
    expect(watchTogetherBtn).toBeDisabled();
    expect(watchingBtn).toBeDisabled();

    await act(async () => {
      resolveCreate();
    });
  });

  it('观影室收到他人聊天消息不触发 PlayMainContent 整体重渲染', () => {
    const party = createTestPartySession({
      status: 'joined',
      connected: true,
      roomId: 'r1',
      code: 'K7M2P9QX',
      selfId: 'self',
      hostId: 'self',
      members: [
        {
          id: 'self',
          nickname: '我',
          avatar: null,
          isHost: true,
          online: true,
        },
      ],
      messages: [],
    });

    let renders = 0;
    render(
      <Profiler
        id='play-main-content'
        onRender={() => {
          renders += 1;
        }}
      >
        <PlayMainContent {...createBaseProps()} viewerCount={2} />
      </Profiler>,
      {
        session: party.session,
        runtimeConfig: { ENABLE_WATCH_PARTY: true },
      },
    );

    const rendersBefore = renders;
    act(() => {
      party.update({
        messages: [
          {
            id: 1,
            at: Date.now(),
            authorId: 'other',
            nickname: '小明',
            kind: 'chat',
            text: '你好',
          },
        ],
      });
    });

    expect(renders).toBe(rendersBefore);
  });
});
