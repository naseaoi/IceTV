import {
  applyDanmakuHeatmapVisibility,
  bindDanmakuLoaded,
  bindDanmakuSettingPersistence,
  ensureDanmakuLoaded,
  markDanmakuContextAttached,
  reloadDanmaku,
} from '@/features/play/lib/danmaku/attach';
import { warmupDanmakuData } from '@/features/play/lib/danmaku/navigation-warmup';
import {
  type DanmakuLoadContext,
  loadDanmakuForEpisode,
} from '@/features/play/lib/danmaku/resolve';
import {
  DANMAKU_DEFAULT_FONT_SIZE,
  DANMAKU_DEFAULT_OPACITY,
  DANMAKU_OPACITY_STORAGE_KEY,
  readDanmakuFontSize,
  readDanmakuHeatmapEnabled,
  writeDanmakuHeatmapEnabled,
} from '@/lib/local-preferences';

jest.mock('@/features/play/lib/danmaku/navigation-warmup', () => ({
  warmupDanmakuData: jest.fn(),
}));

jest.mock('@/features/play/lib/danmaku/resolve', () => ({
  loadDanmakuForEpisode: jest.fn(),
}));

const mockLoadDanmakuForEpisode = loadDanmakuForEpisode as jest.MockedFunction<
  typeof loadDanmakuForEpisode
>;

type Handler = (...args: never[]) => unknown;

function createPlayerWithHandlers() {
  const handlers = new Map<string, Handler>();
  const player = {
    controls: { heatmap: document.createElement('div') },
    emit: jest.fn(),
    on(event: never, handler: Handler) {
      const previous = handlers.get(String(event));
      handlers.set(String(event), (...args) => {
        previous?.(...args);
        return handler(...args);
      });
    },
  };
  return { player, handlers };
}

