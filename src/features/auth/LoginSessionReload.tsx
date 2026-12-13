'use client';

import { LogIn } from 'lucide-react';
import { useEffect } from 'react';

import LoadingStatePanel from '@/components/LoadingStatePanel';

// 软导航不会重新渲染根布局，客户端会话仍停在游客；整页跳转才能带回服务端会话。
export function LoginSessionReload({ target }: { target: string }) {
  useEffect(() => {
    window.location.replace(target);
  }, [target]);

  return (
    <div className='flex min-h-dvh items-center justify-center px-4'>
      <LoadingStatePanel icon={<LogIn />} loading title='已登录，正在跳转' />
    </div>
  );
}
