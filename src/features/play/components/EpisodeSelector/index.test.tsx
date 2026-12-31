import {
  act,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  type ComponentType,
  type ReactNode,
  Profiler,
  useEffect,
  useState,
} from 'react';

import { RuntimeConfigProvider } from '@/components/RuntimeConfigProvider';
import EpisodeSelector, {
  buildMobileEpisodeStrip,
  MOBILE_EPISODE_STRIP_SIZE,
} from '@/features/play/components/EpisodeSelector';
import { ReviewEditor } from '@/features/reviews/components/ReviewEditor';
import { PartyContext } from '@/features/watch-party/hooks/party-context';
import { PartyProgressGuard } from '@/features/watch-party/lib/party-progress';
import type {
  PartySession,
  PartyState,
} from '@/features/watch-party/lib/party-session';
import { MOBILE_QUERY } from '@/hooks/useIsMobileViewport';
import {
  type RuntimeConfig,
  DEFAULT_RUNTIME_CONFIG,
} from '@/lib/runtime-config';
import type { SearchResult } from '@/lib/types';
import { installCloseWatcherMock } from '@/test-utils/close-watcher';

function restoreProperty(
  target: object,
  key: PropertyKey,
  descriptor: PropertyDescriptor | undefined,
) {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor);
  } else {
    delete (target as Record<PropertyKey, unknown>)[key];
  }
}

interface StripEnvOptions {
  clientWidth?: number;
  scrollWidth?: number;
  reducedMotion?: boolean;
  paddingLeft?: number;
  gap?: number;
  buttonWidthAt?: (index: number) => number;
}

function setupStripEnv(options: StripEnvOptions = {}) {
  const state = {
    clientWidth: options.clientWidth ?? 390,
    scrollWidth: options.scrollWidth ?? 1120,
    reducedMotion: options.reducedMotion ?? false,
    paddingLeft: options.paddingLeft ?? 16,
    gap: options.gap ?? 8,
    buttonWidthAt: options.buttonWidthAt ?? (() => 44),
  };

  const scrollTo = jest.fn();
  const resizeCallbacks: ResizeObserverCallback[] = [];

  const originalScrollTo = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollTo',
  );
  const originalClientWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'clientWidth',
  );
  const originalScrollWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollWidth',
  );
  const originalOffsetLeft = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetLeft',
  );
  const originalOffsetWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetWidth',
  );
  const originalMatchMedia = Object.getOwnPropertyDescriptor(
    window,
    'matchMedia',
  );
  const originalResizeObserver = Object.getOwnPropertyDescriptor(
    globalThis,
    'ResizeObserver',
  );

  // 只记录移动端横条上的调用，桌面选集面板的滚动不计入
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value(this: HTMLElement, options: ScrollToOptions) {
      if (this.className.includes('scroll-px-4')) scrollTo(options);
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.className.includes('overflow-x-auto') ? state.clientWidth : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.className.includes('overflow-x-auto') ? state.scrollWidth : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
    configurable: true,
    get(this: HTMLElement) {
      const parent = this.parentElement;
      if (!parent || !parent.className.includes('overflow-x-auto')) {
        return 0;
      }
      const index = Array.prototype.indexOf.call(parent.children, this);
      if (index < 0) return 0;
      let offset = state.paddingLeft;
      for (let i = 0; i < index; i += 1) {
        offset += state.buttonWidthAt(i) + state.gap;
      }
      return offset;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      const parent = this.parentElement;
      if (!parent || !parent.className.includes('overflow-x-auto')) {
        return 0;
      }
      const index = Array.prototype.indexOf.call(parent.children, this);
      return index >= 0 ? state.buttonWidthAt(index) : 0;
    },
  });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: jest.fn().mockImplementation((query: string) => ({
      matches:
        query === '(prefers-reduced-motion: reduce)'
          ? state.reducedMotion
          : false,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    })),
  });

  class MockResizeObserver implements ResizeObserver {
    private callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      resizeCallbacks.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      const idx = resizeCallbacks.indexOf(this.callback);
      if (idx >= 0) resizeCallbacks.splice(idx, 1);
    }
  }
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: MockResizeObserver,
  });

  const triggerResize = () => {
    act(() => {
      for (const callback of [...resizeCallbacks]) {
        callback([], {} as ResizeObserver);
      }
    });
  };

  const restore = () => {
    restoreProperty(HTMLElement.prototype, 'scrollTo', originalScrollTo);
    restoreProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
    restoreProperty(HTMLElement.prototype, 'scrollWidth', originalScrollWidth);
    restoreProperty(HTMLElement.prototype, 'offsetLeft', originalOffsetLeft);
    restoreProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
    restoreProperty(window, 'matchMedia', originalMatchMedia);
    restoreProperty(globalThis, 'ResizeObserver', originalResizeObserver);
  };

  return { state, scrollTo, triggerResize, restore };
}

const mockDynamicPartyChat = {
  loaderCalls: 0,
  deferLoad: false,
  pendingResolve: null as (() => void) | null,
};

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: (
    loader: () => Promise<ComponentType<Record<string, unknown>>>,
    options?: { loading?: ComponentType },
  ) => {
    const source = loader.toString();
    if (source.includes('ReviewsTab')) {
      return function DynamicReviewsTabStub({
        editRequested,
        onEditRequestHandled,
      }: {
        editRequested?: boolean;
        onEditRequestHandled?: () => void;
      }) {
        const [editing, setEditing] = useState(false);
        useEffect(() => {
          if (!editRequested) return;
          setEditing(true);
          onEditRequestHandled?.();
        }, [editRequested, onEditRequestHandled]);
        return (
          <div
            data-dynamic-component
            data-reviews-tab-stub=''
            data-editing={String(editing)}
          >
            {editing && (
              <ReviewEditor
                initial={null}
                workTitle='三体'
                onSubmit={jest.fn()}
                onCancel={jest.fn()}
              />
            )}
          </div>
        );
      };
    }
    if (!source.includes('PartyChatPanel')) {
      return function DynamicComponentStub() {
        return <div data-dynamic-component />;
      };
    }
    const Loading = options?.loading;
    return function DynamicPartyChatStub({
      mobile,
      focusRequest,
      onFocusHandled,
    }: {
      mobile?: boolean;
      focusRequest?: number;
      onFocusHandled?: () => void;
    }) {
      const [ready, setReady] = useState(!mockDynamicPartyChat.deferLoad);
      useEffect(() => {
        mockDynamicPartyChat.loaderCalls += 1;
        if (!mockDynamicPartyChat.deferLoad) return;
        mockDynamicPartyChat.pendingResolve = () => setReady(true);
        return () => {
          mockDynamicPartyChat.pendingResolve = null;
        };
      }, []);
      useEffect(() => {
        if (!ready || !focusRequest) return;
        const input = document.querySelector<HTMLTextAreaElement>(
          '[data-party-chat-stub-input]',
        );
        input?.focus();
        onFocusHandled?.();
      }, [focusRequest, onFocusHandled, ready]);
      if (!ready) return Loading ? <Loading /> : null;
      return (
        <div data-party-chat-panel-stub={mobile ? 'mobile' : 'desktop'}>
          <textarea data-party-chat-stub-input aria-label='发送聊天消息' />
        </div>
      );
    };
  },
}));

