import Artplayer from 'artplayer';
import { Converter } from 'opencc-js/cn2t';

import { type DisplayTextGlobals } from '@/lib/display-text';
import {
  configureArtplayerStatics,
  createArtPlayerConfig,
  createHlsConfig,
  createPlayerFullscreenControls,
  destroyArtPlayer,
  ensureVideoSource,
  showTimedArtNotice,
  supportsContainerFullscreen,
  togglePlayerFullscreen,
} from '@/lib/player-utils';

function sourceUrls(video: HTMLVideoElement) {
  return Array.from(video.getElementsByTagName('source')).map((s) => s.src);
}

describe('ensureVideoSource', () => {
  it('保留 hls.js 的 blob 媒体源在最前，播放地址只作为末尾备选', () => {
    const video = document.createElement('video');
    const mediaSource = document.createElement('source');
    mediaSource.src = 'blob:http://localhost/media-source';
    video.appendChild(mediaSource);

    ensureVideoSource(video, 'http://localhost/a.m3u8');
    ensureVideoSource(video, 'http://localhost/b.m3u8');

    expect(sourceUrls(video)).toEqual([
      'blob:http://localhost/media-source',
      'http://localhost/b.m3u8',
    ]);
    expect(video.disableRemotePlayback).toBe(false);
  });

  it('没有 blob 媒体源时只保留一个当前地址', () => {
    const video = document.createElement('video');

    ensureVideoSource(video, 'http://localhost/a.mp4');
    ensureVideoSource(video, 'http://localhost/a.mp4');

    expect(sourceUrls(video)).toEqual(['http://localhost/a.mp4']);
  });
});

describe('createHlsConfig', () => {
  it('关闭插播控制器，避免挂载媒体时重复 startLoad 中止续播首片', () => {
    expect(createHlsConfig().enableInterstitialPlayback).toBe(false);
  });

  it('关闭起播丢弃式测速分片并省略无效或未生效的配置项', () => {
    const config = createHlsConfig() as Record<string, unknown>;
    expect(config.testBandwidth).toBe(false);
    expect('minBufferLength' in config).toBe(false);
    expect('progressive' in config).toBe(false);
  });
});

