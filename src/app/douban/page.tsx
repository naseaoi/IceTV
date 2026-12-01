import { Suspense } from 'react';

import { PAGE_CONTAINER_CLASS } from '@/components/page-container';
import PageLayout from '@/components/PageLayout';
import { DoubanFeedLoading } from '@/features/douban/components/DoubanFeedLoading';
import {
  DoubanFilterBar,
  DoubanFilterLoading,
} from '@/features/douban/components/DoubanFilterBar';
import { DoubanPageClient } from '@/features/douban/components/DoubanPageClient';
import {
  getDoubanActivePath,
  normalizeDoubanType,
} from '@/features/douban/lib/pageMeta';

function DoubanPageFallback({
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
        <DoubanFeedLoading />
      </div>
    </PageLayout>
  );
}

export default async function DoubanPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string | string[]; c?: string | string[] }>;
}) {
  const params = await searchParams;
  const type = normalizeDoubanType(params.type);
  const categoryId =
    type === 'custom' && typeof params.c === 'string' ? params.c : null;

  return (
    <Suspense
      fallback={<DoubanPageFallback type={type} categoryId={categoryId} />}
    >
      <DoubanPageClient />
    </Suspense>
  );
}
