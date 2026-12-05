// TypeScript 的 DOM 类型尚未收录 CloseWatcher。
interface CloseWatcherLike {
  onclose: (() => void) | null;
  destroy(): void;
}
type CloseWatcherConstructor = new () => CloseWatcherLike;

// React 浮层与命令式播放器共用同一支持范围。
export function createCloseOnBackWatcher(onClose: () => void) {
  if (typeof window === 'undefined') return null;
  // 桌面端 Esc 同样会触发 CloseWatcher，与各浮层已有的 Esc 处理重复，只在安卓启用。
  if (!/Android/i.test(navigator.userAgent)) return null;
  const CloseWatcher = (
    window as unknown as { CloseWatcher?: CloseWatcherConstructor }
  ).CloseWatcher;
  if (!CloseWatcher) return null;
  const watcher = new CloseWatcher();
  watcher.onclose = onClose;
  return watcher;
}