describe('容器全屏能力与网页全屏入口', () => {
  const properties = [
    'exitFullscreen',
    'fullscreenEnabled',
    'webkitExitFullscreen',
    'webkitFullscreenEnabled',
  ] as const;
  let descriptors: (PropertyDescriptor | undefined)[];
  let originalDoubleClick: boolean;
  let originalWebInBody: boolean;

  const defineCapability = (name: string, value: unknown) => {
    Object.defineProperty(document, name, { configurable: true, value });
  };

  beforeEach(() => {
    descriptors = properties.map((name) =>
      Object.getOwnPropertyDescriptor(document, name),
    );
    originalDoubleClick = Artplayer.DBCLICK_FULLSCREEN;
    originalWebInBody = Artplayer.FULLSCREEN_WEB_IN_BODY;
    defineCapability('exitFullscreen', jest.fn());
    defineCapability('fullscreenEnabled', false);
    defineCapability('webkitExitFullscreen', jest.fn());
    defineCapability('webkitFullscreenEnabled', false);
    jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    document.documentElement.lang = 'zh-CN';
  });

  afterEach(() => {
    properties.forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(document, name, descriptor);
      else Reflect.deleteProperty(document, name);
    });
    Artplayer.DBCLICK_FULLSCREEN = originalDoubleClick;
    Artplayer.FULLSCREEN_WEB_IN_BODY = originalWebInBody;
    document.documentElement.lang = '';
    jest.restoreAllMocks();
  });

  it.each([false, true])(
    '容器全屏可用=%s 时配置与切换入口保持一致',
    (enabled) => {
      defineCapability('fullscreenEnabled', enabled);
      expect(supportsContainerFullscreen()).toBe(enabled);
      expect(createArtPlayerConfig()).toMatchObject({
        fullscreen: enabled,
        fullscreenWeb: enabled,
        autoOrientation: enabled,
        playsInline: true,
      });
      expect(createPlayerFullscreenControls()).toHaveLength(enabled ? 0 : 1);
      configureArtplayerStatics(Artplayer);
      expect(Artplayer.DBCLICK_FULLSCREEN).toBe(enabled);

      const nativeSetter = jest.fn();
      let nativeFullscreen = false;
      const player = {
        get fullscreen() {
          return nativeFullscreen;
        },
        set fullscreen(value: boolean) {
          nativeSetter(value);
          nativeFullscreen = value;
        },
        fullscreenWeb: false,
      };
      togglePlayerFullscreen(player);
      expect(player.fullscreen).toBe(enabled);
      expect(player.fullscreenWeb).toBe(!enabled);
      togglePlayerFullscreen(player);
      expect(player.fullscreen).toBe(false);
      expect(player.fullscreenWeb).toBe(false);
      expect(nativeSetter).toHaveBeenCalledTimes(enabled ? 2 : 0);
    },
  );

  it('按 screenfull 的前缀优先级判断，不把被禁用的标准 API 当作可用', () => {
    defineCapability('webkitFullscreenEnabled', true);
    expect(supportsContainerFullscreen()).toBe(false);
    Reflect.deleteProperty(document, 'exitFullscreen');
    expect(supportsContainerFullscreen()).toBe(true);
    expect(createArtPlayerConfig().autoOrientation).toBe(true);
    defineCapability('webkitFullscreenEnabled', false);
    expect(supportsContainerFullscreen()).toBe(false);
  });

  it.each([
    ['iPad 桌面 UA', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5],
    ['iPad 移动 UA', 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', 5],
    ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5],
  ])('%s 即使支持元素全屏也走网页全屏', (_, userAgent, maxTouchPoints) => {
    jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: maxTouchPoints,
    });
    defineCapability('fullscreenEnabled', true);
    try {
      expect(supportsContainerFullscreen()).toBe(false);
      expect(createPlayerFullscreenControls()).toHaveLength(1);
    } finally {
      Reflect.deleteProperty(navigator, 'maxTouchPoints');
    }
  });

  it('Mac 桌面无触控时保留容器全屏', () => {
    jest
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    defineCapability('fullscreenEnabled', true);
    expect(supportsContainerFullscreen()).toBe(true);
  });

  it.each([false, true])(
    '真实播放器（直播=%s）只显示一个入口并同步进入、退出与销毁',
    (isLive) => {
      configureArtplayerStatics(Artplayer);
      const container = document.createElement('div');
      document.body.appendChild(container);
      const player = new Artplayer({
        container,
        url: '',
        ...createArtPlayerConfig({ isLive }),
        controls: createPlayerFullscreenControls(),
      });
      const enterNative = jest.fn();
      Object.defineProperties(player.video, {
        webkitSupportsFullscreen: { value: true },
        webkitEnterFullscreen: { value: enterNative },
        webkitExitFullscreen: { value: jest.fn() },
      });
      player.emit('video:loadedmetadata', new Event('loadedmetadata'));
      const fullscreenEvents = jest.fn();
      player.on('fullscreenWeb', fullscreenEvents);
      const element = player.template.$player;
      const button = element.querySelector<HTMLElement>(
        '.art-control-fullscreen',
      )!;
      const [enterIcon, exitIcon] = Array.from(
        button.children,
      ) as HTMLElement[];
      try {
        expect(
          element.querySelectorAll('.art-control-fullscreen'),
        ).toHaveLength(1);
        expect(element.querySelector('.art-control-fullscreenWeb')).toBeNull();
        expect(button.getAttribute('aria-label')).toBe(
          player.i18n.get('Fullscreen'),
        );
        expect(exitIcon.style.display).toBe('none');

        button.click();
        expect(player.fullscreenWeb).toBe(true);
        expect(element).toHaveClass('art-fullscreen-web');
        expect(element.parentElement).toBe(document.body);
        expect(enterIcon.style.display).toBe('none');
        expect(exitIcon.style.display).toBe('inline-flex');
        expect(button.getAttribute('aria-label')).toBe(
          player.i18n.get('Exit Fullscreen'),
        );
        expect(fullscreenEvents).toHaveBeenLastCalledWith(true);
        expect(player.isRotate).toBe(false);

        button.click();
        expect(player.fullscreenWeb).toBe(false);
        expect(element.parentElement).toBe(container);
        expect(enterIcon.style.display).toBe('inline-flex');
        expect(fullscreenEvents).toHaveBeenLastCalledWith(false);

        togglePlayerFullscreen(player);
        // 页面退出、CloseWatcher 都直接写 fullscreenWeb，也必须同步图标。
        player.fullscreenWeb = false;
        expect(exitIcon.style.display).toBe('none');
        expect(button.getAttribute('aria-label')).toBe(
          player.i18n.get('Fullscreen'),
        );
        player.emit('dblclick', new MouseEvent('dblclick'));
        expect(player.fullscreenWeb).toBe(true);
        expect(enterNative).not.toHaveBeenCalled();
      } finally {
        destroyArtPlayer(player);
        expect(document.body.contains(element)).toBe(false);
        container.remove();
      }
    },
  );

  it('无容器全屏且提供回调时，按钮点击、双击与 toggle 转发给回调而不直接改 fullscreenWeb', () => {
    configureArtplayerStatics(Artplayer);
    const onFallbackToggle = jest.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const player = new Artplayer({
      container,
      url: '',
      ...createArtPlayerConfig(),
      controls: createPlayerFullscreenControls(onFallbackToggle),
    });
    const element = player.template.$player;
    const button = element.querySelector<HTMLElement>(
      '.art-control-fullscreen',
    )!;
    try {
      button.click();
      player.emit('dblclick', new MouseEvent('dblclick'));
      togglePlayerFullscreen(player, onFallbackToggle);
      expect(onFallbackToggle).toHaveBeenCalledTimes(3);
      expect(player.fullscreenWeb).toBe(false);

      // 支持容器全屏时忽略回退回调，仍切容器全屏
      defineCapability('fullscreenEnabled', true);
      const nativePlayer = { fullscreen: false, fullscreenWeb: false };
      togglePlayerFullscreen(nativePlayer, onFallbackToggle);
      expect(nativePlayer.fullscreen).toBe(true);
      expect(onFallbackToggle).toHaveBeenCalledTimes(3);
    } finally {
      destroyArtPlayer(player);
      container.remove();
    }
  });
});

