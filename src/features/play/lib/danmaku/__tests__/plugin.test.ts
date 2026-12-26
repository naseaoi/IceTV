import artplayerPluginDanmuku from 'artplayer-plugin-danmuku';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';

import {
  applyOffset,
  createDanmakuPlugin,
  resolveDanmakuHeatmapOption,
} from '@/features/play/lib/danmaku/plugin';
import type { DanmakuItem } from '@/features/play/lib/danmaku/types';
import { type DisplayTextGlobals } from '@/lib/display-text';

const build = (times: number[]): DanmakuItem[] =>
  times.map((time, i) => ({
    text: `d${i}`,
    time,
    mode: 0,
    color: '#FFFFFF',
  }));

describe('applyOffset', () => {
  it('零偏移时把 time 为 0 的抬到正数', () => {
    const result = applyOffset(build([0, 12]), 0);
    expect(result[0].time).toBeGreaterThan(0);
    expect(result[1].time).toBe(12);
  });

  it('负偏移压到 0 的也抬到正数', () => {
    const result = applyOffset(build([5]), -5);
    expect(result).toHaveLength(1);
    expect(result[0].time).toBeGreaterThan(0);
  });

  it('正偏移整体延后', () => {
    expect(applyOffset(build([10, 20]), 3).map((i) => i.time)).toEqual([
      13, 23,
    ]);
  });

  it('偏移后为负的丢弃', () => {
    expect(applyOffset(build([1, 30]), -10).map((i) => i.time)).toEqual([20]);
  });

  it('不改动原数组', () => {
    const items = build([0, 10]);
    applyOffset(items, 5);
    expect(items.map((i) => i.time)).toEqual([0, 10]);
  });
});

describe('resolveDanmakuHeatmapOption', () => {
  it.each([true, false])(
    '开关 %s 沿用插件补丁的固定桶数与默认纵轴',
    (enabled) => {
      expect(resolveDanmakuHeatmapOption(enabled)).toBe(enabled);
    },
  );
});

jest.mock('artplayer-plugin-danmuku', () => ({
  __esModule: true,
  default: jest.fn(),
}));

describe('弹幕显示边界', () => {
  const globals = globalThis as DisplayTextGlobals;
  afterEach(() => {
    document.documentElement.lang = '';
    delete globals.__ICETV_DISPLAY_CONVERTER__;
    jest.clearAllMocks();
  });

  it('转换队列副本并支持重复显示，加载和发送数据保留原文', async () => {
    document.documentElement.lang = 'zh-TW';
    // 非幂等转换可以发现 seek 后误把已显示文本再次转换的问题。
    globals.__ICETV_DISPLAY_CONVERTER__ = (text) => `${text}繁`;
    const items = [
      { text: '视频设置', time: 1, mode: 0 as const, color: '#FFFFFF' },
    ];
    const beforeEmit = jest.fn(async () => true);
    const loadItems = jest.fn(async () => items);
    await createDanmakuPlugin({
      loadItems,
      beforeEmit,
      opacity: 1,
      fontSize: 25,
      visible: true,
      heatmap: false,
    });
    const options = (artplayerPluginDanmuku as jest.Mock).mock.calls[0][0];
    expect(await options.danmuku()).toBe(items);
    const queued = { ...items[0] };
    expect(options.beforeVisible(queued)).toBe(true);
    expect(queued.text).toBe('视频设置繁');
    expect(options.beforeVisible(queued)).toBe(true);
    expect(queued.text).toBe('视频设置繁');
    expect(items[0].text).toBe('视频设置');
    const emitted = { text: '发送原文' };
    await options.beforeEmit(emitted);
    expect(beforeEmit).toHaveBeenCalledWith({ text: '发送原文' });
    expect(options.transformText('发送')).toBe('发送繁');
    expect(options.MARGIN.steps[3]).toEqual({
      name: '满屏繁',
      value: [10, 10],
    });
    expect(options.SPEED.steps[1]).toEqual({
      name: '较慢繁',
      value: 7.5,
      hide: true,
    });
  });

  it('简体队列文本保持不变', async () => {
    document.documentElement.lang = 'zh-CN';
    await createDanmakuPlugin({
      loadItems: async () => [],
      opacity: 1,
      fontSize: 25,
      visible: true,
      heatmap: false,
    });
    const options = (artplayerPluginDanmuku as jest.Mock).mock.calls[0][0];
    const item = { text: '视频设置' };
    expect(options.beforeVisible(item)).toBe(true);
    expect(item.text).toBe('视频设置');
  });
});

