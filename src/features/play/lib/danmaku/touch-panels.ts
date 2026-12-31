import type { PlayerWithPlugins } from '@/features/play/lib/danmaku/attach';
import { createCloseOnBackWatcher } from '@/lib/close-watcher';

// 无悬停或粗指针触屏设备无法依赖 :hover 展开/收起弹幕设置与样式面板：
// iOS 会先应用 :hover 以默认 left:0 显示再派发合成 mouseenter 导致首帧闪烁，且粘滞 :hover 让再次点击无法关闭。
// 与 globals.css 中对应媒体查询保持一致，由点击切换打开类并在显示前同步定位。
export const DANMAKU_TOUCH_PANEL_MEDIA_QUERY =
  '(hover: none), (pointer: coarse)';
export const DANMAKU_PANEL_OPEN_CLASS = 'apd-panel-open';

const PANEL_SELECTORS = [
  {
    control: '.apd-config',
    panel: '.apd-config-panel',
    inner: '.apd-config-panel-inner',
  },
  {
    control: '.apd-style',
    panel: '.apd-style-panel',
    inner: '.apd-style-panel-inner',
  },
] as const;

// 与 artplayer-plugin-danmuku 的 Setting.prototype.onMouseEnter 保持同一横向定位算法，
// 在显示前同步写入 inline left，避免首帧错位再跳变。
export function positionDanmakuPanel(
  playerEl: HTMLElement,
  controlEl: HTMLElement,
  panelEl: HTMLElement,
): void {
  const controlRect = controlEl.getBoundingClientRect();
  const panelRect = panelEl.getBoundingClientRect();
  const playerRect = playerEl.getBoundingClientRect();
  if (panelRect.width <= 0 || playerRect.width <= 0) return;

  const half = panelRect.width / 2 - controlRect.width / 2;
  const left = playerRect.left - (controlRect.left - half);
  const right = controlRect.right + half - playerRect.right;
  if (left > 0) {
    panelEl.style.left = `${-half + left}px`;
  } else if (right > 0) {
    panelEl.style.left = `${-half - right}px`;
  } else {
    panelEl.style.left = `${-half}px`;
  }
}

export function bindDanmakuTouchPanels(player: PlayerWithPlugins | null): void {
  const playerEl = player?.template?.$player;
  if (!playerEl || typeof player.on !== 'function') return;

  const entries = PANEL_SELECTORS.flatMap(({ control, panel, inner }) => {
    const controlEl = playerEl.querySelector<HTMLElement>(control);
    const panelEl = controlEl?.querySelector<HTMLElement>(panel) ?? null;
    const innerEl = panelEl?.querySelector<HTMLElement>(inner) ?? null;
    return controlEl && panelEl && innerEl
      ? [{ control: controlEl, panel: panelEl, inner: innerEl }]
      : [];
  });
  if (entries.length === 0) return;

  let backWatcher: ReturnType<typeof createCloseOnBackWatcher> = null;
  const syncBackWatcher = () => {
    const anyOpen = entries.some((entry) =>
      entry.control.classList.contains(DANMAKU_PANEL_OPEN_CLASS),
    );
    if (anyOpen) {
      backWatcher ??= createCloseOnBackWatcher(() => {
        backWatcher = null;
        closePanels();
      });
    } else {
      backWatcher?.destroy();
      backWatcher = null;
    }
  };

  const closePanels = (except?: HTMLElement) => {
    for (const entry of entries) {
      if (entry.control !== except) {
        entry.control.classList.remove(DANMAKU_PANEL_OPEN_CLASS);
      }
    }
    syncBackWatcher();
  };

  const boundControls = entries.map((entry) => {
    const onClick = (event: MouseEvent) => {
      if (!window.matchMedia?.(DANMAKU_TOUCH_PANEL_MEDIA_QUERY).matches) return;
      const target = event.target;
      if (target instanceof Node && entry.panel.contains(target)) return;
      if (entry.control.classList.contains(DANMAKU_PANEL_OPEN_CLASS)) {
        entry.control.classList.remove(DANMAKU_PANEL_OPEN_CLASS);
        syncBackWatcher();
        return;
      }
      closePanels(entry.control);
      positionDanmakuPanel(playerEl, entry.control, entry.panel);
      entry.control.classList.add(DANMAKU_PANEL_OPEN_CLASS);
      syncBackWatcher();
    };
    entry.control.addEventListener('click', onClick);
    return { control: entry.control, onClick };
  });

  const handleDocumentPointerDown = (event: PointerEvent) => {
    const target = event.target;
    let changed = false;
    for (const entry of entries) {
      if (!entry.control.classList.contains(DANMAKU_PANEL_OPEN_CLASS)) continue;
      const insideInner =
        target instanceof Node && entry.inner.contains(target);
      const onTrigger =
        target instanceof Node &&
        entry.control.contains(target) &&
        !entry.panel.contains(target);
      if (insideInner || onTrigger) continue;
      entry.control.classList.remove(DANMAKU_PANEL_OPEN_CLASS);
      changed = true;
    }
    if (changed) syncBackWatcher();
  };

  const repositionOpenPanels = () => {
    for (const entry of entries) {
      if (!entry.control.classList.contains(DANMAKU_PANEL_OPEN_CLASS)) continue;
      positionDanmakuPanel(playerEl, entry.control, entry.panel);
    }
  };

  const unbind = () => {
    closePanels();
    for (const { control, onClick } of boundControls) {
      control.removeEventListener('click', onClick);
    }
    document.removeEventListener(
      'pointerdown',
      handleDocumentPointerDown,
      true,
    );
  };

  document.addEventListener('pointerdown', handleDocumentPointerDown, true);

  const on = player.on.bind(player) as unknown as (
    event: string,
    handler: (payload?: unknown) => void,
  ) => void;
  on('control', (visible) => {
    if (!visible) closePanels();
  });
  on('fullscreenWeb', () => closePanels());
  on('fullscreen', () => closePanels());
  on('resize', repositionOpenPanels);
  on('artplayerPluginDanmuku:destroy', unbind);
  on('destroy', unbind);
}
