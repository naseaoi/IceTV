import {
  bindDanmakuTouchPanels,
  DANMAKU_PANEL_OPEN_CLASS,
  DANMAKU_TOUCH_PANEL_MEDIA_QUERY,
} from '@/features/play/lib/danmaku/touch-panels';
import { installCloseWatcherMock } from '@/test-utils/close-watcher';

type Handler = (...args: never[]) => unknown;

function mockRect(
  element: HTMLElement,
  rect: { left: number; width: number },
): void {
  jest.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    x: rect.left,
    y: 0,
    left: rect.left,
    right: rect.left + rect.width,
    top: 0,
    bottom: 40,
    width: rect.width,
    height: 40,
    toJSON: () => ({}),
  } as DOMRect);
}

function mockTouchMedia(matches: boolean) {
  const original = window.matchMedia;
  window.matchMedia = jest.fn(
    () =>
      ({
        matches,
        media: DANMAKU_TOUCH_PANEL_MEDIA_QUERY,
      }) as MediaQueryList,
  );
  return () => {
    window.matchMedia = original;
  };
}

function createFixture() {
  const handlers = new Map<string, Handler>();
  const root = document.createElement('div');
  root.className = 'art-video-player';
  root.innerHTML = `
    <div class="art-video"></div>
    <div class="artplayer-plugin-danmuku">
      <div class="apd-config">
        <span class="apd-config-icon"></span>
        <div class="apd-config-panel">
          <div class="apd-config-panel-inner">
            <div class="apd-mode">滚动</div>
            <div class="apd-slider"></div>
          </div>
        </div>
      </div>
      <div class="apd-emitter">
        <div class="apd-style">
          <span class="apd-style-icon"></span>
          <div class="apd-style-panel">
            <div class="apd-style-panel-inner">
              <div class="apd-color"></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);

  const player = {
    template: { $player: root },
    on(event: never, handler: Handler) {
      const previous = handlers.get(String(event));
      handlers.set(String(event), (...args) => {
        previous?.(...args);
        return handler(...args);
      });
    },
  };

  const config = root.querySelector<HTMLElement>('.apd-config')!;
  const configIcon = root.querySelector<HTMLElement>('.apd-config-icon')!;
  const configPanel = root.querySelector<HTMLElement>('.apd-config-panel')!;
  const configMode = root.querySelector<HTMLElement>('.apd-mode')!;
  const configSlider = root.querySelector<HTMLElement>('.apd-slider')!;
  const style = root.querySelector<HTMLElement>('.apd-style')!;
  const styleIcon = root.querySelector<HTMLElement>('.apd-style-icon')!;
  const stylePanel = root.querySelector<HTMLElement>('.apd-style-panel')!;
  const styleColor = root.querySelector<HTMLElement>('.apd-color')!;
  const video = root.querySelector<HTMLElement>('.art-video')!;

  mockRect(root, { left: 0, width: 390 });
  mockRect(config, { left: 50, width: 28 });
  mockRect(configPanel, { left: 50, width: 340 });
  mockRect(style, { left: 100, width: 36 });
  mockRect(stylePanel, { left: 100, width: 200 });

  const emit = (event: string, payload?: unknown) => {
    (handlers.get(event) as ((arg: unknown) => void) | undefined)?.(payload);
  };

  return {
    root,
    player,
    emit,
    config,
    configIcon,
    configPanel,
    configMode,
    configSlider,
    style,
    styleIcon,
    stylePanel,
    styleColor,
    video,
  };
}

function tap(target: HTMLElement) {
  target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

describe('bindDanmakuTouchPanels', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    jest.restoreAllMocks();
  });

  it('触屏点击设置按钮先定位再显示，再次点击关闭，居中与右侧贴边同样正确', () => {
    const restore = mockTouchMedia(true);
    try {
      const {
        player,
        config,
        configIcon,
        configPanel,
        style,
        styleIcon,
        stylePanel,
      } = createFixture();
      bindDanmakuTouchPanels(player);

      let leftWhenOpened = '';
      const originalAdd = config.classList.add.bind(config.classList);
      jest
        .spyOn(config.classList, 'add')
        .mockImplementation((...tokens: string[]) => {
          if (tokens.includes(DANMAKU_PANEL_OPEN_CLASS)) {
            leftWhenOpened = configPanel.style.left;
          }
          originalAdd(...tokens);
        });

      tap(configIcon);
      expect(leftWhenOpened).toBe('-50px');
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(true);

      tap(configIcon);
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(false);

      mockRect(style, { left: 150, width: 36 });
      tap(styleIcon);
      expect(stylePanel.style.left).toBe('-82px');

      tap(styleIcon);
      mockRect(style, { left: 330, width: 36 });
      tap(styleIcon);
      expect(stylePanel.style.left).toBe('-140px');
    } finally {
      restore();
    }
  });

  it('同一时间只开一个面板，面板内操作与滑块拖出不关闭，点外部关闭', () => {
    const restore = mockTouchMedia(true);
    try {
      const {
        player,
        config,
        configIcon,
        configMode,
        configSlider,
        style,
        styleIcon,
        styleColor,
        video,
      } = createFixture();
      bindDanmakuTouchPanels(player);

      tap(configIcon);
      tap(configMode);
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(true);

      configSlider.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      video.dispatchEvent(new Event('pointerup', { bubbles: true }));
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(true);

      tap(styleIcon);
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(false);
      expect(style.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(true);

      tap(styleColor);
      expect(style.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(true);

      tap(video);
      expect(style.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(false);
    } finally {
      restore();
    }
  });

  it('面板内容区滚动不关闭面板，点击透明边距关闭面板', () => {
    const restore = mockTouchMedia(true);
    try {
      const { player, config, configIcon, configPanel } = createFixture();
      const configInner = configPanel.querySelector<HTMLElement>(
        '.apd-config-panel-inner',
      )!;
      bindDanmakuTouchPanels(player);

      tap(configIcon);
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(true);

      configInner.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      configInner.dispatchEvent(new Event('scroll', { bubbles: false }));
      configInner.dispatchEvent(new Event('pointerup', { bubbles: true }));
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(true);

      tap(configPanel);
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(false);
    } finally {
      restore();
    }
  });

  it('隐藏控制栏、切换全屏与销毁时关闭面板，resize 重算已开面板位置', () => {
    const restore = mockTouchMedia(true);
    try {
      const { player, emit, root, config, configIcon, configPanel } =
        createFixture();
      bindDanmakuTouchPanels(player);

      tap(configIcon);
      emit('control', false);
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(false);

      tap(configIcon);
      emit('fullscreenWeb', false);
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(false);

      tap(configIcon);
      mockRect(root, { left: 0, width: 844 });
      mockRect(config, { left: 300, width: 28 });
      emit('resize');
      expect(configPanel.style.left).toBe('-156px');

      emit('destroy');
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(false);
      tap(configIcon);
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(false);
    } finally {
      restore();
    }
  });

  it('桌面悬停设备不接管点击', () => {
    const restore = mockTouchMedia(false);
    try {
      const { player, config, configIcon, configPanel } = createFixture();
      bindDanmakuTouchPanels(player);

      tap(configIcon);
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(false);
      expect(configPanel.style.left).toBe('');
    } finally {
      restore();
    }
  });

  it('安卓返回关闭已展开的弹幕设置或样式面板，关闭与销毁时清理监听', () => {
    const restore = mockTouchMedia(true);
    const back = installCloseWatcherMock();
    try {
      const { player, emit, config, configIcon, style, styleIcon } =
        createFixture();
      bindDanmakuTouchPanels(player);

      tap(configIcon);
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(true);
      back.back();
      expect(config.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(false);
      expect(back.instances.every((watcher) => watcher.destroyed)).toBe(true);

      tap(styleIcon);
      expect(style.classList.contains(DANMAKU_PANEL_OPEN_CLASS)).toBe(true);
      emit('destroy');
      expect(back.instances.every((watcher) => watcher.destroyed)).toBe(true);
    } finally {
      back.restore();
      restore();
    }
  });
});
