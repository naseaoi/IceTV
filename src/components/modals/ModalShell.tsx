'use client';

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { useBodyScrollLock } from '@/components/user-menu/useBodyScrollLock';
import { BackContainerVisible, useCloseOnBack } from '@/hooks/useCloseOnBack';
import { usePresence } from '@/hooks/usePresence';

interface ModalShellProps {
  isOpen: boolean;
  // 首次打开时内容尚未就绪：保持遮罩、滚动锁与关闭交互，就绪后再挂载并动画入场面板
  pending?: boolean;
  onClose: () => void;
  children: ReactNode;
  panelClassName?: string;
  closeOnBackdrop?: boolean;
  // 遮罩层底色，默认半透明黑
  backdropClassName?: string;
  // 打开后聚焦的元素，默认聚焦遮罩层
  initialFocusRef?: RefObject<HTMLElement | null>;
}

const CLOSE_ANIMATION_MS = 130;

// 叠放的弹窗按打开顺序入栈，Esc 只关闭最上层
const openShells: symbol[] = [];

// 同一次提交里一个弹窗直接卸载、另一个弹窗打开（如从资料切到修改密码）时，
// 新弹窗沿用已有的压暗，不先消失再淡入
let backdropHandoff = false;

// 不经 ModalShell 的自绘浮层用它避让 Esc，让叠在上面的弹窗先关闭
export function hasOpenModalShell() {
  return openShells.length > 0;
}

// 打开时才挂载的弹窗（父组件条件渲染、按需加载）用它代替直接关闭：
// 先播放退场，结束后再通知父组件卸载
export function useDeferredClose(onClose: () => void) {
  const [open, setOpen] = useState(true);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (open) return;
    const timeout = window.setTimeout(
      () => onCloseRef.current(),
      CLOSE_ANIMATION_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [open]);

  const requestClose = useCallback(() => setOpen(false), []);
  return [open, requestClose] as const;
}

export default function ModalShell({
  isOpen,
  pending = false,
  onClose,
  children,
  panelClassName,
  closeOnBackdrop = true,
  backdropClassName = 'bg-black/50',
  initialFocusRef,
}: ModalShellProps) {
  const { mounted, visible } = usePresence(isOpen, CLOSE_ANIMATION_MS);
  const panel = usePresence(isOpen && !pending, CLOSE_ANIMATION_MS);
  const [backdropHeld, setBackdropHeld] = useState(false);
  const backdropOpen = isOpen && (visible || backdropHeld);
  const backdropOpenRef = useRef(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const centerRef = useRef<HTMLDivElement>(null);
  // 在面板内按下、移到遮罩区域松开时，click 落在居中容器上；
  // 只有按下也发生在居中容器上才算点击遮罩，既防止面板内拖选误关，
  // 也天然排除按下在最外层滚动条上的情况
  const pressedOnBackdropRef = useRef(false);
  // 冻结 children 快照：关闭动画期间仍显示关闭前的内容，
  // 避免调用方同步清空数据导致"文字先消失、面板后淡出"的视觉割裂。
  const childrenSnapshot = useRef<ReactNode>(children);
  if (isOpen && !pending) {
    childrenSnapshot.current = children;
  }

  useBodyScrollLock(mounted || backdropHeld);

  useLayoutEffect(() => {
    backdropOpenRef.current = backdropOpen;
  });

  // 卸载清理先于新挂载的布局副作用执行，微任务在本次提交结束后才清掉标记
  useLayoutEffect(
    () => () => {
      if (!backdropOpenRef.current) return;
      backdropHandoff = true;
      queueMicrotask(() => {
        backdropHandoff = false;
      });
    },
    [],
  );

  useLayoutEffect(() => {
    if (!isOpen) {
      setBackdropHeld(false);
    } else if (backdropHandoff) {
      backdropHandoff = false;
      setBackdropHeld(true);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!mounted || initialFocusRef?.current) return;
    overlayRef.current?.focus();
  }, [mounted, initialFocusRef]);

  useEffect(() => {
    if (!panel.mounted) return;
    const overlay = overlayRef.current;
    if (initialFocusRef?.current) {
      initialFocusRef.current.focus();
    } else if (!overlay?.contains(document.activeElement)) {
      // pending 期间没有可聚焦的内容，Tab 会移到背景页面，面板出现时收回
      overlay?.focus();
    }
  }, [panel.mounted, initialFocusRef]);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useCloseOnBack(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;
    const id = Symbol('modal');
    openShells.push(id);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || openShells.at(-1) !== id) return;
      onCloseRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      openShells.splice(openShells.indexOf(id), 1);
    };
  }, [isOpen]);

  if (!mounted && !backdropHeld) {
    return null;
  }

  return createPortal(
    <div
      ref={overlayRef}
      tabIndex={-1}
      data-modal-shell
      className='scrollbar-visible fixed inset-0 z-[9999] overflow-y-auto overscroll-contain outline-none'
      onPointerDown={(event) => {
        pressedOnBackdropRef.current = event.target === centerRef.current;
      }}
      onClick={(event) => {
        if (
          closeOnBackdrop &&
          pressedOnBackdropRef.current &&
          event.target === centerRef.current
        ) {
          onClose();
        }
        pressedOnBackdropRef.current = false;
      }}
      role='presentation'
    >
      <div
        aria-hidden='true'
        data-open={backdropOpen}
        className={`motion-backdrop fixed inset-0 ${backdropClassName}`}
      />
      <div
        ref={centerRef}
        className='relative flex min-h-full items-center justify-center p-4'
      >
        {panel.mounted && (
          <div
            data-open={panel.visible}
            className={`motion-dialog relative w-full rounded-2xl bg-white shadow-2xl shadow-black/10 ring-1 ring-gray-900/[0.08] dark:bg-gray-900 dark:shadow-black/50 dark:ring-white/[0.08] ${panelClassName || ''}`}
            onClick={(event) => event.stopPropagation()}
          >
            <BackContainerVisible.Provider value={isOpen && !pending}>
              {childrenSnapshot.current}
            </BackContainerVisible.Provider>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