let mockSearchParams = new URLSearchParams();

jest.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
}));

jest.mock('@/features/play/components/EpisodeSelector/InfoTab', () => ({
  InfoTab: ({
    layout,
    onToggleFavorite,
    onOpenReview,
    onCreateWatchParty,
    watchPartyCreating,
  }: {
    layout?: 'mobile' | 'desktop';
    onToggleFavorite?: () => void;
    onOpenReview?: () => void;
    onCreateWatchParty?: () => void;
    watchPartyCreating?: boolean;
  }) => (
    <div data-dynamic-component data-info-tab-stub={layout}>
      {onToggleFavorite && (
        <button
          type='button'
          data-info-favorite={layout}
          onClick={onToggleFavorite}
        >
          {layout === 'desktop' ? '收藏桌面入口' : '收藏移动入口'}
        </button>
      )}
      {onOpenReview && (
        <button type='button' data-info-review={layout} onClick={onOpenReview}>
          {layout === 'desktop' ? '评价桌面入口' : '评价移动入口'}
        </button>
      )}
      {onCreateWatchParty && (
        <button
          type='button'
          disabled={watchPartyCreating}
          onClick={onCreateWatchParty}
        >
          一起看桌面入口
        </button>
      )}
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
        source: 'giri',
        videoId: '25524',
        title: '测试剧',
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
  const session = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isHost: () => state.status === 'joined' && state.selfId === state.hostId,
    create,
    send: jest.fn().mockResolvedValue({ serverNow: Date.now() }),
    leave: jest.fn(() => update(IDLE_PARTY_STATE)),
  } as unknown as PartySession;
  return { session, create, update };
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

describe('EpisodeSelector', () => {
  const originalMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: () => ({
        matches: false,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      }),
    });
  });
  afterEach(() => {
    restoreProperty(window, 'matchMedia', originalMedia);
    mockSearchParams = new URLSearchParams();
  });

  it('详情加载期间显示骨架，完成后显示详情组件', async () => {
    const { container, rerender } = render(
      <EpisodeSelector totalEpisodes={0} episodes_titles={[]} detailLoading />,
    );

    expect(
      container.querySelectorAll('[data-play-detail-skeleton]'),
    ).not.toHaveLength(0);
    // 集数未知时不画选集骨架，避免电影加载完后选集区闪现又消失
    expect(
      container.querySelectorAll('[data-play-episodes-skeleton]'),
    ).toHaveLength(0);
    expect(container.querySelectorAll('[data-dynamic-component]')).toHaveLength(
      0,
    );

    rerender(
      <EpisodeSelector totalEpisodes={12} episodes_titles={[]} detailLoading />,
    );
    expect(
      container.querySelectorAll('[data-play-episodes-skeleton]'),
    ).not.toHaveLength(0);
    expect(container.querySelectorAll('[data-dynamic-component]')).toHaveLength(
      0,
    );

    rerender(
      <EpisodeSelector
        totalEpisodes={0}
        episodes_titles={[]}
        detailLoading={false}
      />,
    );

    await waitFor(() =>
      expect(
        container.querySelectorAll('[data-play-detail-skeleton]'),
      ).toHaveLength(0),
    );
    expect(
      container.querySelectorAll('[data-play-episodes-skeleton]'),
    ).toHaveLength(0);
    expect(
      container.querySelectorAll('[data-dynamic-component]'),
    ).not.toHaveLength(0);
  });

  it('评价入口参数打开评价后即从地址移除，之后换源同步地址不再重新打开', () => {
    const originalMatchMedia = Object.getOwnPropertyDescriptor(
      window,
      'matchMedia',
    );
    jest.useFakeTimers();
    const matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query === MOBILE_QUERY,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    }));
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: matchMedia,
    });
    try {
      window.history.replaceState(
        null,
        '',
        '/play?source=a&id=a-id&tab=reviews#top',
      );
      mockSearchParams = new URLSearchParams(window.location.search);

      const { rerender } = render(
        <EpisodeSelector totalEpisodes={0} episodes_titles={[]} />,
      );

      expect(screen.getByRole('dialog', { name: '评价' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '关闭' }));
      act(() => {
        jest.advanceTimersByTime(400);
      });
      expect(window.location.search).toBe('?source=a&id=a-id');
      expect(window.location.hash).toBe('#top');

      window.history.replaceState(null, '', '/play?source=b&id=b-id');
      mockSearchParams = new URLSearchParams(window.location.search);
      rerender(<EpisodeSelector totalEpisodes={0} episodes_titles={[]} />);

      expect(screen.queryByRole('dialog', { name: '评价' })).toBeNull();
    } finally {
      jest.useRealTimers();
      restoreProperty(window, 'matchMedia', originalMatchMedia);
    }
  });

  it('移动端选集横条保留头部集数并在长剧时限制渲染窗口大小', () => {
    expect(buildMobileEpisodeStrip(1, 1)).toEqual([]);

    const ep5Of16 = buildMobileEpisodeStrip(16, 5);
    expect(ep5Of16[0]).toBe(1);
    expect(ep5Of16[ep5Of16.length - 1]).toBe(16);

    const ep5Of300 = buildMobileEpisodeStrip(300, 5);
    expect(ep5Of300).toHaveLength(MOBILE_EPISODE_STRIP_SIZE);
    expect(ep5Of300[0]).toBe(1);

    const ep100Of300 = buildMobileEpisodeStrip(300, 100);
    expect(ep100Of300).toHaveLength(MOBILE_EPISODE_STRIP_SIZE);
    expect(ep100Of300).toContain(100);
    expect(ep100Of300[0]).toBeLessThan(100);
    expect(ep100Of300[ep100Of300.length - 1]).toBeGreaterThan(100);

    const ep298Of300 = buildMobileEpisodeStrip(300, 298);
    expect(ep298Of300).toHaveLength(MOBILE_EPISODE_STRIP_SIZE);
    expect(ep298Of300[ep298Of300.length - 1]).toBe(300);
  });

  it('移动端选集横条在 3 组各 1 集电影中只显示当前组单集与「全部」，切组高亮并回传全局索引', () => {
    const env = setupStripEnv();
    const groups = [
      { label: '线路1', count: 1 },
      { label: '线路2', count: 1 },
      { label: '线路3', count: 1 },
    ];
    const detail = {
      id: 'movie-1',
      source: 'ganfan',
      source_name: '干饭',
      title: '测试电影',
      year: '2026',
      poster: '',
      episodes: ['u1', 'u2', 'u3'],
      episodes_titles: [],
      episode_group_kind: 'lines' as const,
      episode_groups: groups,
    };
    const onChange = jest.fn();
    try {
      const { container, rerender } = render(
        <EpisodeSelector
          totalEpisodes={3}
          episodes_titles={detail.episodes_titles}
          detail={detail}
          value={1}
          onChange={onChange}
        />,
      );

      const readStripButtons = () => {
        const strip = container.querySelector(
          '.overflow-x-auto.scroll-px-4',
        ) as HTMLDivElement;
        return Array.from(strip.querySelectorAll('button'));
      };

      for (const activeValue of [1, 2, 3]) {
        rerender(
          <EpisodeSelector
            totalEpisodes={3}
            episodes_titles={detail.episodes_titles}
            detail={detail}
            value={activeValue}
            onChange={onChange}
          />,
        );
        const buttons = readStripButtons();
        expect(buttons.map((b) => b.textContent)).toEqual(['1', '全部']);
        expect(buttons[0]).toHaveAttribute('aria-current', 'true');
        fireEvent.click(buttons[0]);
        expect(onChange).toHaveBeenLastCalledWith(activeValue - 1);
      }
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 0,
        behavior: 'auto',
      });
    } finally {
      env.restore();
    }
  });

  it('移动端选集横条在多集分组（含超过 50 集的组）中不越界、编号从 1 起、切组用 auto 定位并回传全局索引', () => {
    const env = setupStripEnv({
      clientWidth: 390,
      scrollWidth: 2700,
    });
    const groups = [
      { label: '繁中', count: 10 },
      { label: '简中', count: 80 },
    ];
    const total = 90;
    const episodes = Array.from({ length: total }, (_, i) => `u${i}`);
    const detail = {
      id: 'tv-1',
      source: 'giri',
      source_name: 'Giri',
      title: '长剧',
      year: '2026',
      poster: '',
      episodes,
      episodes_titles: [],
      episode_group_kind: 'lines' as const,
      episode_groups: groups,
    };

    try {
      // 超过 50 集的组内窗口限定在组内
      const group2Head = buildMobileEpisodeStrip(total, 11, groups);
      expect(group2Head).toHaveLength(MOBILE_EPISODE_STRIP_SIZE);
      expect(group2Head[0]).toBe(11);
      expect(group2Head[group2Head.length - 1]).toBe(60);

      const group2Tail = buildMobileEpisodeStrip(total, 88, groups);
      expect(group2Tail).toHaveLength(MOBILE_EPISODE_STRIP_SIZE);
      expect(group2Tail[0]).toBe(41);
      expect(group2Tail[group2Tail.length - 1]).toBe(90);

      const onChange = jest.fn();
      const { container, rerender } = render(
        <EpisodeSelector
          totalEpisodes={total}
          episodes_titles={[]}
          detail={detail}
          value={5}
          onChange={onChange}
        />,
      );
      const getStripButtons = () =>
        Array.from(
          container
            .querySelector('.overflow-x-auto.scroll-px-4')!
            .querySelectorAll('button'),
        );

      // 第 1 组只显示 1..10 与「全部」，不越过组边界
      expect(getStripButtons().map((b) => b.textContent)).toEqual([
        ...Array.from({ length: 10 }, (_, i) => String(i + 1)),
        '全部',
      ]);

      // 切到第 2 组第 10 集（全局第 20 集）：窗口起点变化，用 auto 定位
      rerender(
        <EpisodeSelector
          totalEpisodes={total}
          episodes_titles={[]}
          detail={detail}
          value={20}
          onChange={onChange}
        />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 6 * 52,
        behavior: 'auto',
      });
      const group2Buttons = getStripButtons();
      expect(group2Buttons[0].textContent).toBe('1');
      expect(group2Buttons[group2Buttons.length - 2].textContent).toBe('50');
      expect(group2Buttons[group2Buttons.length - 1].textContent).toBe('全部');
      expect(group2Buttons[9]).toHaveAttribute('aria-current', 'true');

      // 点击第 2 组的第 1 集按钮，回传全局索引 10
      fireEvent.click(group2Buttons[0]);
      expect(onChange).toHaveBeenLastCalledWith(10);
    } finally {
      env.restore();
    }
  });

  it('分组总数与剧集数不符时移动端选集横条按无分组处理', () => {
    const mismatchGroups = [
      { label: '线路1', count: 2 },
      { label: '线路2', count: 2 },
    ];
    expect(buildMobileEpisodeStrip(6, 5, mismatchGroups)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
  });

  it('移动端选集横条与选集面板显示同一集名（数字、番外、第 13 集起线路、空白与无标题）', () => {
    const env = setupStripEnv();
    const groups = [
      { label: '线路1', count: 5 },
      { label: '线路2', count: 3 },
    ];
    const titles = [
      '第12集',
      '12话',
      '番外：特别回忆录长标题',
      '   ',
      '',
      '第13集',
      '第14集',
      'OVA',
    ];
    const detail = {
      id: 'tv-labels',
      source: 'giri',
      source_name: 'Giri',
      title: '测试番剧',
      year: '2026',
      poster: '',
      episodes: titles.map((_, i) => `u${i}`),
      episodes_titles: titles,
      episode_group_kind: 'lines' as const,
      episode_groups: groups,
    };
    const progress = [
      { finished: true, ratio: 1 },
      null,
      null,
      null,
      null,
      null,
      { finished: false, ratio: 0.4 },
      null,
    ];

    try {
      const { container, rerender } = render(
        <EpisodeSelector
          totalEpisodes={titles.length}
          episodes_titles={titles}
          detail={detail}
          episodeProgress={progress}
          value={1}
        />,
      );

      const readStripEpisodeButtons = () =>
        Array.from(
          container
            .querySelector('.overflow-x-auto.scroll-px-4')!
            .querySelectorAll('button'),
        ).slice(0, -1);

      const readPanelEpisodeButtons = () => {
        const section = container.querySelector('section[aria-label="选集"]')!;
        return Array.from(section.querySelectorAll('button')).filter((btn) =>
          btn.hasAttribute('title'),
        );
      };

      // 第 1 组：数字集名、番外长标题、空白与无标题回退组内序号，横条与面板完全一致
      const stripGroup1 = readStripEpisodeButtons();
      const panelGroup1 = readPanelEpisodeButtons();
      expect(stripGroup1.map((b) => b.textContent)).toEqual([
        '12',
        '12',
        '番外：特别回忆录长标题',
        '4',
        '5',
      ]);
      expect(stripGroup1.map((b) => b.textContent)).toEqual(
        panelGroup1.map((b) =>
          b.querySelector('span.truncate')?.textContent?.trim(),
        ),
      );
      expect(stripGroup1.map((b) => b.getAttribute('title'))).toEqual([
        '第12集 · 已看完',
        '12话',
        '番外：特别回忆录长标题',
        '第 4 集',
        '第 5 集',
      ]);
      expect(stripGroup1.map((b) => b.getAttribute('title'))).toEqual(
        panelGroup1.map((b) => b.getAttribute('title')),
      );
      expect(stripGroup1.map((b) => b.getAttribute('aria-label'))).toEqual(
        stripGroup1.map((b) => b.getAttribute('title')),
      );

      // 第 2 组：从第 13 集开始的线路，横条与面板均显示 13、14、OVA
      rerender(
        <EpisodeSelector
          totalEpisodes={titles.length}
          episodes_titles={titles}
          detail={detail}
          episodeProgress={progress}
          value={6}
        />,
      );
      const stripGroup2 = readStripEpisodeButtons();
      const panelGroup2 = readPanelEpisodeButtons();
      expect(stripGroup2.map((b) => b.textContent)).toEqual([
        '13',
        '14',
        'OVA',
      ]);
      expect(stripGroup2.map((b) => b.textContent)).toEqual(
        panelGroup2.map((b) =>
          b.querySelector('span.truncate')?.textContent?.trim(),
        ),
      );
      expect(stripGroup2.map((b) => b.getAttribute('title'))).toEqual([
        '第13集',
        '第14集 · 看到 40%',
        'OVA',
      ]);
      expect(stripGroup2.map((b) => b.getAttribute('title'))).toEqual(
        panelGroup2.map((b) => b.getAttribute('title')),
      );
    } finally {
      env.restore();
    }
  });

  it('移动端选集横条在前置按钮较宽或标题晚到导致宽度变化时重新定位并保持当前集可见', () => {
    const env = setupStripEnv({
      clientWidth: 390,
      scrollWidth: 2000,
      buttonWidthAt: () => 44,
    });

    try {
      // 初始无标题：按钮均为 44px，第 5 集锚点为下标 1（偏移 52）
      const { rerender } = render(
        <EpisodeSelector totalEpisodes={10} episodes_titles={[]} value={5} />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 52,
        behavior: 'auto',
      });

      // 详情刷新带来长文字标题，每颗按钮变宽为 160px：
      // 前 3 颗总宽超过 390px，须推进滚动使当前集（下标 4，offsetLeft=688，右缘=848）完整可见（left >= 458）
      env.state.buttonWidthAt = () => 160;
      const longTitles = Array.from(
        { length: 10 },
        (_, i) => `番外特别篇第${i + 1}卷完整标题`,
      );
      rerender(
        <EpisodeSelector
          totalEpisodes={10}
          episodes_titles={longTitles}
          value={5}
        />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 458,
        behavior: 'auto',
      });
    } finally {
      env.restore();
    }
  });

  it('移动端选集横条首次用 auto 定位，同窗口切集用 smooth，并夹逼在 0 与最大值之间', () => {
    const widths = [44, 60, 52, 44];
    const env = setupStripEnv({
      clientWidth: 390,
      scrollWidth: 1120,
      buttonWidthAt: (index) => widths[index] ?? 44,
    });

    try {
      const titles = Array.from({ length: 20 }, (_, i) => `第${i + 1}集`);
      const { container, rerender } = render(
        <EpisodeSelector
          totalEpisodes={20}
          episodes_titles={titles}
          value={5}
        />,
      );
      const strip = container.querySelector(
        '.overflow-x-auto.scroll-px-4',
      ) as HTMLDivElement;

      // 第 5 集锚点为第 2 集（下标 1），偏移 = widths[0] + gap = 44 + 8 = 52
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 52,
        behavior: 'auto',
      });

      // 同窗口切到第 6 集：锚点为第 3 集（下标 2），偏移 = (44 + 8) + (60 + 8) = 120（非等宽累加）
      rerender(
        <EpisodeSelector
          totalEpisodes={20}
          episodes_titles={titles}
          value={6}
        />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 120,
        behavior: 'smooth',
      });

      // 切回前 3 集：锚点退回首按钮，夹逼到 0
      rerender(
        <EpisodeSelector
          totalEpisodes={20}
          episodes_titles={titles}
          value={2}
        />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 0,
        behavior: 'smooth',
      });

      // 切到末尾集数：锚点偏移超过 scrollWidth - clientWidth (730)，夹逼到最大值
      rerender(
        <EpisodeSelector
          totalEpisodes={20}
          episodes_titles={titles}
          value={20}
        />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 730,
        behavior: 'smooth',
      });

      const buttons = Array.from(strip.querySelectorAll('button')).map(
        (b) => b.textContent,
      );
      expect(buttons[0]).toBe('1');
      expect(buttons[buttons.length - 1]).toBe('全部');
    } finally {
      env.restore();
    }
  });

  it('移动端选集横条在跨窗口切集或减弱动效下使用 auto 定位', () => {
    const env = setupStripEnv({
      clientWidth: 390,
      scrollWidth: 2700,
    });

    try {
      const titles = Array.from({ length: 300 }, (_, i) => `第${i + 1}集`);
      const { rerender } = render(
        <EpisodeSelector
          totalEpisodes={300}
          episodes_titles={titles}
          value={5}
        />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 52,
        behavior: 'auto',
      });

      // 同窗口 [1..50] 内切集用 smooth
      rerender(
        <EpisodeSelector
          totalEpisodes={300}
          episodes_titles={titles}
          value={6}
        />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 104,
        behavior: 'smooth',
      });

      // 跨窗口切到第 100 集（窗口变为 [76..125]，当前集下标 24，锚点下标 21 => 21 * 52 = 1092）用 auto
      rerender(
        <EpisodeSelector
          totalEpisodes={300}
          episodes_titles={titles}
          value={100}
        />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 1092,
        behavior: 'auto',
      });

      // 窗口起点再次移动（第 101 集窗口变为 [77..126]）仍用 auto
      rerender(
        <EpisodeSelector
          totalEpisodes={300}
          episodes_titles={titles}
          value={101}
        />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 1092,
        behavior: 'auto',
      });

      // 开启 prefers-reduced-motion 后，即使同窗口切集也用 auto
      env.state.reducedMotion = true;
      rerender(
        <EpisodeSelector
          totalEpisodes={300}
          episodes_titles={titles}
          value={280}
        />,
      );
      rerender(
        <EpisodeSelector
          totalEpisodes={300}
          episodes_titles={titles}
          value={281}
        />,
      );
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 1404,
        behavior: 'auto',
      });
    } finally {
      env.restore();
    }
  });

  it('移动端选集横条在隐藏时不定位，从隐藏恢复可见后以 auto 重新定位', () => {
    const env = setupStripEnv({
      clientWidth: 0,
      scrollWidth: 1120,
    });

    try {
      const titles = Array.from({ length: 20 }, (_, i) => `第${i + 1}集`);
      const { rerender } = render(
        <EpisodeSelector
          totalEpisodes={20}
          episodes_titles={titles}
          value={10}
        />,
      );
      expect(env.scrollTo).not.toHaveBeenCalled();

      // 隐藏状态下切集也不触发滚动
      rerender(
        <EpisodeSelector
          totalEpisodes={20}
          episodes_titles={titles}
          value={15}
        />,
      );
      expect(env.scrollTo).not.toHaveBeenCalled();

      // 转回竖屏恢复可见：第 15 集锚点下标 11 => 11 * 52 = 572，以 auto 定位
      env.state.clientWidth = 390;
      env.triggerResize();
      expect(env.scrollTo).toHaveBeenCalledTimes(1);
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 572,
        behavior: 'auto',
      });

      // 再次隐藏后切集，不滚动；重新可见后再次以 auto 定位
      env.state.clientWidth = 0;
      env.triggerResize();
      rerender(
        <EpisodeSelector
          totalEpisodes={20}
          episodes_titles={titles}
          value={12}
        />,
      );
      expect(env.scrollTo).toHaveBeenCalledTimes(1);

      env.state.clientWidth = 390;
      env.triggerResize();
      expect(env.scrollTo).toHaveBeenCalledTimes(2);
      expect(env.scrollTo).toHaveBeenLastCalledWith({
        left: 416,
        behavior: 'auto',
      });
    } finally {
      env.restore();
    }
  });

  it('宽屏下仅在 immersive 为真时响应打开请求，退出沉浸后关闭面板', () => {
    const originalMatchMedia = Object.getOwnPropertyDescriptor(
      window,
      'matchMedia',
    );
    const matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query === '(min-width: 768px)',
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    }));
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: matchMedia,
    });
    jest.useFakeTimers();

    try {
      const { rerender } = render(
        <EpisodeSelector
          totalEpisodes={0}
          episodes_titles={[]}
          openSourcesRequest={0}
        />,
      );

      // immersive=false 且 MOBILE_QUERY 不匹配时不打开底部面板
      rerender(
        <EpisodeSelector
          totalEpisodes={0}
          episodes_titles={[]}
          openSourcesRequest={1}
        />,
      );
      expect(screen.queryByRole('dialog')).toBeNull();

      // immersive=true 时即使宽屏也打开换源面板，且不会被 MobileSheet 自动关闭
      rerender(
        <EpisodeSelector
          totalEpisodes={0}
          episodes_titles={[]}
          immersive
          openSourcesRequest={2}
        />,
      );
      expect(screen.getByRole('dialog', { name: '换源' })).toBeInTheDocument();

      // 宽屏下 immersive 由 true 改为 false 时关闭已打开的面板
      rerender(
        <EpisodeSelector
          totalEpisodes={0}
          episodes_titles={[]}
          immersive={false}
          openSourcesRequest={2}
        />,
      );
      act(() => {
        jest.advanceTimersByTime(400);
      });
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      jest.useRealTimers();
      restoreProperty(window, 'matchMedia', originalMatchMedia);
    }
  });

  it('提供 onEnterVertical 时渲染竖屏播放按钮并触发回调，未提供时不渲染', () => {
    const onEnterVertical = jest.fn();
    const { rerender } = render(
      <EpisodeSelector totalEpisodes={0} episodes_titles={[]} />,
    );

    expect(screen.queryByRole('button', { name: '竖屏播放' })).toBeNull();

    rerender(
      <EpisodeSelector
        totalEpisodes={0}
        episodes_titles={[]}
        onEnterVertical={onEnterVertical}
      />,
    );

    const button = screen.getByRole('button', { name: '竖屏播放' });
    expect(button).toHaveAttribute('title', '竖屏播放');
    fireEvent.click(button);
    expect(onEnterVertical).toHaveBeenCalledTimes(1);
  });

  it('移动端操作行移除收藏与评价按钮，保留竖屏播放、选集、换源、弹幕与一起看', () => {
    const { container } = render(
      <EpisodeSelector
        totalEpisodes={6}
        episodes_titles={['第1集', '第2集', '第3集', '第4集', '第5集', '第6集']}
        onToggleFavorite={jest.fn()}
        onEnterVertical={jest.fn()}
        canCreateParty
        onCreateParty={jest.fn()}
      />,
      { runtimeConfig: { ENABLE_DANMAKU: true } },
    );

    const actionRow = container.querySelector(
      '.md\\:hidden > .overflow-x-auto',
    );
    expect(actionRow).not.toBeNull();
    const labels = Array.from(actionRow!.querySelectorAll('button')).map(
      (btn) => btn.getAttribute('aria-label') || btn.textContent?.trim(),
    );
    expect(labels).toEqual(['竖屏播放', '选集', '换源', '弹幕', '一起看']);
  });

  it('详情区评价入口在移动端只打开评价抽屉而不进入编辑，桌面端切到评价并进入编辑', async () => {
    const originalMatchMedia = Object.getOwnPropertyDescriptor(
      window,
      'matchMedia',
    );
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: jest.fn().mockImplementation((query: string) => ({
        matches: query === MOBILE_QUERY,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      })),
    });

    try {
      const { container } = render(
        <EpisodeSelector totalEpisodes={1} episodes_titles={['第1集']} />,
      );

      const mobileReviewBtn = await screen.findByRole('button', {
        name: '评价移动入口',
      });
      fireEvent.click(mobileReviewBtn);

      const dialog = screen.getByRole('dialog', { name: '评价' });
      const mobileReviewsStub = dialog.querySelector('[data-reviews-tab-stub]');
      expect(mobileReviewsStub).not.toBeNull();
      expect(mobileReviewsStub).toHaveAttribute('data-editing', 'false');

      const desktopReviewBtn = screen.getByRole('button', {
        name: '评价桌面入口',
      });
      fireEvent.click(desktopReviewBtn);

      const desktopNav = screen.getByRole('navigation', { name: '面板标签' });
      const desktopReviewTab = Array.from(
        desktopNav.querySelectorAll('button'),
      ).find((btn) => btn.textContent?.includes('评价'));
      expect(desktopReviewTab).toHaveAttribute('aria-current', 'page');

      const desktopReviewsStub = container.querySelector(
        '.md\\:flex [data-reviews-tab-stub]',
      );
      expect(desktopReviewsStub).not.toBeNull();
      expect(desktopReviewsStub).toHaveAttribute('data-editing', 'true');
    } finally {
      restoreProperty(window, 'matchMedia', originalMatchMedia);
    }
  });

  it('openReviewsRequest 在移动端或沉浸态仍打开评价抽屉且不进入编辑', () => {
    const originalMatchMedia = Object.getOwnPropertyDescriptor(
      window,
      'matchMedia',
    );
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: jest.fn().mockImplementation((query: string) => ({
        matches: query === MOBILE_QUERY,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      })),
    });

    try {
      const { rerender } = render(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          openReviewsRequest={0}
        />,
      );
      expect(screen.queryByRole('dialog', { name: '评价' })).toBeNull();

      rerender(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          openReviewsRequest={1}
        />,
      );

      const dialog = screen.getByRole('dialog', { name: '评价' });
      expect(dialog.querySelector('[data-reviews-tab-stub]')).toHaveAttribute(
        'data-editing',
        'false',
      );
    } finally {
      restoreProperty(window, 'matchMedia', originalMatchMedia);
    }
  });

  describe('私密观影室集成', () => {
    const sampleDetail: SearchResult = {
      id: '25524',
      title: '测试影片',
      poster: '',
      episodes: ['https://example.com/1.m3u8'],
      episodes_titles: ['第1集'],
      source: 'giri',
      source_name: '测试源',
      year: '2026',
    };

    let isMobileMatches = false;
    const mediaListeners = new Set<(event: MediaQueryListEvent) => void>();
    let originalMatchMedia: PropertyDescriptor | undefined;

    const setViewportMobile = (mobile: boolean) => {
      isMobileMatches = mobile;
      act(() => {
        mediaListeners.forEach((listener) =>
          listener({ matches: mobile } as MediaQueryListEvent),
        );
      });
    };

    beforeEach(() => {
      jest.clearAllMocks();
      mockDynamicPartyChat.loaderCalls = 0;
      mockDynamicPartyChat.deferLoad = false;
      mockDynamicPartyChat.pendingResolve = null;
      isMobileMatches = false;
      mediaListeners.clear();
      originalMatchMedia = Object.getOwnPropertyDescriptor(
        window,
        'matchMedia',
      );
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: jest.fn().mockImplementation((query: string) => ({
          matches: query === MOBILE_QUERY ? isMobileMatches : false,
          addEventListener: (
            _type: string,
            cb: (event: MediaQueryListEvent) => void,
          ) => {
            if (query === MOBILE_QUERY) mediaListeners.add(cb);
          },
          removeEventListener: (
            _type: string,
            cb: (event: MediaQueryListEvent) => void,
          ) => {
            if (query === MOBILE_QUERY) mediaListeners.delete(cb);
          },
        })),
      });
    });

    afterEach(() => {
      restoreProperty(window, 'matchMedia', originalMatchMedia);
    });

    it('按 canCreateParty 展示桌面与移动端「一起看」入口，creatingParty 期间禁用', async () => {
      const onCreateParty = jest.fn();
      const { rerender } = render(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
          canCreateParty={false}
          onCreateParty={onCreateParty}
        />,
      );

      expect(screen.queryByRole('button', { name: '一起看' })).toBeNull();
      expect(
        screen.queryByRole('button', { name: '一起看桌面入口' }),
      ).toBeNull();

      rerender(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
          canCreateParty
          onCreateParty={onCreateParty}
        />,
      );

      const mobileBtn = screen.getByRole('button', { name: '一起看' });
      expect(mobileBtn).toBeEnabled();
      fireEvent.click(mobileBtn);
      expect(onCreateParty).toHaveBeenCalledTimes(1);

      const desktopBtn = await screen.findByRole('button', {
        name: '一起看桌面入口',
      });
      expect(desktopBtn).toBeEnabled();
      fireEvent.click(desktopBtn);
      expect(onCreateParty).toHaveBeenCalledTimes(2);

      rerender(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
          canCreateParty
          creatingParty
          onCreateParty={onCreateParty}
        />,
      );
      expect(mobileBtn).toBeDisabled();
      expect(desktopBtn).toBeDisabled();
    });

    it('进房自动选中聊天标签，退房后标签消失并回到详情', () => {
      const party = createTestPartySession();
      render(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
        />,
        { session: party.session },
      );

      expect(screen.queryByRole('button', { name: '聊天' })).toBeNull();
      expect(screen.getByRole('button', { name: '详情' })).toHaveAttribute(
        'aria-current',
        'page',
      );

      act(() => {
        party.update({
          status: 'joined',
          connected: true,
          roomId: 'r1',
          code: 'K7M2P9QX',
          selfId: 'self',
          hostId: 'self',
        });
      });

      const chatTabs = screen.getAllByRole('button', { name: '聊天' });
      expect(chatTabs[0]).toHaveAttribute('aria-current', 'page');

      act(() => {
        party.update(IDLE_PARTY_STATE);
      });

      expect(screen.queryByRole('button', { name: '聊天' })).toBeNull();
      expect(screen.getByRole('button', { name: '详情' })).toHaveAttribute(
        'aria-current',
        'page',
      );
    });

    it('挂载时已在房内默认选中聊天，带 tab=reviews 时仍优先评价', () => {
      const joinedState: Partial<PartyState> = {
        status: 'joined',
        connected: true,
        roomId: 'r1',
        code: 'K7M2P9QX',
        selfId: 'self',
        hostId: 'host',
      };

      const { unmount } = render(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
        />,
        { session: createTestPartySession(joinedState).session },
      );
      expect(
        screen.getAllByRole('button', { name: '聊天' })[0],
      ).toHaveAttribute('aria-current', 'page');
      unmount();

      const originalMatchMedia = Object.getOwnPropertyDescriptor(
        window,
        'matchMedia',
      );
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: jest.fn().mockReturnValue({
          matches: false,
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        }),
      });
      try {
        window.history.replaceState(null, '', '/play/giri/25524?tab=reviews');
        mockSearchParams = new URLSearchParams('tab=reviews');
        render(
          <EpisodeSelector
            totalEpisodes={1}
            episodes_titles={['第1集']}
            detail={sampleDetail}
          />,
          { session: createTestPartySession(joinedState).session },
        );
        const desktopNav = screen.getByRole('navigation', { name: '面板标签' });
        const reviewBtn = Array.from(
          desktopNav.querySelectorAll('button'),
        ).find((btn) => btn.textContent?.includes('评价'));
        expect(reviewBtn).toHaveAttribute('aria-current', 'page');
      } finally {
        restoreProperty(window, 'matchMedia', originalMatchMedia);
      }
    });

    it('不在聊天标签时收到他人 chat 消息显示未读圆点，system 和自己消息不算未读，切过去清除', () => {
      const party = createTestPartySession({
        status: 'joined',
        connected: true,
        roomId: 'r1',
        code: 'K7M2P9QX',
        selfId: 'self',
        hostId: 'host',
        messages: [],
      });

      render(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
        />,
        { session: party.session },
      );

      const desktopNav = screen.getByRole('navigation', { name: '面板标签' });
      const desktopButtons = Array.from(desktopNav.querySelectorAll('button'));
      const desktopChatBtn = desktopButtons.find((btn) =>
        btn.textContent?.includes('聊天'),
      )!;
      const desktopDetailBtn = desktopButtons.find((btn) =>
        btn.textContent?.includes('详情'),
      )!;

      // 离开聊天标签
      fireEvent.click(desktopDetailBtn);
      expect(desktopChatBtn.querySelector('[data-tab-dot]')).toBeNull();

      // 收到 system 消息和自己消息：不亮圆点
      act(() => {
        party.update({
          messages: [
            {
              id: 1,
              at: Date.now(),
              authorId: 'other',
              nickname: '小明',
              kind: 'system',
              text: '小明 加入了观影室',
            },
            {
              id: 2,
              at: Date.now(),
              authorId: 'self',
              nickname: '我',
              kind: 'chat',
              text: '我发的消息',
            },
          ],
        });
      });
      expect(desktopChatBtn.querySelector('[data-tab-dot]')).toBeNull();

      // 收到他人 chat 消息：亮圆点
      act(() => {
        party.update({
          messages: [
            ...party.session.getState().messages,
            {
              id: 3,
              at: Date.now(),
              authorId: 'other',
              nickname: '小明',
              kind: 'chat',
              text: '你好',
            },
          ],
        });
      });
      expect(desktopChatBtn.querySelector('[data-tab-dot]')).not.toBeNull();

      // 切回聊天标签：圆点立即清除
      fireEvent.click(desktopChatBtn);
      expect(desktopChatBtn.querySelector('[data-tab-dot]')).toBeNull();
    });

    it('未进房不触发聊天面板按需加载；进房后只挂载当前断点的一套，跨断点切换保持单挂载', () => {
      const party = createTestPartySession();
      const { container } = render(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
        />,
        { session: party.session },
      );

      expect(mockDynamicPartyChat.loaderCalls).toBe(0);
      expect(
        container.querySelectorAll('[data-party-chat-panel-stub]'),
      ).toHaveLength(0);

      act(() => {
        party.update({
          status: 'joined',
          connected: true,
          roomId: 'r1',
          code: 'K7M2P9QX',
          selfId: 'self',
          hostId: 'host',
        });
      });

      // 桌面断点只挂载桌面一套
      expect(mockDynamicPartyChat.loaderCalls).toBe(1);
      expect(
        container.querySelectorAll('[data-party-chat-panel-stub]'),
      ).toHaveLength(1);
      expect(
        container.querySelector('[data-party-chat-panel-stub="desktop"]'),
      ).not.toBeNull();

      // 切到移动端断点：卸载桌面、只挂移动一套
      setViewportMobile(true);
      expect(
        container.querySelectorAll('[data-party-chat-panel-stub]'),
      ).toHaveLength(1);
      expect(
        container.querySelector('[data-party-chat-panel-stub="mobile"]'),
      ).not.toBeNull();
    });

    it('正在查看聊天时收到他人消息不触发 EpisodeSelector 重渲染', () => {
      const party = createTestPartySession({
        status: 'joined',
        connected: true,
        roomId: 'r1',
        code: 'K7M2P9QX',
        selfId: 'self',
        hostId: 'host',
        messages: [],
      });

      let renders = 0;
      render(
        <Profiler
          id='episode-selector'
          onRender={() => {
            renders += 1;
          }}
        >
          <EpisodeSelector
            totalEpisodes={1}
            episodes_titles={['第1集']}
            detail={sampleDetail}
          />
        </Profiler>,
        { session: party.session },
      );

      const rendersBeforeMessage = renders;
      act(() => {
        party.update({
          messages: [
            {
              id: 1,
              at: Date.now(),
              authorId: 'other',
              nickname: '小明',
              kind: 'chat',
              text: '消息一',
            },
          ],
        });
      });
      act(() => {
        party.update({
          messages: [
            ...party.session.getState().messages,
            {
              id: 2,
              at: Date.now(),
              authorId: 'other',
              nickname: '小明',
              kind: 'chat',
              text: '消息二',
            },
          ],
        });
      });

      expect(renders).toBe(rendersBeforeMessage);
    });

    it('聊天面板动态加载期间显示加载态，加载完成后消费快捷键聚焦请求；后续手动切回不再误聚焦', () => {
      mockDynamicPartyChat.deferLoad = true;
      const party = createTestPartySession({
        status: 'joined',
        connected: true,
        roomId: 'r1',
        code: 'K7M2P9QX',
        selfId: 'self',
        hostId: 'host',
      });

      const { rerender } = render(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
          openPartyChatRequest={0}
        />,
        { session: party.session },
      );

      // 切到详情后再发聊天快捷键请求
      const desktopNav = screen.getByRole('navigation', { name: '面板标签' });
      const detailBtn = Array.from(desktopNav.querySelectorAll('button')).find(
        (btn) => btn.textContent?.includes('详情'),
      )!;
      const chatBtn = Array.from(desktopNav.querySelectorAll('button')).find(
        (btn) => btn.textContent?.includes('聊天'),
      )!;
      fireEvent.click(detailBtn);

      rerender(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
          openPartyChatRequest={1}
        />,
      );

      // 切到聊天并显示加载态
      expect(chatBtn).toHaveAttribute('aria-current', 'page');
      expect(screen.getByText('加载中...')).toBeInTheDocument();

      // 动态加载完成后自动聚焦输入框
      act(() => {
        mockDynamicPartyChat.pendingResolve?.();
      });
      const input = screen.getByRole('textbox', { name: '发送聊天消息' });
      expect(input).toHaveFocus();

      // 手动切到详情再切回聊天不会重新抢焦点
      mockDynamicPartyChat.deferLoad = false;
      fireEvent.click(detailBtn);
      fireEvent.click(chatBtn);
      expect(
        screen.getByRole('textbox', { name: '发送聊天消息' }),
      ).not.toHaveFocus();
    });

    it('动态加载聊天期间任一标签离开聊天会取消未消费的聚焦请求，切回后不再抢焦点', () => {
      mockDynamicPartyChat.deferLoad = true;
      const party = createTestPartySession({
        status: 'joined',
        connected: true,
        roomId: 'r1',
        code: 'K7M2P9QX',
        selfId: 'self',
        hostId: 'host',
      });

      const { rerender } = render(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
          openPartyChatRequest={0}
        />,
        { session: party.session },
      );

      const desktopNav = screen.getByRole('navigation', { name: '面板标签' });
      const detailBtn = Array.from(desktopNav.querySelectorAll('button')).find(
        (btn) => btn.textContent?.includes('详情'),
      )!;
      const chatBtn = Array.from(desktopNav.querySelectorAll('button')).find(
        (btn) => btn.textContent?.includes('聊天'),
      )!;
      fireEvent.click(detailBtn);

      rerender(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
          openPartyChatRequest={1}
        />,
      );
      expect(chatBtn).toHaveAttribute('aria-current', 'page');

      // 加载完成前仅桌面端切到详情（移动端标签仍停在聊天），应取消未消费的聚焦请求
      fireEvent.click(detailBtn);
      fireEvent.click(chatBtn);
      act(() => {
        mockDynamicPartyChat.pendingResolve?.();
      });

      expect(
        screen.getByRole('textbox', { name: '发送聊天消息' }),
      ).not.toHaveFocus();
    });

    it('观影室移动端默认显示聊天，切到详情后可收藏并打开评价抽屉', async () => {
      setViewportMobile(true);
      const onToggleFavorite = jest.fn();
      const party = createTestPartySession({
        status: 'joined',
        connected: true,
        roomId: 'r1',
        code: 'K7M2P9QX',
        selfId: 'self',
        hostId: 'host',
      });

      render(
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第1集']}
          detail={sampleDetail}
          onToggleFavorite={onToggleFavorite}
        />,
        { session: party.session },
      );

      const mobileNav = screen.getByRole('navigation', {
        name: '观影室与详情',
      });
      const mobileButtons = Array.from(mobileNav.querySelectorAll('button'));
      const mobileChatBtn = mobileButtons.find((btn) =>
        btn.textContent?.includes('聊天'),
      )!;
      const mobileDetailBtn = mobileButtons.find((btn) =>
        btn.textContent?.includes('详情'),
      )!;
      expect(mobileChatBtn).toHaveAttribute('aria-current', 'page');

      fireEvent.click(mobileDetailBtn);
      expect(mobileDetailBtn).toHaveAttribute('aria-current', 'page');

      const favoriteBtn = await screen.findByRole('button', {
        name: '收藏移动入口',
      });
      fireEvent.click(favoriteBtn);
      expect(onToggleFavorite).toHaveBeenCalledTimes(1);

      const reviewBtn = screen.getByRole('button', { name: '评价移动入口' });
      fireEvent.click(reviewBtn);

      const dialog = screen.getByRole('dialog', { name: '评价' });
      expect(dialog.querySelector('[data-reviews-tab-stub]')).toHaveAttribute(
        'data-editing',
        'false',
      );
    });
  });

  it('搜索进行中换源标签页上的数量随流式到达实时更新', () => {
    const sourceA: SearchResult = {
      id: 'a-1',
      source: 'source-a',
      source_name: '源A',
      title: '测试剧',
      poster: '',
      episodes: ['https://a.example/1.m3u8'],
      episodes_titles: ['1'],
      year: '2026',
    };
    const sourceB: SearchResult = {
      ...sourceA,
      id: 'b-1',
      source: 'source-b',
      source_name: '源B',
    };

    const { rerender } = render(
      <EpisodeSelector
        totalEpisodes={1}
        episodes_titles={['1']}
        availableSources={[]}
        sourceSearchLoading
      />,
    );
    const nav = screen.getByRole('navigation', { name: '面板标签' });
    const sourcesTabButton = within(nav).getByRole('button', { name: /换源/ });
    expect(sourcesTabButton).toHaveTextContent(/^换源$/);

    rerender(
      <EpisodeSelector
        totalEpisodes={1}
        episodes_titles={['1']}
        availableSources={[sourceA]}
        sourceSearchLoading
      />,
    );
    expect(sourcesTabButton).toHaveTextContent('换源1');

    rerender(
      <EpisodeSelector
        totalEpisodes={1}
        episodes_titles={['1']}
        availableSources={[sourceA, sourceB]}
        sourceSearchLoading
      />,
    );
    expect(sourcesTabButton).toHaveTextContent('换源2');
  });
});

