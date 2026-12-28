import {
  type DanmakuLoadResult,
  beginDanmakuLoadNotice,
  clearDanmakuLoadNotice,
} from '@/features/play/lib/danmaku/load-notice';
import { warmupDanmakuData } from '@/features/play/lib/danmaku/navigation-warmup';
import {
  type DanmakuEmitPayload,
  createDanmakuPlugin,
  loadDanmakuPluginModule,
} from '@/features/play/lib/danmaku/plugin';
import {
  type DanmakuEnabledReader,
  type DanmakuLoadContext,
  type DanmakuLoadOptions,
  type UserDanmakuTarget,
  loadDanmakuForEpisode,
} from '@/features/play/lib/danmaku/resolve';
import { bindDanmakuTouchPanels } from '@/features/play/lib/danmaku/touch-panels';
import {
  type DanmakuItem,
  type DanmakuReloadResult,
  DanmakuRateLimitError,
} from '@/features/play/lib/danmaku/types';
import { sendUserDanmaku } from '@/features/play/lib/danmaku/user-client';
import { toDisplayText } from '@/lib/display-text';
import {
  readDanmakuFontSize,
  readDanmakuHeatmapEnabled,
  readDanmakuOpacity,
  writeDanmakuFontSize,
  writeDanmakuOpacity,
} from '@/lib/local-preferences';
import { getRuntimeConfig } from '@/lib/runtime-config';
import { showToast } from '@/lib/toast';
import {
  normalizeUserDanmakuColor,
  normalizeUserDanmakuMode,
  normalizeUserDanmakuText,
  USER_DANMAKU_DEFAULT_COLOR,
  USER_DANMAKU_MAX_LENGTH,
} from '@/lib/user-danmaku';
import { getErrorMessage } from '@/lib/user-facing-error';

const PLUGIN_NAME = 'artplayerPluginDanmuku';

type DanmakuLoadStatus = 'unloaded' | 'scheduled' | 'loading' | 'loaded';

interface AttachedDanmakuContext {
  context: DanmakuLoadContext;
  contextKey: string;
  refreshData: boolean;
  status: DanmakuLoadStatus;
  task?: Promise<void>;
  failed?: boolean;
  retryAfterSeconds?: number;
  loadEnabled?: boolean;
  reportResult?: (result: DanmakuLoadResult) => void;
  result?: DanmakuReloadResult;
  finishInitialLoad?: () => void;
}

const attachedDanmakuContexts = new WeakMap<object, AttachedDanmakuContext>();
const danmakuReloadChains = new WeakMap<object, Promise<void>>();
const activeDanmakuContexts = new WeakMap<object, AttachedDanmakuContext>();

// 发送框挂在插件上、早于播放器创建，加载完成后再回填当前集的发送目标
interface UserDanmakuSendState {
  player: PlayerWithPlugins | null;
  target: UserDanmakuTarget | null;
  beforeEmit?: (danmu: DanmakuEmitPayload) => Promise<boolean>;
}

const userDanmakuSendStates = new WeakMap<object, UserDanmakuSendState>();

type DanmakuPluginApi = {
  load: (danmuku?: () => Promise<DanmakuItem[]>) => Promise<unknown>;
  reset: () => unknown;
  hide: () => unknown;
  show: () => unknown;
  emit?: (
    danmu: DanmakuEmitPayload & { border?: boolean },
    options?: { priority?: boolean },
  ) => Promise<unknown>;
  option?: {
    danmuku?: unknown;
    mode?: number;
    color?: string;
    beforeEmit?: (danmu: DanmakuEmitPayload) => Promise<boolean>;
  };
};

type DanmakuConfigEvent = {
  opacity?: unknown;
  fontSize?: unknown;
  visible?: unknown;
};

export type PlayerWithPlugins = {
  constructor?: Function & { NOTICE_TIME?: number };
  currentTime?: number;
  notice?: { get show(): boolean | string; set show(message: string) };
  template?: {
    $player?: HTMLElement;
    $noticeInner?: HTMLElement;
    $danmuku?: HTMLElement;
  };
  plugins?: Record<string, unknown>;
  controls?: Record<string, HTMLElement | undefined>;
  on?: (event: never, handler: (...args: never[]) => unknown) => unknown;
  off?: (event: never, handler?: (...args: never[]) => unknown) => unknown;
};

