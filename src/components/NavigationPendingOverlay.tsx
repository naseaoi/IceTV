'use client';

import { useLinkStatus } from 'next/link';

import Spinner from '@/components/Spinner';

export default function NavigationPendingOverlay({
  pending,
}: {
  pending: boolean;
}) {
  if (!pending) return null;

  // 外壳已预取时导航当帧提交，延迟显示避免一闪而过；层级高于 CoverImage 的 z-[100] 加载占位
  return (
    <div className='absolute inset-0 z-[101] flex animate-[fadeIn_0.2s_ease-out_150ms_both] items-center justify-center bg-black/40'>
      <Spinner className='h-7 w-7 text-white' label='正在打开' />
    </div>
  );
}

// 必须放在 Link 后代中；pending 同时承接触屏短按与菜单的命令式导航。
export function LinkNavigationPendingOverlay({
  pending = false,
}: {
  pending?: boolean;
}) {
  const status = useLinkStatus();
  return <NavigationPendingOverlay pending={pending || status.pending} />;
}
