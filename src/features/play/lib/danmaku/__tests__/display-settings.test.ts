import type { PlayerWithPlugins } from '@/features/play/lib/danmaku/attach';
import {
  type DanmakuDisplayPluginOption,
  type DanmakuMarginStep,
  type DanmakuSpeedStep,
  applyDanmakuDisplayConfig,
  buildDanmakuFontSizeConfig,
  buildDanmakuMarginConfig,
  buildDanmakuOpacityConfig,
  buildDanmakuSpeedConfig,
  DANMAKU_CONFIG_EVENT,
  DANMAKU_PLUGIN_NAME,
  getDanmakuDisplayPlugin,
  readDanmakuDisplaySettings,
  subscribeDanmakuConfig,
  toggleDanmakuMode,
} from '@/features/play/lib/danmaku/display-settings';

const TEST_MARGIN_STEPS: DanmakuMarginStep[] = [
  { name: '1/4', value: [10, '75%'] },
  { name: '半屏', value: [10, '50%'] },
  { name: '3/4', value: [10, '25%'] },
  { name: '满屏', value: [10, 10] },
];

const TEST_SPEED_STEPS: DanmakuSpeedStep[] = [
  { name: '极慢', value: 10 },
  { name: '较慢', value: 7.5 },
  { name: '适中', value: 5 },
  { name: '较快', value: 2.5 },
  { name: '极快', value: 1 },
];

function createPluginOption(
  overrides: Partial<DanmakuDisplayPluginOption> = {},
): DanmakuDisplayPluginOption {
  return {
    modes: [0, 1, 2],
    antiOverlap: true,
    synchronousPlayback: true,
    opacity: 0.7,
    margin: [10, '25%'],
    fontSize: 18,
    speed: 7.5,
    mount: document.createElement('div'),
    OPACITY: {},
    FONT_SIZE: { min: 14, max: 40 },
    MARGIN: { steps: TEST_MARGIN_STEPS },
    SPEED: { steps: TEST_SPEED_STEPS },
    ...overrides,
  };
}

