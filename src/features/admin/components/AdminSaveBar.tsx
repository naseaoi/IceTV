'use client';

import {
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import { PAGE_CONTAINER_CLASS } from '@/components/page-container';
import Spinner from '@/components/Spinner';
import { ADMIN_NAV_WIDTH_CLASS } from '@/features/admin/lib/admin-layout';

const emptySubscribe = () => () => {};

type AdminSaveBarProps = {
  saving: boolean;
  onDiscard: () => void;
  message?: string;
  saveLabel?: string;
} & (
  | { formId: string; onSave?: never }
  | { formId?: never; onSave: () => void }
);

// 固定在视口底部（内容列内居中）的浮动栏容器；同页多条浮动栏放进同一个容器上下叠放，避免互相遮挡
export function AdminFloatingDock({ children }: { children: ReactNode }) {
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const contentRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);

  useEffect(() => {
    if (!mounted) return;
    const node = contentRef.current;
    if (!node) return;
    const measure = () => setHeight(node.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [mounted]);

  return (
    <>
      <div
        aria-hidden='true'
        style={height > 0 ? { height: `calc(${height}px + 1rem)` } : undefined}
      />
      {mounted &&
        createPortal(
          <div className='pointer-events-none fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 md:bottom-6'>
            <div className={`${PAGE_CONTAINER_CLASS} md:flex md:gap-8`}>
              <div
                aria-hidden='true'
                className={`hidden shrink-0 md:block ${ADMIN_NAV_WIDTH_CLASS}`}
              />
              <div ref={contentRef} className='min-w-0 flex-1 space-y-2'>
                {children}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export function AdminFloatingBar({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div
      role='region'
      aria-label={label}
      className='pointer-events-auto mx-auto flex max-w-xl animate-overlay-in items-center gap-3 rounded-xl bg-white py-2 pl-4 pr-2 text-gray-900 shadow-lg shadow-black/10 ring-1 ring-gray-200 dark:bg-gray-800 dark:text-white dark:shadow-black/30 dark:ring-white/10'
    >
      {children}
    </div>
  );
}

export const adminFloatingBarGhostButton =
  'h-8 shrink-0 rounded-lg px-3 text-sm text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-900 disabled:cursor-not-allowed disabled:opacity-50 dark:text-gray-300 dark:hover:bg-white/10 dark:hover:text-white';

export const adminFloatingBarPrimaryButton =
  'flex h-8 min-w-[4.5rem] shrink-0 items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-3 text-sm font-medium text-white transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-70 dark:bg-brand-500 dark:hover:bg-brand-400';

export const adminFloatingBarDangerButton =
  'flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 text-sm font-medium text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-70 dark:hover:bg-red-500';

// 只渲染栏本身，需与其他浮动栏共用 AdminFloatingDock 时使用；挂载期间 Ctrl/Cmd+S 触发保存
export function AdminSaveBarPanel({
  saving,
  onDiscard,
  message = '有未保存的改动',
  saveLabel = '保存',
  formId,
  onSave,
}: AdminSaveBarProps) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== 's' ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      event.preventDefault();
      if (saving) return;
      if (onSave) {
        onSave();
        return;
      }
      const form = formId && document.getElementById(formId);
      if (form instanceof HTMLFormElement) form.requestSubmit();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [formId, onSave, saving]);

  return (
    <AdminFloatingBar label='未保存的改动'>
      <span className='h-2 w-2 shrink-0 rounded-full bg-amber-400' />
      <span className='min-w-0 flex-1 truncate text-sm'>{message}</span>
      <button
        type='button'
        onClick={onDiscard}
        disabled={saving}
        className={adminFloatingBarGhostButton}
      >
        放弃
      </button>
      <button
        type={formId ? 'submit' : 'button'}
        form={formId}
        onClick={onSave}
        disabled={saving}
        className={adminFloatingBarPrimaryButton}
      >
        {saving && <Spinner className='h-3.5 w-3.5' />}
        {saving ? '保存中' : saveLabel}
      </button>
    </AdminFloatingBar>
  );
}

// 仅在有未保存改动时挂载；表单场景经 formId 提交，其余场景传 onSave
export default function AdminSaveBar(props: AdminSaveBarProps) {
  return (
    <AdminFloatingDock>
      <AdminSaveBarPanel {...props} />
    </AdminFloatingDock>
  );
}
