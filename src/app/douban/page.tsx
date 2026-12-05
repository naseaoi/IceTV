import { Suspense } from 'react';

import { DoubanPageClient } from '@/features/douban/components/DoubanPageClient';
import { DoubanPageLoading } from '@/features/douban/components/DoubanPageLoading';
import { normalizeDoubanType } from '@/features/douban/lib/pageMeta';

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
      fallback={<DoubanPageLoading type={type} categoryId={categoryId} />}
    >
      <DoubanPageClient />
    </Suspense>
  );
}
