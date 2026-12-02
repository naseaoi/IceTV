import type { Metadata } from 'next';
import { ReactNode } from 'react';

import AuthenticatedRoute from '@/components/AuthenticatedRoute';
import { PlayDocumentTitleProvider } from '@/features/play/components/PlayDocumentTitle';

// 播放标题由客户端详情与集数驱动，React <title> 独占节点，避免路由恢复时 metadata 覆盖。
export const metadata: Metadata = { title: null };

export default function PlayLayout({ children }: { children: ReactNode }) {
  return (
    <PlayDocumentTitleProvider>
      <AuthenticatedRoute
        activePath='/play'
        contentMode='player'
        message='请先登录后再播放内容。'
        showDesktopBack
      >
        {children}
      </AuthenticatedRoute>
    </PlayDocumentTitleProvider>
  );
}
