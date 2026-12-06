'use client';

import { LockKeyhole } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

import { useAuthSession } from '@/components/AuthProvider';
import { CoverLoadingImmediateContext } from '@/components/cover-image-context';
import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import DoubanCustomSelector from '@/components/DoubanCustomSelector';
import DoubanSelector from '@/components/DoubanSelector';
import LoadErrorState from '@/components/LoadErrorState';
import LoadingStatePanel from '@/components/LoadingStatePanel';
import { MODAL_PRIMARY_BUTTON_CLASS } from '@/components/modals/modal-styles';
import { PAGE_CONTAINER_CLASS } from '@/components/page-container';
import PageLayout from '@/components/PageLayout';
import PosterCard from '@/components/PosterCard';
import Spinner from '@/components/Spinner';
import VideoCard from '@/components/VideoCard';
import { VirtualizedGrid } from '@/components/VirtualizedGrid';
import { DoubanFeedLoading } from '@/features/douban/components/DoubanFeedLoading';
import { DoubanFilterBar } from '@/features/douban/components/DoubanFilterBar';
import { useDoubanFeed } from '@/features/douban/hooks/useDoubanFeed';
import { useInfiniteScroll } from '@/features/douban/hooks/useInfiniteScroll';
import {
  findSourceCategory,
  getCustomCategoryId,
  getCustomCategoryName,
} from '@/features/douban/lib/custom-categories';
import {
  DOUBAN_GRID_CLASS,
  DOUBAN_GRID_ITEM_CLASS,
  DOUBAN_GRID_LAYOUT,
  DOUBAN_GRID_WITH_SUBTITLE_LAYOUT,
  DOUBAN_GRID_WRAPPER_CLASS,
} from '@/features/douban/lib/grid-layout';
import {
  getDoubanActivePath,
  getDoubanPageTitle,
  normalizeDoubanType,
} from '@/features/douban/lib/pageMeta';
import {
  getKnownSourceClasses,
  isSourceFeedItem,
} from '@/features/douban/lib/source-category-feed';
import { getContentKind } from '@/lib/content-kind';

function SourceCategoryLoginPrompt({ redirectPath }: { redirectPath: string }) {
  return (
    <div className='flex justify-center px-4 py-16'>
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
  );
}

