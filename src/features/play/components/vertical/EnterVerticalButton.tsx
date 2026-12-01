'use client';

import { Smartphone } from 'lucide-react';

interface EnterVerticalButtonProps {
  onClick: () => void;
}

export function EnterVerticalButton({ onClick }: EnterVerticalButtonProps) {
  return (
    <button
      type='button'
      onClick={onClick}
      aria-label='竖屏播放'
      className='inline-flex h-8 items-center gap-1.5 rounded-full bg-gray-900/[0.05] px-3 text-xs font-medium text-gray-700 transition-colors active:bg-gray-900/[0.09] dark:bg-white/[0.06] dark:text-gray-200 dark:active:bg-white/[0.1] md:hidden'
    >
      <Smartphone className='h-3.5 w-3.5' />
      <span>竖屏播放</span>
    </button>
  );
}
