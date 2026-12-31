'use client';

import { AlertCircle, SearchX } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import AuthenticatedRoute from '@/components/AuthenticatedRoute';
import { useAuthSession } from '@/components/AuthProvider';
import { ListEmptyState } from '@/components/ListState';
import LoadErrorState from '@/components/LoadErrorState';
import PageLayout from '@/components/PageLayout';
import SearchBox from '@/components/SearchBox';
import Spinner from '@/components/Spinner';
import VideoCard from '@/components/VideoCard';
import MobileSearchFilterControls from '@/features/search/components/MobileSearchFilterControls';
import SearchHistory from '@/features/search/components/SearchHistory';
import { SearchResultsLoading } from '@/features/search/components/SearchPageSkeleton';
import SearchResultFilter from '@/features/search/components/SearchResultFilter';
import { VirtualizedSearchGrid } from '@/features/search/components/VirtualizedSearchGrid';
import { useResultEntrance } from '@/features/search/hooks/useResultEntrance';
import {
  FilterState,
  reconcileSearchFilter,
  useSearchAggregation,
} from '@/features/search/hooks/useSearchAggregation';
import {
  clearSearchSnapshotCache,
  useSearchExecution,
} from '@/features/search/hooks/useSearchExecution';
import { useSearchHistory } from '@/features/search/hooks/useSearchHistory';
import { useSearchViewMode } from '@/features/search/hooks/useSearchViewMode';
import {
  SEARCH_CANCEL_BUTTON_CLASS,
  SEARCH_DESKTOP_BAR_CLASS,
  SEARCH_DESKTOP_BAR_ROW_CLASS,
  SEARCH_HISTORY_CONTAINER_CLASS,
  SEARCH_MOBILE_BAR_CLASS,
  SEARCH_MOBILE_BAR_ROW_CLASS,
  SEARCH_MOBILE_FILTER_ROW_CLASS,
  SEARCH_RESULT_STATE_CLASS,
  SEARCH_RESULTS_CONTAINER_CLASS,
} from '@/features/search/lib/search-layout';
import { normalizeSearchQueryInput } from '@/features/search/lib/searchQuery';
import { getContentKind } from '@/lib/content-kind';
import { getDisplayEpisodeCount } from '@/lib/episode-groups';
import type { SearchFailedSource } from '@/lib/search-failed-sources';

const DEFAULT_FILTER_STATE: FilterState = {
  source: 'all',
  contentType: 'all',
  title: 'all',
  year: 'all',
  yearOrder: 'none',
};

function createDefaultFilterState(): FilterState {
  return { ...DEFAULT_FILTER_STATE };
}

function SearchStatus({
  resultCount,
  searching,
  completedSources,
  totalSources,
}: {
  resultCount: number;
  searching: boolean;
  completedSources: number;
  totalSources: number;
}) {
  return (
    <span className='flex shrink-0 items-center gap-2 text-[13px] tabular-nums text-gray-500 dark:text-gray-400'>
      {searching && totalSources > 0 && (
        <span className='flex items-center gap-1.5'>
          <Spinner className='h-3.5 w-3.5 text-brand-500' />
          {completedSources}/{totalSources}
        </span>
      )}
      {(!searching || resultCount > 0) && `${resultCount} 个结果`}
    </span>
  );
}

function SearchEmptyState({ text }: { text: string }) {
  return (
    <ListEmptyState
      icon={<SearchX />}
      label={text}
      className={SEARCH_RESULT_STATE_CLASS}
    />
  );
}