describe('已安装插件的热力图补丁', () => {
  // 执行实际安装产物，防止测试通过而 pnpm 补丁未应用。
  const source = readFileSync(
    join(
      dirname(require.resolve('artplayer-plugin-danmuku')),
      'artplayer-plugin-danmuku.mjs',
    ),
    'utf8',
  );
  const heatmap = new Function(
    `${source.slice(source.indexOf('const lib = {'), source.indexOf('const $check_off ='))}; return heatmap;`,
  )();

  afterEach(() => {
    document.body.replaceChildren();
  });

  function render(
    width: number,
    option: boolean | { sampling: number } = true,
  ) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    Object.defineProperties(container, {
      offsetWidth: { value: width, configurable: true },
      offsetHeight: { value: 28, configurable: true },
    });
    const handlers = new Map<string, () => void>();
    const art = {
      isDestroy: false,
      constructor: {
        utils: {
          query: (selector: string, root: HTMLElement) =>
            root.querySelector(selector),
        },
      },
      controls: {
        add: ({ mounted }: { mounted: (element: HTMLElement) => void }) =>
          mounted(container),
      },
      duration: 1440,
      played: 0.5,
      option: {},
      on: (event: string, handler: () => void) => handlers.set(event, handler),
    };
    const danmuku = {
      isDestroyed: false,
      queue: Array.from({ length: 144 }, (_, index) => ({
        time: index * 10 + 5,
      })),
    };
    heatmap(art, danmuku, option);
    handlers.get('ready')?.();
    return { container, art, danmuku, handlers };
  }

  it.each([360, 732, 1132, 1920])(
    '宽度 %s 保持 144 桶、相同高度并铺满两端',
    (width) => {
      const svg = render(width).container.querySelector('svg')!;
      const d = svg.querySelector('path')!.getAttribute('d')!;
      expect(svg.getAttribute('preserveAspectRatio')).toBe('none');
      expect(d.match(/C /g)).toHaveLength(144);
      const ends = [
        ...d.matchAll(/C [^C]+? ([\d.e+-]+),([\d.e+-]+)(?: z)?(?=C|$| C)/g),
      ];
      expect(ends).toHaveLength(144);
      expect(Number(ends[143][1])).toBe(width);
      // 每桶同一条评论，桶宽变化不改变纵轴映射。
      expect(Number(ends[0][2])).toBeCloseTo(28 - ((1.25 + 1) / 128) * 28);
    },
  );

  it('显式 sampling 仍覆盖默认值，零步长被限制且窄容器可以完成绘制', () => {
    expect(
      render(720, { sampling: 10 })
        .container.querySelector('path')!
        .getAttribute('d')!
        .match(/C /g),
    ).toHaveLength(72);
    expect(
      render(20, { sampling: 0 })
        .container.querySelector('path')!
        .getAttribute('d')!
        .match(/C /g),
    ).toHaveLength(20);
    expect(render(0).container.querySelector('path')).toBeNull();
  });

  it.each(['player', 'plugin', 'detached', 'zero-width', 'zero-height'])(
    '%s 状态下迟到 loaded 跳过绘制，恢复有效尺寸后可以重绘',
    (state) => {
      const { container, art, danmuku, handlers } = render(720);
      container.replaceChildren();
      if (state === 'player') art.isDestroy = true;
      if (state === 'plugin') danmuku.isDestroyed = true;
      if (state === 'detached') container.remove();
      if (state === 'zero-width')
        Object.defineProperty(container, 'offsetWidth', { value: 0 });
      if (state === 'zero-height')
        Object.defineProperty(container, 'offsetHeight', { value: 0 });
      handlers.get('artplayerPluginDanmuku:loaded')?.();
      expect(container.querySelector('svg')).toBeNull();
      if (state === 'zero-width' || state === 'zero-height') {
        Object.defineProperty(container, 'offsetWidth', { value: 720 });
        Object.defineProperty(container, 'offsetHeight', { value: 28 });
        handlers.get('resize')?.();
        const path = container.querySelector('path')!.getAttribute('d');
        expect(path).not.toMatch(/NaN|Infinity/);
      }
    },
  );

  const Danmuku = new Function(
    `${source.slice(source.indexOf('class Danmuku {'), source.indexOf('const lib = {'))}; return Danmuku;`,
  )();

  function createLoader() {
    const loader = Object.create(Danmuku.prototype);
    Object.assign(loader, {
      art: { isDestroy: false, emit: jest.fn(), off: jest.fn() },
      utils: { errorHandle: jest.fn() },
      option: {},
      reset: jest.fn(),
      stop: jest.fn(),
      worker: { terminate: jest.fn() },
      queue: [],
      timeline: [],
      $danmuku: document.createElement('div'),
      emit: jest.fn(),
    });
    return loader;
  }

  it.each(['player', 'plugin'])(
    '%s 销毁后迟到加载结果不再入队或发出 loaded',
    async (state) => {
      const loader = createLoader();
      let resolve!: (items: unknown[]) => void;
      const task = loader.load(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
      if (state === 'player') loader.art.isDestroy = true;
      else loader.destroy();
      loader.art.emit.mockClear();
      resolve([{ text: '迟到弹幕' }]);
      await task;
      expect(loader.reset).not.toHaveBeenCalled();
      expect(loader.emit).not.toHaveBeenCalled();
      expect(loader.art.emit).not.toHaveBeenCalled();
    },
  );

  it('分批入队期间销毁会停止后续入队与 loaded', async () => {
    const loader = createLoader();
    loader.emit.mockImplementationOnce(() => loader.destroy());
    await loader.load([{ text: '第一条' }, { text: '第二条' }]);
    expect(loader.emit).toHaveBeenCalledTimes(1);
    expect(loader.art.emit).not.toHaveBeenCalledWith(
      'artplayerPluginDanmuku:loaded',
      expect.anything(),
    );
  });

  it('销毁后的迟到失败静默完成，活跃实例仍正常报告加载结果', async () => {
    const loader = createLoader();
    let reject!: (error: Error) => void;
    const task = loader.load(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    loader.destroy();
    loader.art.emit.mockClear();
    reject(new Error('迟到失败'));
    await expect(task).resolves.toBe(loader);
    expect(loader.art.emit).not.toHaveBeenCalled();

    const active = createLoader();
    await active.load([]);
    expect(active.art.emit).toHaveBeenCalledWith(
      'artplayerPluginDanmuku:loaded',
      [],
    );
  });

  function createRateSync(playbackRate: number, synchronousPlayback = true) {
    const $player = document.createElement('div');
    Object.defineProperty($player, 'clientWidth', { value: 1000 });
    const instance = Object.create(Danmuku.prototype);
    Object.assign(instance, {
      art: { playbackRate, currentTime: 100 },
      generation: 0,
      update: jest.fn(),
      option: { speed: 8, synchronousPlayback },
      $player,
      $danmuku: document.createElement('div'),
      states: {
        wait: new Set(),
        ready: new Set(),
        emit: new Set(),
        stop: new Set(),
      },
    });
    // 1 倍速下每秒 110px，还剩 4 秒、尾部距左边缘 440px
    const place = (state: 'emit' | 'stop', mode = 0) => {
      const $ref = document.createElement('div');
      Object.defineProperty($ref, 'clientWidth', { value: 100 });
      const danmu = {
        mode,
        $ref,
        $state: state,
        $rate: 1,
        $speed: 110,
        $restTime: 4,
        $lastStartTime: performance.now(),
        $sync: synchronousPlayback,
        $anchor: 96,
        $life: 8,
        $width: 100,
      };
      instance.states[state].add(danmu);
      return danmu;
    };
    return { instance, place };
  }

  describe('弹幕跟随视频倍速', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('换倍速时在屏弹幕从原位按新倍速走完剩余路程，切回后还原', () => {
      const { instance, place } = createRateSync(2);
      const rolling = place('emit');
      const fixed = place('emit', 1);
      instance.syncRate();
      expect(rolling).toMatchObject({ $restTime: 2, $speed: 220, $rate: 2 });
      expect(rolling.$ref.style.transition).toContain('2s');
      expect(fixed.$restTime).toBe(2);

      instance.art.playbackRate = 1;
      instance.syncRate();
      expect(rolling).toMatchObject({ $restTime: 4, $speed: 110, $rate: 1 });
      expect(fixed.$restTime).toBe(4);
    });

    it('暂停中换倍速停在原位，恢复后才按新倍速移动', () => {
      const { instance, place } = createRateSync(2);
      const rolling = place('stop');
      instance.syncRate();
      expect(rolling.$restTime).toBe(2);
      expect(rolling.$ref.style.left).toBe('340px');
      expect(rolling.$ref.style.transform).toBe('translateX(0px)');
      expect(rolling.$ref.style.transition).toContain('0s');
    });

    it('未开启同步时在屏弹幕与新弹幕都不受倍速影响', () => {
      const { instance, place } = createRateSync(2, false);
      const rolling = place('emit');
      instance.syncRate();
      expect(rolling).toMatchObject({ $restTime: 4, $speed: 110 });
      expect(instance.speed).toBe(8);
    });

    it('暂停时剩余时长与画面位置对齐，再换倍速不跳动', () => {
      const { instance, place } = createRateSync(2);
      const rolling = place('emit');
      const fixed = place('emit', 1);
      instance.art.currentTime = 101;
      jest.advanceTimersByTime(1000);
      instance.suspend();
      jest.advanceTimersByTime(5000);
      expect(rolling.$restTime).toBe(3);
      expect(fixed.$restTime).toBe(3);
      instance.syncRate();
      expect(rolling).toMatchObject({ $restTime: 1.5, $speed: 220 });
      expect(rolling.$ref.style.left).toBe('230px');
      expect(rolling.$ref.style.transform).toBe('translateX(0px)');
    });

    it('连续播放跨过排队时限也要补扫，跳转由时间轴边界另行处理', () => {
      const { instance } = createRateSync(3);
      const danmu = { time: 99.4, $index: 0, $state: 'wait' };
      Object.assign(instance, { timeline: [danmu], timelineSorted: true });
      const scan = (from: number, to: number) => {
        instance.lastScanTime = from;
        instance.art.currentTime = to;
        return instance.readys;
      };
      expect(scan(99.2, 100)).toEqual([danmu]);
      expect(instance.lastScanTime).toBe(100);
      expect(instance.readys).toEqual([]);
      expect(scan(98, 100)).toEqual([danmu]);
      expect(scan(120, 100)).toEqual([]);
    });
  });
});