type DanmakuEventBinder = (
  event: string,
  handler: (payload: DanmakuConfigEvent) => void,
) => unknown;

export type DanmakuEnabledRef = { current: boolean };

export interface ReloadDanmakuOptions {
  forcePluginReload?: boolean;
  refreshData?: boolean;
}

export interface DanmakuSettingPersistenceOptions {
  enabledRef: DanmakuEnabledRef;
  onEnabledChange?: (enabled: boolean) => void;
  onEnable?: () => void;
}

// Artplayer 的 on 依赖 this.e，摘出方法再调用会抛错，必须绑回播放器
function bindPlayerEvent(player: PlayerWithPlugins): DanmakuEventBinder | null {
  if (typeof player.on !== 'function') return null;
  return player.on.bind(player) as unknown as DanmakuEventBinder;
}

export function isDanmakuFeatureEnabled(): boolean {
  return getRuntimeConfig()?.ENABLE_DANMAKU === true;
}

// 建播放器前必须等插件就绪，提前与播放器模块并行导入，避免它串行挡在首个清单请求之前
export function preloadDanmakuPluginIfEnabled(): void {
  if (!isDanmakuFeatureEnabled()) return;
  loadDanmakuPluginModule().catch(() => undefined);
}

function isUserDanmakuFeatureEnabled(): boolean {
  return getRuntimeConfig()?.ENABLE_USER_DANMAKU === true;
}

function showPlayerNotice(player: PlayerWithPlugins | null, message: string) {
  if (player?.notice) player.notice.show = toDisplayText(message);
}

function buildUserDanmakuEmitter(
  state: UserDanmakuSendState,
  enabledRef: DanmakuEnabledRef,
): (danmu: DanmakuEmitPayload) => Promise<boolean> {
  return async (danmu) => {
    const { player, target } = state;
    if (!enabledRef.current) {
      showPlayerNotice(player, '请先打开弹幕');
      return false;
    }
    if (!player || !target) {
      showPlayerNotice(player, '弹幕加载中，请稍后再发');
      return false;
    }
    const text = normalizeUserDanmakuText(danmu.text);
    if (!text) {
      showPlayerNotice(player, `弹幕最多 ${USER_DANMAKU_MAX_LENGTH} 字`);
      return false;
    }
    try {
      await sendUserDanmaku({
        key: target.key,
        title: target.title,
        year: target.year,
        time: Math.max(0, (danmu.time ?? 0) - target.offset),
        text,
        mode: normalizeUserDanmakuMode(danmu.mode),
        color: normalizeUserDanmakuColor(danmu.color),
      });
    } catch (error) {
      showPlayerNotice(player, getErrorMessage(error, '发送失败，请重试'));
      return false;
    }
    // 请求期间已切到别的集时只保存不回显
    return state.target === target;
  };
}

// 发送成功即结束输入，控制栏恢复正常自动收起；失败保留焦点便于修改重发。
function releaseDanmakuInputFocus(player: PlayerWithPlugins | null): void {
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    active.classList.contains('apd-input') &&
    player?.template?.$player?.contains(active)
  ) {
    active.blur();
  }
}

export async function emitUserDanmaku(
  player: PlayerWithPlugins | null,
  rawText: string,
): Promise<boolean> {
  const text = rawText.trim();
  if (!text || !player) return false;
  const api = getDanmakuPluginApi(player);
  const beforeEmit =
    userDanmakuSendStates.get(player)?.beforeEmit ?? api?.option?.beforeEmit;
  if (!api || typeof beforeEmit !== 'function') {
    showPlayerNotice(player, '弹幕加载中，请稍后再发');
    return false;
  }
  const danmu: DanmakuEmitPayload & { border?: boolean } = {
    text,
    mode: typeof api.option?.mode === 'number' ? api.option.mode : 0,
    color:
      typeof api.option?.color === 'string'
        ? api.option.color
        : USER_DANMAKU_DEFAULT_COLOR,
    time: typeof player.currentTime === 'number' ? player.currentTime : 0,
  };
  const shouldEcho = await beforeEmit(danmu);
  if (shouldEcho !== true) return false;
  if (typeof api.emit === 'function') {
    danmu.border = true;
    delete danmu.time;
    await api.emit(danmu, { priority: true });
  }
  return true;
}

