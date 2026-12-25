import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type {
  CardAction,
  CardActionAnchor,
} from '@/components/card-actions/actions';
import CardActionList from '@/components/card-actions/CardActionList';
import { snapToDevicePixel } from '@/lib/pixel-snap';

const VIEWPORT_PADDING = 8;
const BUTTON_GAP = 4;

type MenuPlacement = { top: number; left: number; origin: string };

// 光标点向右下展开，按钮矩形则右对齐到按钮下方；越界时翻转
function placeMenu(
  anchor: CardActionAnchor,
  width: number,
  height: number,
): MenuPlacement {
  const isPoint = anchor.width === 0 && anchor.height === 0;
  const gap = isPoint ? 0 : BUTTON_GAP;
  const maxLeft = window.innerWidth - width - VIEWPORT_PADDING;
  const maxTop = window.innerHeight - height - VIEWPORT_PADDING;

  let left = isPoint ? anchor.left : anchor.left + anchor.width - width;
  let alignRight = !isPoint;
  if (isPoint && left > maxLeft) {
    left = anchor.left - width;
    alignRight = true;
  } else if (!isPoint && left < VIEWPORT_PADDING) {
    left = anchor.left;
    alignRight = false;
  }

  let top = anchor.top + anchor.height + gap;
  let above = false;
  if (top > maxTop) {
    top = anchor.top - gap - height;
    above = true;
  }

  return {
    top: snapToDevicePixel(Math.max(VIEWPORT_PADDING, Math.min(top, maxTop))),
    left: snapToDevicePixel(
      Math.max(VIEWPORT_PADDING, Math.min(left, maxLeft)),
    ),
    origin: `${above ? 'bottom' : 'top'} ${alignRight ? 'right' : 'left'}`,
  };
}

function getMenuItems(panel: HTMLElement) {
  return Array.from(
    panel.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not([disabled])',
    ),
  );
}

interface CardActionMenuProps {
  shown: boolean;
  anchor: CardActionAnchor;
  title: string;
  actions: CardAction[];
  onAction: (action: CardAction) => void;
  onClose: () => void;
}

export default function CardActionMenu({
  shown,
  anchor,
  title,
  actions,
  onAction,
  onClose,
}: CardActionMenuProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    setPlacement(placeMenu(anchor, panel.offsetWidth, panel.offsetHeight));
  }, [anchor, actions.length]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;

    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    previousFocusRef.current = previousFocus;

    const isOutside = (event: Event) =>
      !panel.contains(event.target as Node | null);
    const closeIfOutside = (event: Event) => {
      if (isOutside(event)) onCloseRef.current();
    };
    const close = () => onCloseRef.current();
    const handleKeyDown = (event: KeyboardEvent) => {
      // 打开期间独占键盘，避免方向键等同时触发播放器快捷键
      event.stopImmediatePropagation();
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault();
        close();
        return;
      }

      const items = getMenuItems(panel);
      if (items.length === 0) return;
      const current = items.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      const next =
        event.key === 'ArrowDown'
          ? (current + 1) % items.length
          : event.key === 'ArrowUp'
            ? (current - 1 + items.length) % items.length
            : event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? items.length - 1
                : -1;
      if (next < 0) return;
      event.preventDefault();
      items[next].focus();
    };

    document.addEventListener('mousedown', closeIfOutside, true);
    document.addEventListener('contextmenu', closeIfOutside, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('scroll', closeIfOutside, true);
    window.addEventListener('wheel', closeIfOutside, {
      capture: true,
      passive: true,
    });
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);

    return () => {
      document.removeEventListener('mousedown', closeIfOutside, true);
      document.removeEventListener('contextmenu', closeIfOutside, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('scroll', closeIfOutside, true);
      window.removeEventListener('wheel', closeIfOutside, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      // 焦点随菜单卸载丢失时还给触发元素，点击别处时不抢焦点
      if (!document.activeElement || document.activeElement === document.body) {
        previousFocus?.focus({ preventScroll: true });
      }
    };
  }, []);

  // 定位前菜单不可见，无法获得焦点
  const placed = placement !== null;
  useEffect(() => {
    if (placed && panelRef.current)
      getMenuItems(panelRef.current)[0]?.focus({ preventScroll: true });
  }, [placed]);

  // 先还焦点再执行，操作打开的浮层关闭后才能回到触发元素而非已卸载的菜单项
  const handleAction = (action: CardAction) => {
    previousFocusRef.current?.focus({ preventScroll: true });
    onAction(action);
  };

  return (
    <div className='pointer-events-none fixed inset-0 z-[9999]'>
      <div
        ref={panelRef}
        role='menu'
        aria-label={title}
        data-open={Boolean(shown && placement)}
        className='motion-popover pointer-events-auto absolute w-max select-none rounded-xl bg-white p-1.5 shadow-xl shadow-black/[0.12] ring-1 ring-gray-900/[0.08] dark:bg-gray-900 dark:shadow-black/60 dark:ring-white/[0.12]'
        style={
          {
            top: placement?.top ?? anchor.top,
            left: placement?.left ?? anchor.left,
            '--popover-origin': placement?.origin,
            '--popover-shift': placement?.origin.startsWith('bottom')
              ? '4px'
              : '-4px',
            visibility: placement ? undefined : 'hidden',
          } as React.CSSProperties
        }
        onContextMenu={(event) => event.preventDefault()}
      >
        <CardActionList
          actions={actions}
          variant='menu'
          onAction={handleAction}
        />
      </div>
    </div>
  );
}
