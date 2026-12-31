'use client';

import { ChevronUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { adminFloatingBarPrimaryButton } from '@/features/admin/components/AdminSaveBar';
import { useCloseOnBack } from '@/hooks/useCloseOnBack';

export interface AdminBatchMenuGroup {
  label?: string;
  items: {
    label: string;
    disabled?: boolean;
    danger?: boolean;
    onSelect: () => void;
  }[];
}

export default function AdminBatchMenu({
  disabled,
  groups,
}: {
  disabled: boolean;
  groups: AdminBatchMenuGroup[];
}) {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useCloseOnBack(isOpen && !disabled, () => setIsOpen(false));

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div ref={menuRef} className='relative'>
      <button
        type='button'
        onClick={() => setIsOpen((value) => !value)}
        disabled={disabled}
        aria-haspopup='menu'
        aria-expanded={isOpen}
        className={adminFloatingBarPrimaryButton}
      >
        <span>批量操作</span>
        <ChevronUp aria-hidden='true' className='h-3.5 w-3.5' />
      </button>
      {isOpen && (
        <div
          role='menu'
          aria-label='批量操作'
          className='absolute bottom-full right-0 z-30 mb-2 max-h-[70vh] w-max overflow-y-auto rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-900'
        >
          {groups.map((group, index) => (
            <div key={group.label ?? index}>
              {index > 0 && (
                <div className='my-1 border-t border-gray-200 dark:border-gray-700' />
              )}
              {group.label && (
                <div className='px-3 py-1.5 text-right text-xs text-gray-500 dark:text-gray-400'>
                  {group.label}
                </div>
              )}
              {group.items.map((item, itemIndex) => (
                <button
                  key={itemIndex}
                  type='button'
                  role='menuitem'
                  disabled={item.disabled}
                  onClick={() => {
                    setIsOpen(false);
                    item.onSelect();
                  }}
                  className={`block w-full whitespace-nowrap px-3 py-2 text-right text-sm disabled:cursor-not-allowed disabled:opacity-50 ${item.danger ? 'text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30' : 'text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800'}`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