export function DoubanPageClient() {
  const searchParams = useSearchParams();
  const type = normalizeDoubanType(searchParams.get('type'));
  const categoryId = type === 'custom' ? searchParams.get('c') : null;
  const { session } = useAuthSession();

  const {
    doubanData,
    loading,
    hasMore,
    isLoadingMore,
    primarySelection,
    secondarySelection,
    multiLevelValues,
    selectedWeekday,
    customCategories,
    sourceCategoryLocked,
    handlePrimaryChange,
    handleSecondaryChange,
    handleMultiLevelChange,
    handleWeekdayChange,
    loadNextPage,
    loadFailed,
    retryLoad,
    calendarStale,
  } = useDoubanFeed(type, categoryId, session.status === 'authenticated');
  const sourceCategory =
    type === 'custom'
      ? findSourceCategory(customCategories, primarySelection)
      : undefined;
  const categoryLabels = sourceCategory
    ? [
        sourceCategory.name,
        getKnownSourceClasses(sourceCategory.query).find(
          (category) => String(category.id) === secondarySelection,
        )?.name,
      ]
        .filter(Boolean)
        .join(',')
    : undefined;
  const hasSubtitle =
    doubanData.length > 0
      ? isSourceFeedItem(doubanData[0])
      : Boolean(sourceCategory);
  const pageTitle =
    categoryId && customCategories[0]
      ? getCustomCategoryName(customCategories[0])
      : getDoubanPageTitle(type);

  // 同名频道的入口指向组内首条，用组内其他成员的地址进入时也要高亮该入口
  const activeCategoryId =
    categoryId && customCategories[0]
      ? getCustomCategoryId(customCategories[0])
      : categoryId;

  const canLoadMore =
    hasMore && !loadFailed && !calendarStale && !isLoadingMore && !loading;
  // 续页会接着补位时，最后一行的空位先放骨架，首页不满一屏也不会在右下角露出缺口
  const lastRowPlaceholder =
    hasMore && !loadFailed && !calendarStale ? (
      <DoubanCardSkeleton subtitle={hasSubtitle} />
    ) : undefined;

  const selectorNode =
    type !== 'custom' ? (
      <DoubanSelector
        type={type as 'movie' | 'tv' | 'show' | 'anime'}
        primarySelection={primarySelection}
        secondarySelection={secondarySelection}
        multiLevelValues={multiLevelValues}
        selectedWeekday={selectedWeekday}
        onPrimaryChange={handlePrimaryChange}
        onSecondaryChange={handleSecondaryChange}
        onMultiLevelChange={handleMultiLevelChange}
        onWeekdayChange={handleWeekdayChange}
      />
    ) : (
      <DoubanCustomSelector
        customCategories={customCategories}
        sourceClasses={
          sourceCategory ? getKnownSourceClasses(sourceCategory.query) : []
        }
        standalone={!!categoryId}
        primarySelection={primarySelection}
        secondarySelection={secondarySelection}
        onPrimaryChange={handlePrimaryChange}
        onSecondaryChange={handleSecondaryChange}
      />
    );

  const loadingRef = useInfiniteScroll<HTMLDivElement>({
    enabled: canLoadMore,
    onLoadMore: loadNextPage,
  });

  return (
    <PageLayout activePath={getDoubanActivePath(type, activeCategoryId)}>
      <h1 className='sr-only'>{pageTitle}</h1>
      <DoubanFilterBar>{selectorNode}</DoubanFilterBar>

      <div className={`${PAGE_CONTAINER_CLASS} pb-8 pt-1 md:pt-6`}>
        <div className={DOUBAN_GRID_WRAPPER_CLASS}>
          {sourceCategoryLocked ? (
            <SourceCategoryLoginPrompt
              redirectPath={`/douban?${searchParams.toString()}`}
            />
          ) : loading ? (
            <DoubanFeedLoading subtitle={hasSubtitle} />
          ) : (
            <CoverLoadingImmediateContext.Provider value>
              <VirtualizedGrid
                items={doubanData}
                getKey={(item) => item.id}
                renderItem={(item) =>
                  isSourceFeedItem(item) ? (
                    <VideoCard
                      id={item.id}
                      source={item.source}
                      title={item.title}
                      poster={item.poster}
                      year={item.year}
                      episodes={item.episodes}
                      from='search'
                      animateEntrance={false}
                      categoryLabels={categoryLabels}
                      portraitHint={
                        getContentKind({ type_name: sourceCategory?.name }) !==
                        'film'
                      }
                      type={item.episodes > 1 ? 'tv' : 'movie'}
                    />
                  ) : (
                    <PosterCard
                      title={item.title}
                      poster={item.poster}
                      doubanId={Number(item.id)}
                      rate={item.rate}
                      year={item.year}
                      type={type === 'movie' ? 'movie' : ''}
                      isBangumi={
                        type === 'anime' && primarySelection === '每日放送'
                      }
                    />
                  )
                }
                layout={
                  hasSubtitle
                    ? DOUBAN_GRID_WITH_SUBTITLE_LAYOUT
                    : DOUBAN_GRID_LAYOUT
                }
                fallbackClassName={DOUBAN_GRID_CLASS}
                fallbackItemClassName={DOUBAN_GRID_ITEM_CLASS}
                lastRowPlaceholder={lastRowPlaceholder}
              />
            </CoverLoadingImmediateContext.Provider>
          )}
        </div>

        {!loading && (loadFailed || calendarStale) && (
          <LoadErrorState onRetry={retryLoad} />
        )}

        {hasMore && !loading && !loadFailed && !calendarStale && (
          <div
            ref={loadingRef}
            className='flex h-24 items-center justify-center'
            data-can-load-more={canLoadMore ? 'true' : 'false'}
          >
            {isLoadingMore && (
              <Spinner
                className='h-5 w-5 text-gray-400 dark:text-gray-500'
                label='加载中'
              />
            )}
          </div>
        )}

        {!hasMore && !loadFailed && !calendarStale && doubanData.length > 0 && (
          <div className='mt-6 flex items-center gap-4 py-10 text-xs text-gray-400 dark:text-gray-500'>
            <span className='h-px flex-1 bg-gray-200 dark:bg-white/[0.06]' />
            已加载全部
            <span className='h-px flex-1 bg-gray-200 dark:bg-white/[0.06]' />
          </div>
        )}

        {!loading &&
          !loadFailed &&
          !calendarStale &&
          doubanData.length === 0 && (
            <div className='py-24 text-center text-sm text-gray-500 dark:text-gray-400'>
              暂无相关内容
            </div>
          )}
      </div>
    </PageLayout>
  );
}