export function getDanmakuPluginApi(
  player: PlayerWithPlugins | null,
): DanmakuPluginApi | null {
  const api = player?.plugins?.[PLUGIN_NAME];
  if (!api || typeof api !== 'object') return null;

  const candidate = api as Partial<DanmakuPluginApi>;
  return typeof candidate.load === 'function' &&
    typeof candidate.reset === 'function'
    ? (api as DanmakuPluginApi)
    : null;
}

export function buildDanmakuLoader(
  context: DanmakuLoadContext,
  isEnabled: DanmakuEnabledReader,
  options: DanmakuLoadOptions = {},
): () => Promise<DanmakuItem[]> {
  return () => loadDanmakuForEpisode(context, isEnabled, options);
}

function buildAttachedContextKey(context: DanmakuLoadContext): string {
  return JSON.stringify([
    context.source.trim(),
    context.videoId.trim(),
    context.episodeIndex,
    context.matchEpisodeIndex,
    context.searchTitle.trim(),
    context.searchYear.trim(),
    context.externalDanmakuEnabled !== false,
  ]);
}

export function markDanmakuContextAttached(
  player: PlayerWithPlugins | null,
  context: DanmakuLoadContext,
  loadStartedWhileEnabled = true,
): void {
  if (!player) return;
  attachedDanmakuContexts.set(player, {
    context,
    contextKey: buildAttachedContextKey(context),
    refreshData: false,
    status: loadStartedWhileEnabled ? 'loading' : 'unloaded',
  });
}

function isContextLoadEnabled(
  context: AttachedDanmakuContext | undefined,
  enabledRef: DanmakuEnabledRef,
): boolean {
  if (!enabledRef.current && context) context.loadEnabled = false;
  return enabledRef.current && context?.loadEnabled !== false;
}

// 站点未开启时不构造插件，避免无谓的动态 import；账号关闭由加载器返回空数据
export async function createDanmakuPluginIfEnabled(
  context: DanmakuLoadContext,
  enabledRef: DanmakuEnabledRef,
) {
  if (!isDanmakuFeatureEnabled()) return null;

  let initialContext: AttachedDanmakuContext | undefined;
  const isEnabled = () => isContextLoadEnabled(initialContext, enabledRef);
  let attachedPlayer: PlayerWithPlugins | undefined;
  const sendState: UserDanmakuSendState | null = isUserDanmakuFeatureEnabled()
    ? { player: null, target: null }
    : null;
  const beforeEmit = sendState
    ? buildUserDanmakuEmitter(sendState, enabledRef)
    : undefined;
  if (sendState) sendState.beforeEmit = beforeEmit;

  try {
    const plugin = await createDanmakuPlugin({
      loadItems: buildDanmakuLoader(context, isEnabled, {
        isCurrent: () =>
          !attachedPlayer ||
          attachedDanmakuContexts.get(attachedPlayer) === initialContext,
        onError: (error) => {
          if (initialContext) {
            initialContext.failed = true;
            if (error instanceof DanmakuRateLimitError) {
              initialContext.retryAfterSeconds = error.retryAfterSeconds;
            }
          }
        },
        ...(sendState && {
          onUserTarget: (target: UserDanmakuTarget) => {
            const player = sendState.player;
            if (
              player &&
              attachedDanmakuContexts.get(player) === initialContext
            ) {
              sendState.target = target;
            }
          },
        }),
      }),
      opacity: readDanmakuOpacity(),
      fontSize: readDanmakuFontSize(),
      visible: enabledRef.current,
      heatmap: true,
      beforeEmit:
        beforeEmit &&
        (async (danmu) => {
          const sent = await beforeEmit(danmu);
          if (sent) releaseDanmakuInputFocus(sendState?.player ?? null);
          return sent;
        }),
    });

    return (player: Parameters<typeof plugin>[0]) => {
      if (sendState) {
        sendState.player = player;
        userDanmakuSendStates.set(player, sendState);
      }
      markDanmakuContextAttached(player, context, enabledRef.current);
      attachedPlayer = player;
      initialContext = attachedDanmakuContexts.get(player);
      if (initialContext) {
        initialContext.loadEnabled = enabledRef.current;
        initialContext.reportResult = beginDanmakuLoadNotice(player, isEnabled);
        const initialTask = new Promise<void>((resolve) => {
          if (initialContext) initialContext.finishInitialLoad = resolve;
        });
        initialContext.task = initialTask;
        activeDanmakuContexts.set(player, initialContext);
        danmakuReloadChains.set(player, initialTask);
        const finishInitialLoad = initialContext.finishInitialLoad;
        player.on('destroy', () => {
          clearDanmakuLoadNotice(player);
          activeDanmakuContexts.delete(player);
          attachedDanmakuContexts.delete(player);
          finishInitialLoad?.();
        });
      }

      bindDanmakuLoaded(player, (count) => {
        finishDanmakuLoad(player, enabledRef, count);
      });
      bindPlayerEvent(player)?.('artplayerPluginDanmuku:error', () => {
        const activeContext = activeDanmakuContexts.get(player);
        if (activeContext) activeContext.failed = true;
        finishDanmakuLoad(player, enabledRef, 0);
      });
      return plugin(player);
    };
  } catch (error) {
    console.warn('弹幕插件加载失败:', error);
    return null;
  }
}

