'use client';

import type { ReactNode } from 'react';

import AuthenticatedRoute from '@/components/AuthenticatedRoute';
import { useAuthSession } from '@/components/AuthProvider';

// 主页及其下的年度报告共用：对游客可见时放行未登录访客，其余沿用统一登录提示
export function ProfileAccessGate({
  guestVisible,
  children,
}: {
  guestVisible: boolean;
  children: ReactNode;
}) {
  const { session } = useAuthSession();
  if (guestVisible && session.status === 'guest') return children;
  return (
    <AuthenticatedRoute activePath='/me' message='请先登录后再查看个人主页。'>
      {children}
    </AuthenticatedRoute>
  );
}