describe('bindDanmakuSettingPersistence', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it.each([17, 36, 45])(
    '实际字号为 %s 时仍保存配置事件中的基准字号',
    (renderedFontSize) => {
      const { player, handlers } = createPlayerWithHandlers();
      const option = { fontSize: 30 };
      const api = { option, fontSize: renderedFontSize };
      bindDanmakuSettingPersistence(
        { ...player, plugins: { artplayerPluginDanmuku: api } },
        { enabledRef: { current: true } },
      );
      const onConfig = handlers.get(
        'artplayerPluginDanmuku:config',
      ) as unknown as (option: { fontSize: number | string }) => void;

      onConfig(option);
      expect(readDanmakuFontSize()).toBe(30);
      onConfig({ fontSize: '5%' });
      expect(readDanmakuFontSize()).toBe(30);
    },
  );

  it('其他配置项变化时不把默认字号与透明度写入本地', () => {
    const { player, handlers } = createPlayerWithHandlers();
    bindDanmakuSettingPersistence(player, { enabledRef: { current: true } });
    const onConfig = handlers.get(
      'artplayerPluginDanmuku:config',
    ) as unknown as (option: { fontSize: number; opacity: number }) => void;

    onConfig({
      fontSize: DANMAKU_DEFAULT_FONT_SIZE,
      opacity: DANMAKU_DEFAULT_OPACITY,
    });
    expect(window.localStorage.length).toBe(0);

    onConfig({ fontSize: 20, opacity: DANMAKU_DEFAULT_OPACITY });
    expect(readDanmakuFontSize()).toBe(20);
    expect(window.localStorage.getItem(DANMAKU_OPACITY_STORAGE_KEY)).toBeNull();
  });

  it('从关闭切换到开启时持久化并触发一次重载', () => {
    const reload = jest.fn();
    const onEnabledChange = jest.fn();
    const enabledRef = { current: false };
    const { player, handlers } = createPlayerWithHandlers();

    bindDanmakuSettingPersistence(player, {
      enabledRef,
      onEnabledChange,
      onEnable: reload,
    });

    void handlers.get('artplayerPluginDanmuku:show')?.();
    expect(enabledRef.current).toBe(true);
    expect(onEnabledChange).toHaveBeenCalledWith(true);
    expect(reload).toHaveBeenCalledTimes(1);

    void handlers.get('artplayerPluginDanmuku:show')?.();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('关闭时立即持久化关闭状态', () => {
    const enabledRef = { current: true };
    const onEnabledChange = jest.fn();
    const { player, handlers } = createPlayerWithHandlers();

    bindDanmakuSettingPersistence(player, { enabledRef, onEnabledChange });
    void handlers.get('artplayerPluginDanmuku:hide')?.();

    expect(enabledRef.current).toBe(false);
    expect(onEnabledChange).toHaveBeenCalledWith(false);
  });

  it.each([true, false])(
    '弹幕开关联动热力图并保留热力图偏好 %s',
    (heatmapEnabled) => {
      writeDanmakuHeatmapEnabled(heatmapEnabled);
      const enabledRef = { current: true };
      const { player, handlers } = createPlayerWithHandlers();

      bindDanmakuSettingPersistence(player, { enabledRef });
      expect(player.controls.heatmap.style.visibility).toBe(
        heatmapEnabled ? '' : 'hidden',
      );

      void handlers.get('artplayerPluginDanmuku:hide')?.();
      expect(player.controls.heatmap.style.visibility).toBe('hidden');
      expect(readDanmakuHeatmapEnabled()).toBe(heatmapEnabled);

      void handlers.get('artplayerPluginDanmuku:show')?.();
      expect(player.controls.heatmap.style.visibility).toBe(
        heatmapEnabled ? '' : 'hidden',
      );
      expect(readDanmakuHeatmapEnabled()).toBe(heatmapEnabled);
    },
  );

  it.each(['ready', 'artplayerPluginDanmuku:loaded'])(
    '%s 时按最新的弹幕状态与热力图偏好同步显隐',
    (event) => {
      const enabledRef = { current: false };
      const { player, handlers } = createPlayerWithHandlers();

      bindDanmakuSettingPersistence(player, { enabledRef });
      expect(player.controls.heatmap.style.visibility).toBe('hidden');

      player.controls.heatmap = document.createElement('div');
      void handlers.get(event)?.();
      expect(player.controls.heatmap.style.visibility).toBe('hidden');

      enabledRef.current = true;
      void handlers.get(event)?.();
      expect(player.controls.heatmap.style.visibility).toBe('');

      writeDanmakuHeatmapEnabled(false);
      void handlers.get(event)?.();
      expect(player.controls.heatmap.style.visibility).toBe('hidden');
    },
  );
});

describe('弹幕开关意图预热', () => {
  const context: DanmakuLoadContext = {
    source: 'source',
    videoId: 'video',
    episodeIndex: 0,
    matchEpisodeIndex: 0,
    searchTitle: '测试作品',
    searchYear: '2026',
  };

  function setup(enabled = false) {
    const { player: base, handlers } = createPlayerWithHandlers();
    const root = document.createElement('div');
    root.innerHTML = '<div class="apd-toggle"></div>';
    const toggle = root.firstElementChild as HTMLElement;
    const player = { ...base, template: { $player: root } };
    const enabledRef = { current: enabled };
    markDanmakuContextAttached(player, context, enabled);
    bindDanmakuSettingPersistence(player, { enabledRef });
    return { player, handlers, root, toggle, enabledRef };
  }

  function intent(toggle: HTMLElement, type: string, pointerType = 'mouse') {
    toggle.dispatchEvent(Object.assign(new Event(type), { pointerType }));
  }

  beforeEach(() => {
    jest.mocked(warmupDanmakuData).mockClear();
  });

  it.each(['pointerenter', 'pointerdown'])(
    '关闭时 %s 预热当前集，打开后相同意图跳过预热',
    (event) => {
      const { toggle, handlers } = setup();
      expect(warmupDanmakuData).not.toHaveBeenCalled();
      intent(toggle, event);
      expect(warmupDanmakuData).toHaveBeenCalledWith(context);

      void handlers.get('artplayerPluginDanmuku:show')?.();
      intent(toggle, event);
      expect(warmupDanmakuData).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['touch', 'pen'])('%s 悬停跳过预热，按下仍预热', (pointerType) => {
    const { toggle } = setup();
    intent(toggle, 'pointerenter', pointerType);
    expect(warmupDanmakuData).not.toHaveBeenCalled();
    intent(toggle, 'pointerdown', pointerType);
    expect(warmupDanmakuData).toHaveBeenCalledWith(context);
  });

  it('换集重载后意图读取新上下文', async () => {
    const { player, toggle, enabledRef } = setup();
    const api = { load: jest.fn(), reset: jest.fn(), option: {} };
    Object.assign(player, { plugins: { artplayerPluginDanmuku: api } });
    const nextContext = { ...context, episodeIndex: 1 };
    await reloadDanmaku(player, nextContext, enabledRef);

    intent(toggle, 'pointerdown');
    expect(warmupDanmakuData).toHaveBeenCalledWith(nextContext);
  });

  it('插件销毁解绑旧按钮，重建装载后重新绑定且不重复监听', () => {
    const { root, toggle, handlers } = setup();
    void handlers.get('artplayerPluginDanmuku:destroy')?.();
    intent(toggle, 'pointerdown');
    expect(warmupDanmakuData).not.toHaveBeenCalled();

    root.innerHTML = '<div class="apd-toggle"></div>';
    const nextToggle = root.firstElementChild as HTMLElement;
    void handlers.get('artplayerPluginDanmuku:loaded')?.();
    void handlers.get('ready')?.();
    intent(nextToggle, 'pointerdown');
    expect(warmupDanmakuData).toHaveBeenCalledTimes(1);
  });

  it('播放器销毁后停止监听，新播放器独立绑定', () => {
    const { toggle, handlers } = setup();
    void handlers.get('destroy')?.();
    void handlers.get('artplayerPluginDanmuku:loaded')?.();
    intent(toggle, 'pointerdown');
    expect(warmupDanmakuData).not.toHaveBeenCalled();

    const next = setup();
    intent(next.toggle, 'pointerdown');
    expect(warmupDanmakuData).toHaveBeenCalledTimes(1);
  });
});

describe('applyDanmakuHeatmapVisibility', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it.each([
    { danmakuEnabled: true, heatmapEnabled: true, visibility: '' },
    { danmakuEnabled: false, heatmapEnabled: true, visibility: 'hidden' },
    { danmakuEnabled: true, heatmapEnabled: false, visibility: 'hidden' },
    { danmakuEnabled: false, heatmapEnabled: false, visibility: 'hidden' },
  ])(
    '弹幕 $danmakuEnabled、热力图 $heatmapEnabled 时显隐正确',
    ({ danmakuEnabled, heatmapEnabled, visibility }) => {
      const { player } = createPlayerWithHandlers();

      applyDanmakuHeatmapVisibility(player, danmakuEnabled, heatmapEnabled);

      expect(player.controls.heatmap.style.visibility).toBe(visibility);
      expect(player.controls.heatmap.style.display).toBe('');
    },
  );

  it('隐藏时保留容器尺寸，重新开启时恢复可见', () => {
    const heatmap = document.createElement('div');
    heatmap.style.display = 'none';
    const player = { controls: { heatmap }, emit: jest.fn() };

    applyDanmakuHeatmapVisibility(player, false);
    expect(heatmap.style.display).toBe('');
    expect(heatmap.style.visibility).toBe('hidden');
    expect(player.emit).toHaveBeenLastCalledWith(
      'artplayerPluginDanmuku:points',
    );

    applyDanmakuHeatmapVisibility(player, true);
    expect(heatmap.style.visibility).toBe('');
    expect(player.emit).toHaveBeenLastCalledWith(
      'artplayerPluginDanmuku:points',
    );
    expect(player.emit).toHaveBeenCalledTimes(2);
  });

  it('显隐状态未变化时不重复计算热力图', () => {
    const { player } = createPlayerWithHandlers();

    applyDanmakuHeatmapVisibility(player, true, true);
    applyDanmakuHeatmapVisibility(player, true, true);

    expect(player.emit).not.toHaveBeenCalled();
  });
});

describe('bindDanmakuLoaded', () => {
  it('回传插件实际装载的队列数量', () => {
    const { player, handlers } = createPlayerWithHandlers();
    const onLoaded = jest.fn();

    bindDanmakuLoaded(player, onLoaded);
    (
      handlers.get('artplayerPluginDanmuku:loaded') as unknown as (
        items: unknown,
      ) => void
    )?.([{ text: 'a' }, { text: 'b' }]);

    expect(onLoaded).toHaveBeenCalledWith(2);
  });

  it('插件未提供队列时按零条处理', () => {
    const { player, handlers } = createPlayerWithHandlers();
    const onLoaded = jest.fn();

    bindDanmakuLoaded(player, onLoaded);
    (
      handlers.get('artplayerPluginDanmuku:loaded') as unknown as (
        items: unknown,
      ) => void
    )?.(undefined);

    expect(onLoaded).toHaveBeenCalledWith(0);
  });
});

const loadContext: DanmakuLoadContext = {
  source: 'source-a',
  videoId: 'video-a',
  episodeIndex: 0,
  matchEpisodeIndex: 0,
  searchTitle: '测试视频',
  searchYear: '2026',
};

function createDanmakuPlayer() {
  const option = {} as { danmuku?: unknown };
  const api = {
    load: jest.fn(async () => {
      const loader = option.danmuku;
      if (typeof loader === 'function') {
        await (loader as () => Promise<unknown>)();
      }
    }),
    reset: jest.fn(),
    option,
  };
  return {
    api,
    player: {
      plugins: { artplayerPluginDanmuku: api },
      template: { $danmuku: document.createElement('div') },
    },
  };
}

describe('reloadDanmaku', () => {
  beforeEach(() => {
    mockLoadDanmakuForEpisode.mockReset().mockResolvedValue([]);
  });

  it('同一播放器与上下文已挂载时不重复加载', async () => {
    const { player, api } = createDanmakuPlayer();
    markDanmakuContextAttached(player, loadContext);

    await reloadDanmaku(player, loadContext, { current: true });

    expect(api.load).not.toHaveBeenCalled();
  });

  it('已加载后关闭再开启时直接显示现有队列', async () => {
    const { player, api } = createDanmakuPlayer();
    const enabledRef = { current: true };
    markDanmakuContextAttached(player, loadContext, true);

    await ensureDanmakuLoaded(player, loadContext, enabledRef);

    expect(api.load).not.toHaveBeenCalled();
    expect(mockLoadDanmakuForEpisode).not.toHaveBeenCalled();
  });

  it('初始关闭后首次开启时恰好补载一次且复用数据缓存', async () => {
    const { player, api } = createDanmakuPlayer();
    const enabledRef = { current: false };
    markDanmakuContextAttached(player, loadContext, false);
    enabledRef.current = true;

    await ensureDanmakuLoaded(player, loadContext, enabledRef);
    await ensureDanmakuLoaded(player, loadContext, enabledRef);

    expect(api.load).toHaveBeenCalledTimes(1);
    expect(mockLoadDanmakuForEpisode).toHaveBeenCalledTimes(1);
    expect(mockLoadDanmakuForEpisode.mock.calls[0][1]()).toBe(true);
    expect(mockLoadDanmakuForEpisode).toHaveBeenCalledWith(
      loadContext,
      expect.any(Function),
      {
        forceRefresh: false,
        isCurrent: expect.any(Function),
        onError: expect.any(Function),
      },
    );
  });

  it('关闭期间切集会清空旧队列，重新开启后只补载新集', async () => {
    const { player, api } = createDanmakuPlayer();
    const enabledRef = { current: false };
    const nextContext = { ...loadContext, episodeIndex: 1 };
    markDanmakuContextAttached(player, loadContext, true);

    await reloadDanmaku(player, nextContext, enabledRef);
    enabledRef.current = true;
    await ensureDanmakuLoaded(player, nextContext, enabledRef);

    expect(api.load).toHaveBeenCalledTimes(2);
    expect(mockLoadDanmakuForEpisode).toHaveBeenCalledTimes(2);
    expect(mockLoadDanmakuForEpisode.mock.calls[0][1]()).toBe(false);
    expect(player.template.$danmuku.dataset.reloading).toBeUndefined();
    expect(mockLoadDanmakuForEpisode.mock.calls[1][1]()).toBe(true);
    expect(mockLoadDanmakuForEpisode.mock.calls[1][0]).toEqual(nextContext);
    expect(mockLoadDanmakuForEpisode.mock.calls[1][2]).toEqual({
      forceRefresh: false,
      isCurrent: expect.any(Function),
      onError: expect.any(Function),
    });
    expect(api.reset).toHaveBeenCalledTimes(2);
  });

  it('手动更换弹幕源时同时强制插件和数据刷新', async () => {
    const { player, api } = createDanmakuPlayer();
    const enabledRef = { current: true };
    markDanmakuContextAttached(player, loadContext, true);

    await reloadDanmaku(player, loadContext, enabledRef, {
      forcePluginReload: true,
      refreshData: true,
    });

    expect(api.load).toHaveBeenCalledTimes(1);
    expect(api.reset).toHaveBeenCalledTimes(1);
    expect(mockLoadDanmakuForEpisode).toHaveBeenCalledWith(
      loadContext,
      expect.any(Function),
      {
        forceRefresh: true,
        isCurrent: expect.any(Function),
        onError: expect.any(Function),
      },
    );
  });

  it('加载新集弹幕前隐藏旧弹幕层，加载完成后恢复', async () => {
    const { player, api } = createDanmakuPlayer();
    const enabledRef = { current: true };
    markDanmakuContextAttached(player, loadContext, true);
    delete player.template.$danmuku.dataset.reloading;
    mockLoadDanmakuForEpisode.mockImplementation(async () => {
      expect(player.template.$danmuku.dataset.reloading).toBe('true');
      return [];
    });

    await reloadDanmaku(
      player,
      { ...loadContext, episodeIndex: 1 },
      enabledRef,
    );

    expect(api.reset).toHaveBeenCalled();
    expect(player.template.$danmuku.dataset.reloading).toBeUndefined();
  });

  it('连续手动重载不复用旧任务并按顺序完成', async () => {
    const { player, api } = createDanmakuPlayer();
    const enabledRef = { current: true };
    let finishFirst: (() => void) | undefined;
    const firstLoadGate = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    let loadCount = 0;
    api.load.mockImplementation(async () => {
      const loader = api.option.danmuku;
      if (typeof loader === 'function') {
        await (loader as () => Promise<unknown>)();
      }
      loadCount += 1;
      if (loadCount === 1) await firstLoadGate;
    });
    markDanmakuContextAttached(player, loadContext, true);

    const first = reloadDanmaku(player, loadContext, enabledRef, {
      forcePluginReload: true,
      refreshData: true,
    });
    await Promise.resolve();
    const second = reloadDanmaku(player, loadContext, enabledRef, {
      forcePluginReload: true,
      refreshData: true,
    });
    await Promise.resolve();

    expect(api.load).toHaveBeenCalledTimes(1);
    finishFirst?.();
    await Promise.all([first, second]);
    expect(api.load).toHaveBeenCalledTimes(2);
    expect(api.reset).toHaveBeenCalledTimes(3);
    expect(mockLoadDanmakuForEpisode).toHaveBeenCalledTimes(2);
  });

  it('快速重复开启时共用同一个插件加载任务', async () => {
    const { player, api } = createDanmakuPlayer();
    const enabledRef = { current: true };
    let finishLoad: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      finishLoad = resolve;
    });
    api.load.mockImplementationOnce(async () => {
      const loader = api.option.danmuku;
      if (typeof loader === 'function') {
        await (loader as () => Promise<unknown>)();
      }
      await gate;
    });
    markDanmakuContextAttached(player, loadContext, false);

    const first = ensureDanmakuLoaded(player, loadContext, enabledRef);
    const second = ensureDanmakuLoaded(player, loadContext, enabledRef);
    await Promise.resolve();

    expect(api.load).toHaveBeenCalledTimes(1);
    expect(mockLoadDanmakuForEpisode).toHaveBeenCalledTimes(1);
    finishLoad?.();
    await Promise.all([first, second]);
  });

  it('连续换集时串行加载且跳过尚未执行的过期上下文', async () => {
    const { player, api } = createDanmakuPlayer();
    const enabledRef = { current: true };
    const secondContext = { ...loadContext, episodeIndex: 1 };
    const latestContext = { ...loadContext, episodeIndex: 2 };
    markDanmakuContextAttached(player, loadContext, true);

    const secondLoad = reloadDanmaku(player, secondContext, enabledRef);
    const latestLoad = reloadDanmaku(player, latestContext, enabledRef);
    await Promise.all([secondLoad, latestLoad]);

    expect(api.load).toHaveBeenCalledTimes(1);
    expect(mockLoadDanmakuForEpisode).toHaveBeenCalledTimes(1);
    expect(mockLoadDanmakuForEpisode.mock.calls[0][0]).toEqual(latestContext);
  });
});
