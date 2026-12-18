'use client';

import type { ReactNode } from 'react';

import DoubanSelector from '@/components/DoubanSelector';
import { PAGE_CONTAINER_CLASS } from '@/components/page-container';
import {
  type BrowseSourceOption,
  CustomCategoryFilter,
} from '@/features/douban/components/CustomCategoryFilter';
import {
  DoubanFeedLoading,
  SourceCategoryLoginPrompt,
} from '@/features/douban/components/DoubanFeedLoading';
import type { CustomCategory } from '@/features/douban/lib/custom-categories';
import type { FeedQuery } from '@/features/douban/lib/feed-query';
import type { SourceCategoryClass } from '@/features/douban/lib/source-category-feed';

const ignoreSelection = () => undefined;

export function DoubanFilterLoading({
  type,
  categories,
  query,
  standalone,
  canAccessSources,
  sourceClasses,
  browseSources = [],
}: {
  type: string;
  categories: CustomCategory[];
  query: FeedQuery;
  standalone: boolean;
  canAccessSources: boolean;
  sourceClasses?: SourceCategoryClass[];
  browseSources?: BrowseSourceOption[];
}) {
  return (
    <div inert aria-hidden='true'>
      {type === 'custom' ? (
        <CustomCategoryFilter
          categories={categories}
          standalone={standalone}
          canAccessSources={canAccessSources}
          source={query.source ?? ''}
          browseSources={browseSources}
          primarySelection={query.primary}
          secondarySelection={query.secondary}
          sourceClasses={sourceClasses}
          onSourceChange={ignoreSelection}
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
  locked,
  redirectPath,
  subtitle,
}: {
  locked: boolean;
  redirectPath: string;
  subtitle: boolean;
}) {
  if (locked) {
    return <SourceCategoryLoginPrompt redirectPath={redirectPath} />;
  }
  return <DoubanFeedLoading subtitle={subtitle} />;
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