describe('播放器显示语言', () => {
  const globals = globalThis as DisplayTextGlobals;
  beforeEach(() => {
    // Artplayer 销毁时调用 video.load()，jsdom 未实现
    jest
      .spyOn(HTMLMediaElement.prototype, 'load')
      .mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    document.documentElement.lang = '';
    delete globals.__ICETV_DISPLAY_CONVERTER__;
  });

  it.each([
    ['zh-TW', 'twp', '顯示設定'],
    ['zh-HK', 'hk', '顯示設置'],
  ] as const)(
    '%s 注册完整字典且只转换字典值',
    (language, variant, showSetting) => {
      document.documentElement.lang = language;
      globals.__ICETV_DISPLAY_CONVERTER__ = Converter({
        from: 'cn',
        to: variant,
      });
      const container = document.createElement('div');
      document.body.appendChild(container);
      const player = new Artplayer({ container, url: '', lang: 'zh-cn' });
      const zhCn = player.i18n.languages['zh-cn']!;
      try {
        for (const isLive of [false, true]) {
          const config = createArtPlayerConfig({ isLive });
          const dictionary = config.i18n?.[config.lang];
          expect(config.lang).toBe(language.toLowerCase());
          expect(Object.keys(dictionary ?? {})).toEqual(Object.keys(zhCn));
          expect(dictionary?.['Show Setting']).toBe(showSetting);
          expect(dictionary?.['Video Load Failed']).toBe(
            language === 'zh-TW' ? '載入失敗' : '加載失敗',
          );
        }
        expect(zhCn['Show Setting']).toBe('显示设置');
      } finally {
        player.destroy();
        container.remove();
      }
    },
  );

  it('简体使用内置字典，notice 只在写入时转换并恢复时长', () => {
    document.documentElement.lang = 'zh-CN';
    expect(createArtPlayerConfig()).toMatchObject({ lang: 'zh-cn' });
    expect(createArtPlayerConfig().i18n).toBeUndefined();
    document.documentElement.lang = 'zh-TW';
    globals.__ICETV_DISPLAY_CONVERTER__ = Converter({ from: 'cn', to: 'twp' });
    const constructor = Object.assign(function Player() {}, {
      NOTICE_TIME: 2000,
    });
    const player = { constructor, notice: { show: '' } };
    showTimedArtNotice(player, '设置', 4000);
    expect(player.notice.show).toBe('設定');
    expect(constructor.NOTICE_TIME).toBe(2000);
  });
});