function createFakePlayer(
  initialOption: Partial<DanmakuDisplayPluginOption> = {},
  extra: { mount?: jest.Mock } = {},
) {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let option = createPluginOption(initialOption);

  const config = jest.fn((patch: Record<string, unknown>) => {
    option = { ...option, ...patch };
    for (const fn of listeners.get(DANMAKU_CONFIG_EVENT) ?? []) {
      fn(option);
    }
  });

  const player: PlayerWithPlugins & {
    emitEvent: (event: string, ...args: unknown[]) => void;
    e: typeof listeners;
  } = {
    e: listeners,
    plugins: {
      [DANMAKU_PLUGIN_NAME]: {
        get option() {
          return option;
        },
        config,
        ...(extra.mount ? { mount: extra.mount } : {}),
      },
    },
    on(event: never, handler: (...args: never[]) => unknown) {
      // 验证 Artplayer 事件方法调用时 this 绑定正确
      if (this !== player) throw new Error('on 必须绑定 player');
      const set = listeners.get(event) ?? new Set();
      set.add(handler as unknown as (...args: unknown[]) => void);
      listeners.set(event, set);
    },
    off(event: never, handler?: (...args: never[]) => unknown) {
      if (this !== player) throw new Error('off 必须绑定 player');
      if (!handler) {
        listeners.delete(event);
        return;
      }
      listeners
        .get(event)
        ?.delete(handler as unknown as (...args: unknown[]) => void);
    },
    emitEvent(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
  };

  return { player, config, listeners };
}

describe('danmaku display-settings', () => {
  it('reads plugin option values and ranges accurately', () => {
    const state = readDanmakuDisplaySettings(
      createPluginOption({
        modes: [0, 2],
        antiOverlap: false,
      }),
    );

    expect(state.modes).toEqual([0, 2]);
    expect(state.antiOverlap).toBe(false);
    expect(state.synchronousPlayback).toBe(true);
    expect(state.opacityPercent).toBe(70);
    expect(state.opacityRange).toEqual({ min: 0, max: 100 });
    expect(state.marginIndex).toBe(2);
    expect(state.marginSteps).toEqual(TEST_MARGIN_STEPS);
    expect(state.fontSize).toBe(18);
    expect(state.fontSizeRange).toEqual({ min: 14, max: 40 });
    expect(state.speedIndex).toBe(1);
    expect(state.speedSteps).toEqual(TEST_SPEED_STEPS);
  });

  it('clamps out-of-range numeric values and handles full-screen margin', () => {
    const state = readDanmakuDisplaySettings(
      createPluginOption({
        opacity: 1.5,
        fontSize: 60,
        margin: [10, 10],
        speed: 1,
      }),
    );

    expect(state.opacityPercent).toBe(100);
    expect(state.fontSize).toBe(40);
    expect(state.marginIndex).toBe(3);
    expect(state.speedIndex).toBe(4);
  });

  it('returns null when player or plugin is unavailable', () => {
    expect(getDanmakuDisplayPlugin(null)).toBeNull();
    expect(getDanmakuDisplayPlugin({})).toBeNull();
    expect(
      getDanmakuDisplayPlugin({
        plugins: { [DANMAKU_PLUGIN_NAME]: { option: {} } },
      }),
    ).toBeNull();
  });

  it('builds config patches matching plugin formats', () => {
    expect(toggleDanmakuMode([0, 1, 2], 1)).toEqual([0, 2]);
    expect(toggleDanmakuMode([0, 2], 1)).toEqual([0, 2, 1]);
    expect(buildDanmakuOpacityConfig(55)).toEqual({ opacity: 0.55 });
    expect(buildDanmakuOpacityConfig(120)).toEqual({ opacity: 1 });
    expect(buildDanmakuMarginConfig(TEST_MARGIN_STEPS[1])).toEqual({
      margin: [10, '50%'],
    });
    expect(buildDanmakuMarginConfig(TEST_MARGIN_STEPS[3])).toEqual({
      margin: [10, 10],
    });
    expect(buildDanmakuFontSizeConfig(24, { min: 14, max: 40 })).toEqual({
      fontSize: 24,
    });
    expect(buildDanmakuFontSizeConfig(10, { min: 14, max: 40 })).toEqual({
      fontSize: 14,
    });
    expect(buildDanmakuSpeedConfig(TEST_SPEED_STEPS[0])).toEqual({
      speed: 10,
    });
    expect(buildDanmakuSpeedConfig(TEST_SPEED_STEPS[4])).toEqual({
      speed: 1,
    });
  });

  it('applies config and syncs mounted plugin UI when mount target is connected', () => {
    const mountEl = document.createElement('div');
    document.body.appendChild(mountEl);
    const mount = jest.fn();

    try {
      const { player, config } = createFakePlayer(
        { mount: mountEl },
        { mount },
      );
      expect(applyDanmakuDisplayConfig(player, { modes: [0, 2] })).toBe(true);
      expect(config).toHaveBeenCalledWith({ modes: [0, 2] });
      expect(mount).toHaveBeenCalledWith(mountEl);
    } finally {
      mountEl.remove();
    }
  });

  it('skips mount sync when mount target is detached', () => {
    const detached = document.createElement('div');
    const mount = jest.fn();
    const { player, config } = createFakePlayer({ mount: detached }, { mount });

    expect(applyDanmakuDisplayConfig(player, { antiOverlap: false })).toBe(
      true,
    );
    expect(config).toHaveBeenCalledWith({ antiOverlap: false });
    expect(mount).not.toHaveBeenCalled();
  });

  it('subscribes and unsubscribes config events with player context bound', () => {
    const { player, listeners } = createFakePlayer();
    const onChange = jest.fn();

    const unsubscribe = subscribeDanmakuConfig(player, onChange);
    expect(listeners.get(DANMAKU_CONFIG_EVENT)?.size).toBe(1);

    const nextOption = createPluginOption({ opacity: 0.4, fontSize: 22 });
    player.emitEvent(DANMAKU_CONFIG_EVENT, nextOption);
    expect(onChange).toHaveBeenCalledWith(nextOption);

    unsubscribe();
    expect(listeners.get(DANMAKU_CONFIG_EVENT)?.size).toBe(0);
  });
});
