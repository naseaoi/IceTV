import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import AuthenticatedRoute from '@/components/AuthenticatedRoute';

export const metadata: Metadata = { title: '观影室' };

export default function PartyLayout({ children }: { children: ReactNode }) {
  return (
    <AuthenticatedRoute activePath='/play' message='请先登录后再进入观影室。'>
      {children}
    </AuthenticatedRoute>
  );
}
