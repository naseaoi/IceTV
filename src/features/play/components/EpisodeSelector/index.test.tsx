import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

import EpisodeSelector, {
  buildMobileEpisodeStrip,
  MOBILE_EPISODE_STRIP_SIZE,
} from '@/features/play/components/EpisodeSelector';
import { MOBILE_QUERY } from '@/hooks/useIsMobileViewport';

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
    restoreProperty(window, 'matchMedia', originalMatchMedia);
    restoreProperty(globalThis, 'ResizeObserver', originalResizeObserver);
  };

  return { state, scrollTo, triggerResize, restore };
}

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () =>
    function DynamicComponentStub() {
      return <div data-dynamic-component />;
    },
}));

let mockSearchParams = new URLSearchParams();

jest.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
}));

jest.mock('@/features/play/components/EpisodeSelector/InfoTab', () => ({
  InfoTab: () => <div data-dynamic-component />,
}));

describe('EpisodeSelector', () => {
  afterEach(() => {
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
    const matchMedia = jest.fn().mockReturnValue({
      matches: true,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    });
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

      // 移动端评价面板按 MOBILE_QUERY 判断后打开，调用次数即打开次数
      const reviewOpens = () =>
        matchMedia.mock.calls.filter(([query]) => query === MOBILE_QUERY)
          .length;
      expect(reviewOpens()).toBe(1);
      expect(window.location.search).toBe('?source=a&id=a-id');
      expect(window.location.hash).toBe('#top');

      window.history.replaceState(null, '', '/play?source=b&id=b-id');
      mockSearchParams = new URLSearchParams(window.location.search);
      rerender(<EpisodeSelector totalEpisodes={0} episodes_titles={[]} />);

      expect(reviewOpens()).toBe(1);
    } finally {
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
});
