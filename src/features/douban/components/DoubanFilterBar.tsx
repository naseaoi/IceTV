'use client';

import type { ReactNode } from 'react';

import DoubanCustomSelector from '@/components/DoubanCustomSelector';
import DoubanSelector from '@/components/DoubanSelector';
import { PAGE_CONTAINER_CLASS } from '@/components/page-container';
import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import { DoubanFeedLoading } from '@/features/douban/components/DoubanFeedLoading';
import {
  findSourceCategory,
  scopeCustomCategories,
} from '@/features/douban/lib/custom-categories';
import { getInitialFeedQuery } from '@/features/douban/lib/feed-store';
import { getKnownSourceClasses } from '@/features/douban/lib/source-category-feed';

const ignoreSelection = () => undefined;

export function DoubanFilterLoading({
  type,
  categoryId = null,
}: {
  type: string;
  categoryId?: string | null;
}) {
  const { CUSTOM_CATEGORIES: allCategories } = useRuntimeConfig();
  const categories = scopeCustomCategories(allCategories, categoryId);
  const query = getInitialFeedQuery(type, categories);
  const sourceCategory =
    type === 'custom'
      ? findSourceCategory(categories, query.primary)
      : undefined;
  return (
    <div inert aria-hidden='true'>
      {type === 'custom' ? (
        <DoubanCustomSelector
          customCategories={categories}
          sourceClasses={
            sourceCategory ? getKnownSourceClasses(sourceCategory.query) : []
          }
          standalone={!!categoryId}
          primarySelection={query.primary}
          secondarySelection={query.secondary}
          onPrimaryChange={ignoreSelection}
          onSecondaryChange={ignoreSelection}
        />
      ) : (
        <DoubanSelector
          type={type as 'movie' | 'tv' | 'show' | 'anime'}
          primarySelection={query.primary}
          secondarySelection={query.secondary}
          multiLevelValues={query.filters}
          selectedWeekday={query.weekday}
          onPrimaryChange={ignoreSelection}
          onSecondaryChange={ignoreSelection}
          onMultiLevelChange={ignoreSelection}
          onWeekdayChange={ignoreSelection}
        />
      )}
    </div>
  );
}

export function DoubanInitialFeedLoading({
  type,
  categoryId = null,
}: {
  type: string;
  categoryId?: string | null;
}) {
  const { CUSTOM_CATEGORIES: allCategories } = useRuntimeConfig();
  const categories = scopeCustomCategories(allCategories, categoryId);
  const query = getInitialFeedQuery(type, categories);
  const isSourceCategory =
    type === 'custom' && Boolean(findSourceCategory(categories, query.primary));
  return <DoubanFeedLoading subtitle={isSourceCategory} />;
}

// 桌面端吸附在顶栏下方，底色与顶栏实底态一致；移动端顶栏会随滚动收起，筛选行随内容滚动
export function DoubanFilterBar({ children }: { children: ReactNode }) {
  return (
    <div
      data-nav-subbar
      className='md:sticky md:top-16 md:z-30 md:border-b md:border-gray-200/70 md:bg-gray-50 md:dark:border-white/[0.06] md:dark:bg-gray-950'
    >
      <div className={`${PAGE_CONTAINER_CLASS} py-3 md:min-h-[60px]`}>
        {children}
      </div>
    </div>
  );
}