it.each(['收起', '窄屏', '沉浸', '收起后弹窗'])(
  '安卓返回只响应可见的桌面子视图：%s',
  async (scenario) => {
    const back = installCloseWatcherMock();
    const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    let mobile = false;
    let split = true;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches:
          query === MOBILE_QUERY ? mobile : query.includes('1280px') && split,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      }),
    });
    try {
      const view = (collapsed = false, immersive = false) => (
        <EpisodeSelector
          totalEpisodes={1}
          episodes_titles={['第一集']}
          isEpisodeSelectorCollapsed={collapsed}
          immersive={immersive}
        />
      );
      const { rerender } = render(view());
      fireEvent.click(await screen.findByText('评价桌面入口'));
      const active = () => back.instances.filter((w) => !w.destroyed);
      expect(active()).toHaveLength(1);
      if (scenario === '收起后弹窗') {
        fireEvent.click(screen.getByLabelText('展开编辑'));
        expect(active()).toHaveLength(2);
        rerender(view(true));
        expect(active()).toHaveLength(1);
        expect(
          screen.getByRole('dialog', { name: '编辑评价' }),
        ).toBeInTheDocument();
        act(() => back.back());
        await waitFor(() =>
          expect(screen.queryByRole('dialog', { name: '编辑评价' })).toBeNull(),
        );
        expect(active()).toHaveLength(0);
        return;
      }
      mobile = scenario === '窄屏';
      split = scenario === '收起';
      rerender(view(scenario === '收起', scenario === '沉浸'));
      expect(active()).toHaveLength(0);
      mobile = false;
      split = false;
      rerender(view(true));
      expect(active()).toHaveLength(1);
    } finally {
      back.restore();
      restoreProperty(window, 'matchMedia', original);
    }
  },
);
