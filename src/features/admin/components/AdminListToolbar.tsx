import { RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';

interface AdminListToolbarProps {
  search?: ReactNode;
  filters?: ReactNode;
  actions?: ReactNode;
  // 有搜索、筛选或非默认排序时传入，显示一键恢复默认视图的按钮
  onReset?: () => void;
}

export default function AdminListToolbar({
  search,
  filters,
  actions,
  onReset,
}: AdminListToolbarProps) {
  return (
    <div className='flex flex-wrap items-center gap-3'>
      {search && (
        <div className='min-w-0 flex-1 basis-full sm:w-72 sm:flex-none'>
          {search}
        </div>
      )}
      {(filters || actions) && (
        <div className='ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2'>
          {/* 放在筛选组最左侧，出现或消失时不推动右侧的筛选项 */}
          {onReset && (
            <button
              type='button'
              onClick={onReset}
              className='inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[13px] font-medium text-gray-500 transition-colors hover:bg-white/75 hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 dark:text-gray-400 dark:hover:bg-white/[0.06] dark:hover:text-white'
            >
              <RotateCcw aria-hidden='true' className='h-3.5 w-3.5' />
              重置
            </button>
          )}
          {filters}
          {actions}
        </div>
      )}
    </div>
  );
}