function finishDanmakuLoad(
  player: PlayerWithPlugins,
  enabledRef: DanmakuEnabledRef,
  count: number,
): void {
  const context = activeDanmakuContexts.get(player);
  if (!context) return;
  activeDanmakuContexts.delete(player);
  const loadEnabled = isContextLoadEnabled(context, enabledRef);
  const result: DanmakuLoadResult =
    count > 0
      ? { status: 'loaded', count }
      : context.failed
        ? context.retryAfterSeconds
          ? {
              status: 'rate-limited',
              retryAfterSeconds: context.retryAfterSeconds,
            }
          : { status: 'error' }
        : { status: 'empty' };
  context.status =
    loadEnabled && (result.status === 'loaded' || result.status === 'empty')
      ? 'loaded'
      : 'unloaded';
  context.result = context.loadEnabled ? result : { status: 'disabled' };
  if (
    attachedDanmakuContexts.get(player) === context &&
    context.loadEnabled &&
    enabledRef.current
  ) {
    context.reportResult?.(result);
  }
  context.finishInitialLoad?.();
}

function resetDanmakuQueue(
  player: PlayerWithPlugins,
  api: DanmakuPluginApi,
): void {
  // 不能用 display: none：重载期间插件仍在投放弹幕，隐藏层里量出的宽高为 0、过渡不执行，
  // 恢复显示后弹幕会静止堆在左上角。样式见 globals.css。
  const container = player.template?.$danmuku;
  if (container) container.dataset.reloading = 'true';
  try {
    api.reset();
  } catch (error) {
    console.warn('清空弹幕队列失败:', error);
  }
}

// 控制热力图显隐
export function applyDanmakuHeatmapVisibility(
  player: PlayerWithPlugins | null,
  danmakuEnabled: boolean,
  heatmapEnabled = readDanmakuHeatmapEnabled(),
): void {
  const element = player?.controls?.heatmap;
  if (!element?.style) return;
  const previousVisibility = element.style.visibility;
  const nextVisibility = danmakuEnabled && heatmapEnabled ? '' : 'hidden';
  // 保留容器宽度，避免第三方热力图在隐藏时用 0 宽度生成无效路径。
  element.style.display = '';
  element.style.visibility = nextVisibility;
  if (previousVisibility !== nextVisibility) {
    const emit = (player as unknown as { emit?: (event: string) => unknown })
      ?.emit;
    emit?.call(player, 'artplayerPluginDanmuku:points');
  }
}

