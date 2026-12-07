import type { PlayerWithPlugins } from '@/features/play/lib/danmaku/attach';

export const DANMAKU_PLUGIN_NAME = 'artplayerPluginDanmuku';
export const DANMAKU_CONFIG_EVENT = 'artplayerPluginDanmuku:config';

export type DanmakuMode = 0 | 1 | 2;

export const DANMAKU_MODE_OPTIONS: readonly {
  mode: DanmakuMode;
  label: string;
}[] = [
  { mode: 0, label: '滚动' },
  { mode: 1, label: '顶部' },
  { mode: 2, label: '底部' },
];

export type DanmakuMarginValue = [number | string, number | string];

export interface DanmakuMarginStep {
  name: string;
  value: DanmakuMarginValue;
}

export interface DanmakuSpeedStep {
  name: string;
  value: number;
}

export interface DanmakuNumericRange {
  min: number;
  max: number;
}

export interface DanmakuDisplayPluginOption {
  modes: number[];
  antiOverlap: boolean;
  synchronousPlayback: boolean;
  opacity: number;
  margin: DanmakuMarginValue;
  fontSize: number;
  speed: number;
  mount: HTMLElement;
  OPACITY?: Partial<DanmakuNumericRange>;
  FONT_SIZE: DanmakuNumericRange;
  MARGIN: { steps: DanmakuMarginStep[] };
  SPEED: { steps: DanmakuSpeedStep[] };
}

export interface DanmakuDisplayPluginApi {
  option: DanmakuDisplayPluginOption;
  config: (option: Record<string, unknown>) => unknown;
  mount?: (target: HTMLElement) => unknown;
}

export interface DanmakuDisplaySettingsState {
  modes: number[];
  antiOverlap: boolean;
  synchronousPlayback: boolean;
  opacityPercent: number;
  opacityRange: DanmakuNumericRange;
  marginIndex: number;
  marginSteps: readonly DanmakuMarginStep[];
  fontSize: number;
  fontSizeRange: DanmakuNumericRange;
  speedIndex: number;
  speedSteps: readonly DanmakuSpeedStep[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function getDanmakuDisplayPlugin(
  player: PlayerWithPlugins | null | undefined,
): DanmakuDisplayPluginApi | null {
  const candidate = player?.plugins?.[DANMAKU_PLUGIN_NAME];
  if (!candidate || typeof candidate !== 'object') return null;

  const api = candidate as Partial<DanmakuDisplayPluginApi>;
  if (
    typeof api.config !== 'function' ||
    !api.option ||
    typeof api.option !== 'object'
  ) {
    return null;
  }
  return api as DanmakuDisplayPluginApi;
}

export function readDanmakuDisplaySettings(
  option: DanmakuDisplayPluginOption,
): DanmakuDisplaySettingsState {
  const opacityRange = { min: 0, max: 100, ...option.OPACITY };
  const fontSizeRange = option.FONT_SIZE;
  const marginSteps = option.MARGIN.steps;
  const speedSteps = option.SPEED.steps;

  return {
    modes: [...option.modes],
    antiOverlap: option.antiOverlap,
    synchronousPlayback: option.synchronousPlayback,
    opacityPercent: clamp(
      Math.round(option.opacity * 100),
      opacityRange.min,
      opacityRange.max,
    ),
    opacityRange,
    marginIndex: marginSteps.findIndex(
      (step) =>
        step.value[0] === option.margin[0] &&
        step.value[1] === option.margin[1],
    ),
    marginSteps,
    fontSize: clamp(
      Math.round(option.fontSize),
      fontSizeRange.min,
      fontSizeRange.max,
    ),
    fontSizeRange,
    speedIndex: speedSteps.findIndex((step) => step.value === option.speed),
    speedSteps,
  };
}

export function readDanmakuDisplaySettingsFromPlayer(
  player: PlayerWithPlugins | null | undefined,
): DanmakuDisplaySettingsState | null {
  const api = getDanmakuDisplayPlugin(player);
  return api ? readDanmakuDisplaySettings(api.option) : null;
}

export function toggleDanmakuMode(
  modes: readonly number[],
  mode: DanmakuMode,
): number[] {
  return modes.includes(mode)
    ? modes.filter((item) => item !== mode)
    : [...modes, mode];
}

export function buildDanmakuOpacityConfig(
  percent: number,
  range: DanmakuNumericRange = { min: 0, max: 100 },
): { opacity: number } {
  return { opacity: clamp(Math.round(percent), range.min, range.max) / 100 };
}

export function buildDanmakuMarginConfig(step: DanmakuMarginStep): {
  margin: DanmakuMarginValue;
} {
  return { margin: [step.value[0], step.value[1]] };
}

export function buildDanmakuFontSizeConfig(
  fontSize: number,
  range: DanmakuNumericRange,
): { fontSize: number } {
  return { fontSize: clamp(Math.round(fontSize), range.min, range.max) };
}

export function buildDanmakuSpeedConfig(step: DanmakuSpeedStep): {
  speed: number;
} {
  return { speed: step.value };
}

// 插件按类型屏蔽靠 Setting.reset() 写入的 $player.dataset.danmukuMode* 生效，
// config() 本身不刷新 Setting 的滑块和 dataset；借助已暴露的 mount(option.mount) 同步。
function syncDanmakuPluginUi(api: DanmakuDisplayPluginApi): void {
  if (typeof api.mount !== 'function') return;
  const mount = api.option.mount;
  if (mount?.isConnected) {
    api.mount(mount);
  }
}

export function applyDanmakuDisplayConfig(
  player: PlayerWithPlugins | null | undefined,
  patch: Record<string, unknown>,
): boolean {
  const api = getDanmakuDisplayPlugin(player);
  if (!api) return false;
  api.config(patch);
  syncDanmakuPluginUi(api);
  return true;
}

export function subscribeDanmakuConfig(
  player: PlayerWithPlugins | null | undefined,
  onChange: (option: DanmakuDisplayPluginOption) => void,
): () => void {
  if (!player || typeof player.on !== 'function') {
    return () => undefined;
  }
  const on = player.on.bind(player) as unknown as (
    event: string,
    handler: (option: DanmakuDisplayPluginOption) => void,
  ) => unknown;
  const off =
    typeof player.off === 'function'
      ? (player.off.bind(player) as unknown as (
          event: string,
          handler: (option: DanmakuDisplayPluginOption) => void,
        ) => unknown)
      : null;

  on(DANMAKU_CONFIG_EVENT, onChange);
  return () => {
    off?.(DANMAKU_CONFIG_EVENT, onChange);
  };
}
