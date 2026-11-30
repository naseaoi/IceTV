import { resolveDanmakuTop } from '@/features/play/lib/danmaku/lane';
import type { DanmakuItem } from '@/features/play/lib/danmaku/types';
import { toDisplayText } from '@/lib/display-text';
import { DANMAKU_FONT_SIZE_RANGE } from '@/lib/local-preferences';
import { USER_DANMAKU_MAX_LENGTH } from '@/lib/user-danmaku';

export interface DanmakuPluginOptions {
  loadItems: () => Promise<DanmakuItem[]>;
  opacity: number;
  fontSize: number;
  visible: boolean;
  heatmap: boolean;
  // 传入时渲染发送框，返回 true 才会在本地立即显示
  beforeEmit?: (danmu: DanmakuEmitPayload) => Promise<boolean>;
}

export interface DanmakuEmitPayload {
  text: string;
  mode?: number;
  color?: string;
  time?: number;
}

// 发送成功后输入框的锁定秒数，与服务端每分钟限额配合防连发
const EMIT_LOCK_SECONDS = 5;

// 插件会把 time=0 改写成当前播放位置
const MIN_ITEM_TIME = 0.01;
// 插件默认步长在容器宽度小于 100px 时会变成 0，导致热力图死循环。
export const DANMAKU_HEATMAP_SAMPLING_PX = 5;

export function resolveDanmakuHeatmapOption(enabled: boolean) {
  return enabled ? { sampling: DANMAKU_HEATMAP_SAMPLING_PX } : false;
}

function clampItemTime(time: number): number {
  return time > 0 ? time : MIN_ITEM_TIME;
}

// 偏移为正表示弹幕整体延后出现
export function applyOffset(
  items: DanmakuItem[],
  offsetSeconds: number,
): DanmakuItem[] {
  if (!offsetSeconds) {
    return items.map((item) =>
      item.time > 0 ? item : { ...item, time: MIN_ITEM_TIME },
    );
  }

  const shifted: DanmakuItem[] = [];
  for (const item of items) {
    const time = item.time + offsetSeconds;
    if (time < 0) continue;
    shifted.push({ ...item, time: clampItemTime(time) });
  }
  return shifted;
}

let pluginModulePromise: Promise<
  typeof import('artplayer-plugin-danmuku')
> | null = null;

export function loadDanmakuPluginModule() {
  pluginModulePromise ??= import('artplayer-plugin-danmuku').catch(
    (error: unknown) => {
      // 分块加载失败后允许下次建播放器重新导入
      pluginModulePromise = null;
      throw error;
    },
  );
  return pluginModulePromise;
}

export async function createDanmakuPlugin({
  loadItems,
  opacity,
  fontSize,
  visible,
  heatmap,
  beforeEmit,
}: DanmakuPluginOptions) {
  const { default: artplayerPluginDanmuku } = await loadDanmakuPluginModule();

  // seek 后会复用同一队列项；保留首次原文，避免二次词组转换。
  const originalTexts = new WeakMap<object, string>();
  return artplayerPluginDanmuku({
    transformText: toDisplayText,
    beforeVisible(danmu) {
      const original = originalTexts.get(danmu) ?? danmu.text;
      originalTexts.set(danmu, original);
      danmu.text = toDisplayText(original);
      return true;
    },
    MARGIN: {
      steps: [
        { name: '1/4', value: [10, '75%'] },
        { name: toDisplayText('半屏'), value: [10, '50%'] },
        { name: '3/4', value: [10, '25%'] },
        { name: toDisplayText('满屏'), value: [10, 10] },
      ],
    },
    // 滑块范围与本地偏好的存储范围一致，否则越界的选择刷新后会被改写
    FONT_SIZE: {
      min: DANMAKU_FONT_SIZE_RANGE.min,
      max: DANMAKU_FONT_SIZE_RANGE.max,
    },
    SPEED: {
      steps: [
        { name: toDisplayText('极慢'), value: 10 },
        { name: toDisplayText('较慢'), value: 7.5, hide: true },
        { name: toDisplayText('适中'), value: 5 },
        { name: toDisplayText('较快'), value: 2.5, hide: true },
        { name: toDisplayText('极快'), value: 1 },
      ],
    },
    danmuku: loadItems,
    speed: 7.5,
    margin: [10, '25%'],
    opacity,
    fontSize,
    mode: 0,
    modes: [0, 1, 2],
    antiOverlap: true,
    getDanmuTop: resolveDanmakuTop,
    synchronousPlayback: true,
    visible,
    emitter: Boolean(beforeEmit),
    ...(beforeEmit && {
      beforeEmit,
      maxLength: USER_DANMAKU_MAX_LENGTH,
      lockTime: EMIT_LOCK_SECONDS,
    }),
    heatmap: resolveDanmakuHeatmapOption(heatmap),
    theme: 'dark',
  });
}