// 监听配置变更、持久化，并在开启边沿触发数据重载
export function bindDanmakuSettingPersistence(
  player: PlayerWithPlugins | null,
  options: DanmakuSettingPersistenceOptions,
): void {
  if (!player) return;
  const on = bindPlayerEvent(player);
  if (!on) return;

  let toggle: HTMLElement | null = null;
  let destroyed = false;
  const warmupOnIntent = () => {
    if (options.enabledRef.current) return;
    const attached = attachedDanmakuContexts.get(player);
    if (attached) void warmupDanmakuData(attached.context);
  };
  const warmupOnPointerEnter = (event: PointerEvent) => {
    if (event.pointerType === 'mouse') warmupOnIntent();
  };
  const unbindToggle = () => {
    toggle?.removeEventListener('pointerenter', warmupOnPointerEnter);
    toggle?.removeEventListener('pointerdown', warmupOnIntent);
    toggle = null;
  };
  const bindToggle = () => {
    if (destroyed) return;
    const nextToggle =
      player.template?.$player?.querySelector<HTMLElement>('.apd-toggle') ??
      null;
    if (toggle === nextToggle) return;
    unbindToggle();
    toggle = nextToggle;
    toggle?.addEventListener('pointerenter', warmupOnPointerEnter);
    toggle?.addEventListener('pointerdown', warmupOnIntent);
  };
  bindToggle();
  on('ready', bindToggle);
  on('artplayerPluginDanmuku:loaded', bindToggle);
  on('artplayerPluginDanmuku:destroy', unbindToggle);
  on('destroy', () => {
    destroyed = true;
    unbindToggle();
  });

  bindDanmakuTouchPanels(player);

  const syncHeatmapVisibility = () => {
    applyDanmakuHeatmapVisibility(player, options.enabledRef.current);
  };
  syncHeatmapVisibility();
  on('ready', syncHeatmapVisibility);
  on('artplayerPluginDanmuku:loaded', syncHeatmapVisibility);

  // 事件携带完整配置；只写入与已存值不同的项，否则改任意一项都会把其余项的默认值固化下来
  on('artplayerPluginDanmuku:config', (option) => {
    const saved =
      (typeof option?.opacity !== 'number' ||
        option.opacity === readDanmakuOpacity() ||
        writeDanmakuOpacity(option.opacity)) &&
      (typeof option?.fontSize !== 'number' ||
        option.fontSize === readDanmakuFontSize() ||
        writeDanmakuFontSize(option.fontSize));
    if (!saved)
      showToast('设置未能保存，刷新后会恢复', 'error', {
        key: 'local-preference-save',
      });
  });

  on('artplayerPluginDanmuku:show', () => {
    applyDanmakuHeatmapVisibility(player, true);
    const wasEnabled = options.enabledRef.current;
    if (wasEnabled) return;
    options.enabledRef.current = true;
    options.onEnabledChange?.(true);
    options.onEnable?.();
  });
  on('artplayerPluginDanmuku:hide', () => {
    applyDanmakuHeatmapVisibility(player, false);
    clearDanmakuLoadNotice(player);
    if (!options.enabledRef.current) return;
    options.enabledRef.current = false;
    // 锁住本轮中止状态；快速重新开启也要排队完整重载，不能接管半途停止的加载。
    for (const context of [
      activeDanmakuContexts.get(player),
      attachedDanmakuContexts.get(player),
    ]) {
      if (context?.status === 'loading' || context?.status === 'scheduled') {
        context.loadEnabled = false;
        context.status = 'unloaded';
        context.result = { status: 'disabled' };
      }
    }
    options.onEnabledChange?.(false);
  });
}

// 插件完成队列装载后回传实际进入播放器的条数
export function bindDanmakuLoaded(
  player: PlayerWithPlugins | null,
  onLoaded: (count: number) => void,
): void {
  if (!player) return;
  const on = bindPlayerEvent(player);
  if (!on) return;

  on('artplayerPluginDanmuku:loaded', (items) => {
    onLoaded(Array.isArray(items) ? items.length : 0);
  });
}

