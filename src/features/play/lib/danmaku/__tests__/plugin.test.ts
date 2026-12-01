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

  function render(
    width: number,
    option: boolean | { sampling: number } = true,
  ) {
    const container = document.createElement('div');
    Object.defineProperties(container, {
      offsetWidth: { value: width },
      offsetHeight: { value: 28 },
    });
    const handlers = new Map<string, () => void>();
    const art = {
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
    heatmap(
      art,
      {
        queue: Array.from({ length: 144 }, (_, index) => ({
          time: index * 10 + 5,
        })),
      },
      option,
    );
    handlers.get('ready')?.();
    return container.querySelector('svg')!;
  }

  it.each([360, 732, 1132, 1920])(
    '宽度 %s 保持 144 桶、相同高度并铺满两端',
    (width) => {
      const svg = render(width);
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
        .querySelector('path')!
        .getAttribute('d')!
        .match(/C /g),
    ).toHaveLength(72);
    expect(
      render(20, { sampling: 0 })
        .querySelector('path')!
        .getAttribute('d')!
        .match(/C /g),
    ).toHaveLength(20);
    expect(render(0).querySelector('path')).not.toBeNull();
  });
});
