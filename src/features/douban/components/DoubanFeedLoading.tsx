import { LockKeyhole } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import LoadingStatePanel from '@/components/LoadingStatePanel';
import { MODAL_PRIMARY_BUTTON_CLASS } from '@/components/modals/modal-styles';
import { PAGE_VIEWPORT_CLASS } from '@/components/page-container';
import {
  DOUBAN_GRID_CLASS,
  DOUBAN_SKELETON_CLIP_CLASS,
  DOUBAN_SKELETON_COUNT,
} from '@/features/douban/lib/grid-layout';

export function SourceCategoryLoginPrompt({
  redirectPath,
  filterBar,
}: {
  redirectPath: string;
  filterBar?: ReactNode;
}) {
  return (
    <div className={PAGE_VIEWPORT_CLASS}>
      {filterBar}
      <div className='flex flex-1 items-center justify-center px-4 py-12'>
        <LoadingStatePanel
          icon={<LockKeyhole />}
          iconKey='lock'
          tone='neutral'
          title='需要登录'
          message='登录后即可浏览该分类。'
        >
          <div className='flex justify-center'>
            <Link
              href={`/login?redirect=${encodeURIComponent(redirectPath)}`}
              className={MODAL_PRIMARY_BUTTON_CLASS}
            >
              前往登录
            </Link>
          </div>
        </LoadingStatePanel>
      </div>
    </div>
  );
}

export function DoubanFeedLoading({
  subtitle = false,
}: {
  subtitle?: boolean;
}) {
  return (
    <div
      data-douban-feed-loading
      className={`${DOUBAN_GRID_CLASS} ${DOUBAN_SKELETON_CLIP_CLASS}`}
      role='status'
      aria-label='正在加载'
    >
      {Array.from({ length: DOUBAN_SKELETON_COUNT }, (_, index) => (
        <DoubanCardSkeleton key={index} subtitle={subtitle} />
      ))}
    </div>
  );
}
