import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import AuthenticatedRoute from '@/components/AuthenticatedRoute';
import { LIST_PLAZA_ROUTE } from '@/components/channel-nav';

export const metadata: Metadata = { title: '观影室' };

export default function PartyPlazaLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <AuthenticatedRoute
      activePath={LIST_PLAZA_ROUTE}
      message='请先登录后再查看观影室。'
    >
      {children}
    </AuthenticatedRoute>
  );
}