// load() 无参时清空旧弹幕，带参时追加；重载前需更新 option.danmuku
export async function reloadDanmaku(
  player: PlayerWithPlugins | null,
  context: DanmakuLoadContext,
  enabledRef: DanmakuEnabledRef,
  options: ReloadDanmakuOptions = {},
): Promise<DanmakuReloadResult> {
  if (!player) return { status: 'unavailable' };
  const api = getDanmakuPluginApi(player);
  if (!api?.option) return { status: 'unavailable' };
  const option = api.option;

  const contextKey = buildAttachedContextKey(context);
  const attachedContext = attachedDanmakuContexts.get(player);
  if (
    !options.forcePluginReload &&
    attachedContext?.contextKey === contextKey
  ) {
    await attachedContext.task;
    return attachedContext.result ?? { status: 'unavailable' };
  }
  const nextContext: AttachedDanmakuContext = {
    context,
    contextKey,
    refreshData: options.refreshData === true,
    status: 'scheduled',
    reportResult: beginDanmakuLoadNotice(
      player,
      () => enabledRef.current,
      options.refreshData === true,
    ),
  };
  attachedDanmakuContexts.set(player, nextContext);
  const sendState = userDanmakuSendStates.get(player);
  if (sendState) sendState.target = null;

  const previousTask = danmakuReloadChains.get(player);
  resetDanmakuQueue(player, api);
  const task = (async () => {
    await previousTask?.catch(() => {});
    if (attachedDanmakuContexts.get(player) !== nextContext) return;
    if (previousTask) resetDanmakuQueue(player, api);

    const loadEnabled = enabledRef.current;
    nextContext.loadEnabled = loadEnabled;
    nextContext.status = loadEnabled ? 'loading' : 'unloaded';
    activeDanmakuContexts.set(player, nextContext);
    let loadedCount = 0;
    const loader = buildDanmakuLoader(
      context,
      () => isContextLoadEnabled(nextContext, enabledRef),
      {
        forceRefresh: nextContext.refreshData,
        isCurrent: () => attachedDanmakuContexts.get(player) === nextContext,
        onError: (error) => {
          nextContext.failed = true;
          if (error instanceof DanmakuRateLimitError) {
            nextContext.retryAfterSeconds = error.retryAfterSeconds;
          }
        },
        ...(sendState && {
          onUserTarget: (target: UserDanmakuTarget) => {
            if (attachedDanmakuContexts.get(player) === nextContext) {
              sendState.target = target;
            }
          },
        }),
      },
    );
    option.danmuku = async () => {
      const items = await loader();
      loadedCount = items.length;
      return items;
    };

    try {
      await api.load();
      if (activeDanmakuContexts.get(player) === nextContext) {
        finishDanmakuLoad(player, enabledRef, loadedCount);
      }
      if (attachedDanmakuContexts.get(player) === nextContext) {
        const container = player.template?.$danmuku;
        if (container) delete container.dataset.reloading;
      }
    } catch (error) {
      nextContext.failed = true;
      if (activeDanmakuContexts.get(player) === nextContext) {
        finishDanmakuLoad(player, enabledRef, 0);
      }
      if (attachedDanmakuContexts.get(player) === nextContext) {
        nextContext.status = 'unloaded';
      }
      console.warn('弹幕重载失败:', error);
    }
  })();
  nextContext.task = task;
  danmakuReloadChains.set(player, task);
  await task;
  if (danmakuReloadChains.get(player) === task) {
    danmakuReloadChains.delete(player);
  }
  return attachedDanmakuContexts.get(player) === nextContext
    ? (nextContext.result ?? { status: 'error' })
    : { status: 'superseded' };
}

export async function ensureDanmakuLoaded(
  player: PlayerWithPlugins | null,
  context: DanmakuLoadContext,
  enabledRef: DanmakuEnabledRef,
): Promise<void> {
  if (!player || !enabledRef.current) return;

  const contextKey = buildAttachedContextKey(context);
  const attachedContext = attachedDanmakuContexts.get(player);
  if (
    attachedContext?.contextKey === contextKey &&
    attachedContext.status !== 'unloaded'
  ) {
    await attachedContext.task;
    return;
  }

  await reloadDanmaku(player, context, enabledRef, {
    forcePluginReload: true,
  });
}
