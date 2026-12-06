'use client';

import { useSearchParams } from 'next/navigation';

import { PAGE_CONTAINER_CLASS } from '@/components/page-container';
import PageLayout from '@/components/PageLayout';
import {
  DoubanFilterBar,
  DoubanFilterLoading,
  DoubanInitialFeedLoading,
} from '@/features/douban/components/DoubanFilterBar';
import {
  getDoubanActivePath,
  normalizeDoubanType,
} from '@/features/douban/lib/pageMeta';

export function DoubanPageLoading({
  type,
  categoryId,
}: {
  type: string;
  categoryId: string | null;
}) {
  return (
    <PageLayout activePath={getDoubanActivePath(type, categoryId)}>
      <DoubanFilterBar>
        <DoubanFilterLoading type={type} categoryId={categoryId} />
      </DoubanFilterBar>
      <div className={`${PAGE_CONTAINER_CLASS} pb-8 pt-1 md:pt-6`}>
        <DoubanInitialFeedLoading type={type} categoryId={categoryId} />
      </div>
    </PageLayout>
  );
}

// 路由 loading 不接收查询参数，从地址读取目标分类，导航提交当帧就显示对应筛选与骨架
export default function DoubanRouteLoading() {
  const searchParams = useSearchParams();
  const type = normalizeDoubanType(searchParams.get('type'));
  const categoryId = type === 'custom' ? searchParams.get('c') : null;
  return <DoubanPageLoading type={type} categoryId={categoryId} />;
}
