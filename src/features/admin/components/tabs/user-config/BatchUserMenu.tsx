'use client';

import { ChevronUp } from 'lucide-react';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import { hasOpenModalShell } from '@/components/modals/ModalShell';
import { adminFloatingBarPrimaryButton } from '@/features/admin/components/AdminSaveBar';
import { useCloseOnBack } from '@/hooks/useCloseOnBack';

interface BatchUserMenuProps {
  disabled?: boolean;
  onSetUserGroup: () => void;
  onBanUsers: () => void;
  onUnbanUsers: () => void;
  onDeleteUsers: () => void;
}

const ITEM_CLASS =
  'block w-full whitespace-nowrap px-3 py-2 text-right text-sm text-gray-700 hover:bg-gray-100 focus-visible:bg-gray-100 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:text-gray-200 dark:hover:bg-gray-800 dark:focus-visible:bg-gray-800';

const DANGER_ITEM_CLASS =
  'block w-full whitespace-nowrap px-3 py-2 text-right text-sm text-red-600 hover:bg-red-50 focus-visible:bg-red-50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/30 dark:focus-visible:bg-red-950/30';

export function BatchUserMenu({
  disabled = false,
  onSetUserGroup,
  onBanUsers,
  onUnbanUsers,
  onDeleteUsers,
}: BatchUserMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();
  const open = isOpen && !disabled;
  useCloseOnBack(open, () => {
    setIsOpen(false);
    triggerRef.current?.focus();
  });

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || hasOpenModalShell()) return;
      event.stopPropagation();
      setIsOpen(false);
      triggerRef.current?.focus();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]:not(:disabled)',
      ) ?? [],
    );
    if (items.length === 0) return;
    const currentIndex = items.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(currentIndex + 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  const handleAction = (action: () => void) => {
    setIsOpen(false);
    action();
  };

  return (
    <div ref={menuRef} className='relative'>
      <button
        ref={triggerRef}
        type='button'
        onClick={() => setIsOpen((value) => !value)}
        disabled={disabled}
        aria-haspopup='menu'
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        className={adminFloatingBarPrimaryButton}
      >
        <span>批量操作</span>
        <ChevronUp aria-hidden='true' className='h-3.5 w-3.5' />
      </button>

      {open && (
        <div
          ref={listRef}
          id={menuId}
          role='menu'
          aria-label='批量操作'
          onKeyDown={handleMenuKeyDown}
          className='absolute bottom-full right-0 z-30 mb-2 max-h-[70vh] w-max overflow-y-auto rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-900'
        >
          <button
            type='button'
            role='menuitem'
            onClick={() => handleAction(onSetUserGroup)}
            className={ITEM_CLASS}
          >
            设置用户组
          </button>
          <button
            type='button'
            role='menuitem'
            onClick={() => handleAction(onBanUsers)}
            className={ITEM_CLASS}
          >
            封禁用户
          </button>
          <button
            type='button'
            role='menuitem'
            onClick={() => handleAction(onUnbanUsers)}
            className={ITEM_CLASS}
          >
            解封用户
          </button>
          <div
            role='separator'
            className='my-1 border-t border-gray-200 dark:border-gray-700'
          />
          <button
            type='button'
            role='menuitem'
            onClick={() => handleAction(onDeleteUsers)}
            className={DANGER_ITEM_CLASS}
          >
            删除用户
          </button>
        </div>
      )}
    </div>
  );
}
