'use client';

import { useSearchParams } from 'next/navigation';

import { useAuthSession } from '@/components/AuthProvider';
import { PAGE_CONTAINER_CLASS } from '@/components/page-container';
import PageLayout from '@/components/PageLayout';
import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import { SourceCategoryLoginPrompt } from '@/features/douban/components/DoubanFeedLoading';
import {
  DoubanFilterBar,
  DoubanFilterLoading,
  DoubanInitialFeedLoading,
} from '@/features/douban/components/DoubanFilterBar';
import {
  findSourceCategory,
  getCustomCategoryId,
  isSourceCategoryLocked,
  resolveCustomSelectorOptions,
  scopeCustomCategories,
} from '@/features/douban/lib/custom-categories';
import { getInitialFeedQuery } from '@/features/douban/lib/feed-store';
import {
  getDoubanActivePath,
  normalizeDoubanType,
} from '@/features/douban/lib/pageMeta';
import { getKnownSourceClasses } from '@/features/douban/lib/source-category-feed';

export function DoubanPageLoading({
  type,
  categoryId,
}: {
  type: string;
  categoryId: string | null;
}) {
  const { session } = useAuthSession();
  const isAuthenticated = session.status === 'authenticated';
  const {
    CUSTOM_CATEGORIES: allCategories,
    SOURCE_BROWSE,
    SOURCE_BROWSE_AVAILABLE,
  } = useRuntimeConfig();
  const categories = scopeCustomCategories(allCategories, categoryId);
  // 与 useDoubanFeed 同一口径：源站浏览只在登录后的合并入口提供
  const browseSources =
    type === 'custom' && !categoryId && isAuthenticated
      ? (SOURCE_BROWSE ?? [])
      : [];
  const query = getInitialFeedQuery(
    type,
    categories,
    browseSources.map((item) => item.key),
  );
  const sourceCategory =
    type === 'custom' && !query.source
      ? findSourceCategory(categories, query.primary)
      : undefined;
  const sourceClasses = sourceCategory
    ? getKnownSourceClasses(sourceCategory.query)
    : undefined;
  const sourceCategoryLocked = isSourceCategoryLocked(
    type,
    categories,
    query.primary,
    categoryId,
    isAuthenticated,
    SOURCE_BROWSE_AVAILABLE,
  );
  const showFilterBar =
    type !== 'custom' ||
    browseSources.length > 0 ||
    resolveCustomSelectorOptions({
      categories,
      primarySelection: query.primary,
      standalone: !!categoryId,
      canAccessSources: isAuthenticated,
      sourceClasses,
    }) !== null;
  // 同名频道的入口指向组内首条，与 DoubanPageClient 一致在加载阶段即高亮对应顶栏项
  const activeCategoryId =
    categoryId && categories[0]
      ? getCustomCategoryId(categories[0])
      : categoryId;

  const filterBar = showFilterBar && (
    <DoubanFilterBar>
      <DoubanFilterLoading
        type={type}
        categories={categories}
        query={query}
        standalone={!!categoryId}
        canAccessSources={isAuthenticated}
        sourceClasses={sourceClasses}
        browseSources={browseSources}
      />
    </DoubanFilterBar>
  );

  return (
    <PageLayout activePath={getDoubanActivePath(type, activeCategoryId)}>
      {sourceCategoryLocked ? (
        <SourceCategoryLoginPrompt
          redirectPath={getDoubanActivePath(type, categoryId)}
          filterBar={filterBar}
        />
      ) : (
        <>
          {filterBar}
          <div className={`${PAGE_CONTAINER_CLASS} pb-8 pt-1 md:pt-6`}>
            <DoubanInitialFeedLoading
              locked={false}
              redirectPath={getDoubanActivePath(type, categoryId)}
              subtitle={Boolean(sourceCategory || query.source)}
            />
          </div>
        </>
      )}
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
