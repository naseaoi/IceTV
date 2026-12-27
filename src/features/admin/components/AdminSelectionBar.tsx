'use client';

import type { ReactNode } from 'react';

import {
  AdminFloatingBar,
  adminFloatingBarGhostButton,
} from '@/features/admin/components/AdminSaveBar';
import { useCloseOnBack } from '@/hooks/useCloseOnBack';

// 列表勾选后的批量操作栏，放进 AdminFloatingDock；长列表滚到下方勾选时无需回到顶部操作
export default function AdminSelectionBar({
  message,
  onClear,
  clearDisabled = false,
  children,
}: {
  message: string;
  onClear: () => void;
  clearDisabled?: boolean;
  children: ReactNode;
}) {
  useCloseOnBack(true, () => {
    if (!clearDisabled) onClear();
  });

  return (
    <AdminFloatingBar label='批量操作'>
      <span className='min-w-0 flex-1 truncate text-sm tabular-nums'>
        {message}
      </span>
      <button
        type='button'
        onClick={onClear}
        disabled={clearDisabled}
        className={adminFloatingBarGhostButton}
      >
        取消选择
      </button>
      {children}
    </AdminFloatingBar>
  );
}