function SearchFailedSourcesNotice({
  sources,
  retrying,
  onRetry,
}: {
  sources: SearchFailedSource[];
  retrying: boolean;
  onRetry: () => void;
}) {
  const names = sources.map((source) => source.name).join('、');
  return (
    <div
      role='status'
      className='mb-4 flex items-center gap-2.5 rounded-xl bg-amber-500/10 py-2 pl-3.5 pr-2 text-[13px] text-amber-700 dark:text-amber-300'
    >
      <AlertCircle aria-hidden='true' className='h-4 w-4 shrink-0' />
      <span className='min-w-0 flex-1 truncate' title={names}>
        {sources.length} 个源搜索失败
        <span className='ml-2 text-amber-700/70 dark:text-amber-300/70'>
          {names}
        </span>
      </span>
      <button
        type='button'
        onClick={onRetry}
        disabled={retrying}
        className='flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium hover:bg-amber-500/15 disabled:cursor-default disabled:hover:bg-transparent'
      >
        {retrying && <Spinner className='h-3.5 w-3.5' />}
        {retrying ? '重试中' : '重试'}
      </button>
    </div>
  );
}

function AuthenticatedSearchPageClient() {
  const router = useRouter();
  const { session } = useAuthSession();
  const canManageSources =
    session.status === 'authenticated' &&
    (session.role === 'owner' || session.role === 'admin');
  const searchParams = useSearchParams();
  const urlQuery = searchParams.get('q') || '';
  const activeSearchQuery = useMemo(
    () => normalizeSearchQueryInput(urlQuery),
    [urlQuery],
  );

  const { history: searchHistory, loading: searchHistoryLoading } =
    useSearchHistory();
  const [searchQuery, setSearchQuery] = useState(activeSearchQuery);
  const [searchFocused, setSearchFocused] = useState(false);

  const [filterAll, setFilterAll] = useState<FilterState>(() =>
    createDefaultFilterState(),
  );
  const [filterAgg, setFilterAgg] = useState<FilterState>(() =>
    createDefaultFilterState(),
  );

  const [viewMode, setViewMode] = useSearchViewMode(activeSearchQuery);

  const {
    error,
    retry,
    isLoading: isSearchLoading,
    setIsLoading,
    showResults,
    setShowResults,
    searchResults,
    totalSources,
    completedSources,
    failedSources,
    retryingFailed,
    retryFailedSources,
    useFluidSearch,
  } = useSearchExecution({
    searchParams,
    viewMode,
    filterAggYearOrder: filterAgg.yearOrder,
    filterAllYearOrder: filterAll.yearOrder,
  });

  const {
    filterOptions,
    filteredAllResults,
    filteredAggResults,
    itemContentKinds,
    getGroupRef,
    isMatchingLoading,
  } = useSearchAggregation({
    searchResults,
    filterAll,
    filterAgg,
    searchQuery: activeSearchQuery,
  });
  const isLoading =
    isSearchLoading || (viewMode === 'agg' && isMatchingLoading);

  useEffect(() => {
    // 宽屏下页面输入框隐藏，聚焦由顶栏输入框的 autoFocus 负责
    !urlQuery && document.getElementById('searchInput')?.focus();
  }, [urlQuery]);

  useEffect(() => {
    if (activeSearchQuery) setSearchQuery(activeSearchQuery);
  }, [activeSearchQuery]);

  useEffect(() => {
    if (!activeSearchQuery) {
      return;
    }

    setFilterAll(createDefaultFilterState());
    setFilterAgg(createDefaultFilterState());
  }, [activeSearchQuery]);

  const searchSettled = !isLoading && !error;
  const allSourcesFailed =
    searchSettled &&
    searchResults.length === 0 &&
    totalSources > 0 &&
    failedSources.length >= totalSources;
  const showFailedSourcesNotice =
    canManageSources &&
    searchSettled &&
    failedSources.length > 0 &&
    !allSourcesFailed;

  const aggregate = viewMode === 'agg';

  const shouldAnimateEntrance = useResultEntrance(
    activeSearchQuery,
    searchResults,
    !(aggregate && isMatchingLoading),
  );

  const changeAggregate = (next: boolean) => {
    if (next)
      setFilterAgg(
        reconcileSearchFilter(filterAgg, filterOptions.categoriesAgg),
      );
    else
      setFilterAll(
        reconcileSearchFilter(filterAll, filterOptions.categoriesAll),
      );
    setViewMode(next ? 'agg' : 'all');
  };
  useEffect(() => {
    if (isMatchingLoading) return;
    const current = aggregate ? filterAgg : filterAll;
    const next = reconcileSearchFilter(
      current,
      aggregate ? filterOptions.categoriesAgg : filterOptions.categoriesAll,
    );
    if (
      next.source !== current.source ||
      next.title !== current.title ||
      next.year !== current.year
    ) {
      if (aggregate) setFilterAgg(next);
      else setFilterAll(next);
    }
  }, [aggregate, filterAgg, filterAll, filterOptions, isMatchingLoading]);
  const resultCount = aggregate
    ? filteredAggResults.length
    : filteredAllResults.length;
  const categories = aggregate
    ? filterOptions.categoriesAgg
    : filterOptions.categoriesAll;
  const filterValues = aggregate ? filterAgg : filterAll;
  const setFilterValues = (values: FilterState) => {
    if (aggregate) {
      setFilterAgg(values);
      setFilterAll((current) => ({
        ...current,
        contentType: values.contentType,
      }));
    } else {
      setFilterAll(values);
      setFilterAgg((current) => ({
        ...current,
        contentType: values.contentType,
      }));
    }
  };

  const resetSearch = () => {
    clearSearchSnapshotCache(searchQuery);
    setSearchQuery('');
    setShowResults(false);
    setIsLoading(false);
    router.replace('/search');
  };

  const cancelSearch = () => {
    (document.activeElement as HTMLElement | null)?.blur();
    if (searchQuery || activeSearchQuery) resetSearch();
  };

  return (
    <PageLayout activePath='/search' mobileHeader={false}>
      {/* 顶栏放不下输入框时由页面提供吸顶搜索栏 */}
      <div
        className={SEARCH_MOBILE_BAR_CLASS}
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
      >
        <div className={SEARCH_MOBILE_BAR_ROW_CLASS}>
          <SearchBox
            variant='page'
            inputId='searchInput'
            value={searchQuery}
            onValueChange={setSearchQuery}
            showHistory={Boolean(activeSearchQuery)}
            onClear={resetSearch}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            className='min-w-0 flex-1'
          />
          {(searchFocused || searchQuery || activeSearchQuery) && (
            <button
              type='button'
              // 保持输入框焦点，避免失焦后按钮先消失吞掉点击
              onMouseDown={(event) => event.preventDefault()}
              onClick={cancelSearch}
              className={`${SEARCH_CANCEL_BUTTON_CLASS} active:opacity-60`}
            >
              取消
            </button>
          )}
        </div>
        {showResults && (
          <div className={SEARCH_MOBILE_FILTER_ROW_CLASS}>
            <MobileSearchFilterControls
              resultCount={isLoading && resultCount === 0 ? null : resultCount}
              categories={categories}
              values={filterValues}
              onChange={(v) => setFilterValues(v as FilterState)}
              aggregate={aggregate}
              onAggregateChange={changeAggregate}
            />
          </div>
        )}
      </div>

      {showResults && error && (
        <LoadErrorState message={error} onRetry={retry} />
      )}
      {showResults ? (
        <>
          <div data-nav-subbar className={SEARCH_DESKTOP_BAR_CLASS}>
            <div className={SEARCH_DESKTOP_BAR_ROW_CLASS}>
              <div className='min-w-0 flex-1'>
                <SearchResultFilter
                  categories={categories}
                  values={filterValues}
                  onChange={(v) => setFilterValues(v as FilterState)}
                />
              </div>
              <SearchStatus
                resultCount={resultCount}
                searching={isLoading && useFluidSearch}
                completedSources={completedSources}
                totalSources={totalSources}
              />
              <label className='flex shrink-0 cursor-pointer select-none items-center gap-2 text-[13px] text-gray-600 dark:text-gray-300'>
                聚合
                <span className='relative'>
                  <input
                    type='checkbox'
                    className='peer sr-only'
                    checked={aggregate}
                    onChange={() => changeAggregate(!aggregate)}
                  />
                  <span className='block h-5 w-9 rounded-full bg-gray-300 transition-colors peer-checked:bg-brand-500 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/40 dark:bg-gray-600' />
                  <span className='absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4' />
                </span>
              </label>
            </div>
          </div>

          <div className={SEARCH_RESULTS_CONTAINER_CLASS}>
            {showFailedSourcesNotice && (
              <SearchFailedSourcesNotice
                sources={failedSources}
                retrying={retryingFailed}
                onRetry={retryFailedSources}
              />
            )}
            {resultCount === 0 ? (
              isLoading || (allSourcesFailed && retryingFailed) ? (
                <SearchResultsLoading />
              ) : error &&
                searchResults.length === 0 ? null : allSourcesFailed ? (
                <LoadErrorState
                  message='搜索失败'
                  onRetry={retryFailedSources}
                />
              ) : (
                <SearchEmptyState
                  text={
                    searchResults.length === 0
                      ? '未找到相关结果'
                      : '当前筛选无结果'
                  }
                />
              )
            ) : aggregate ? (
              <VirtualizedSearchGrid
                key='search-results-agg'
                items={filteredAggResults}
                getKey={(item) => `agg-${item.mapKey}`}
                renderItem={(item) => {
                  const singleSourceItem =
                    item.group.length === 1 ? item.group[0] : null;

                  return (
                    <VideoCard
                      ref={getGroupRef(item.mapKey)}
                      id={singleSourceItem?.id}
                      source={singleSourceItem?.source}
                      source_name={singleSourceItem?.source_name}
                      from='search'
                      animateEntrance={shouldAnimateEntrance(item.group)}
                      isAggregate={true}
                      title={item.title}
                      poster={item.poster}
                      year={item.year}
                      episodes={item.stats.episodes}
                      source_names={item.stats.source_names}
                      douban_id={item.stats.douban_id}
                      query={
                        activeSearchQuery !== item.title
                          ? activeSearchQuery
                          : ''
                      }
                      type={item.type}
                      aggregateGroup={item.group}
                      portraitHint={item.group.some(
                        (candidate) =>
                          (itemContentKinds.get(candidate) ??
                            getContentKind(candidate)) !== 'film',
                      )}
                    />
                  );
                }}
              />
            ) : (
              <VirtualizedSearchGrid
                key='search-results-all'
                items={filteredAllResults}
                getKey={(item) => `all-${item.source}-${item.id}`}
                renderItem={(item) => {
                  const episodeCount = getDisplayEpisodeCount(item);
                  return (
                    <VideoCard
                      id={item.id}
                      title={item.title}
                      poster={item.poster}
                      episodes={episodeCount}
                      source={item.source}
                      source_name={item.source_name}
                      douban_id={item.douban_id}
                      query={
                        activeSearchQuery !== item.title
                          ? activeSearchQuery
                          : ''
                      }
                      year={item.year}
                      from='search'
                      animateEntrance={shouldAnimateEntrance([item])}
                      portraitHint={
                        (itemContentKinds.get(item) ?? getContentKind(item)) !==
                        'film'
                      }
                      aggregateGroup={[item]}
                      type={episodeCount > 1 ? 'tv' : 'movie'}
                    />
                  );
                }}
              />
            )}
          </div>
        </>
      ) : (
        <div className={SEARCH_HISTORY_CONTAINER_CLASS}>
          <SearchHistory
            searchHistory={searchHistory}
            setSearchQuery={setSearchQuery}
            loading={searchHistoryLoading}
          />
        </div>
      )}
    </PageLayout>
  );
}

export default function SearchPageClient() {
  return (
    <AuthenticatedRoute
      activePath='/search'
      message='请先登录后再使用搜索功能。'
      mobileHeader={{ title: '搜索', showBack: false }}
    >
      <AuthenticatedSearchPageClient />
    </AuthenticatedRoute>
  );
}
