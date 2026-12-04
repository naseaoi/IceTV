import {
  ArrowLeftRight,
  Heart,
  LayoutGrid,
  MessageSquare,
  Smartphone,
  Star,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import React, {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import MobileSheet from '@/components/mobile/MobileSheet';
import {
  PLAYER_PANEL_INSET_CLASS,
  PLAYER_PANEL_SURFACE_CLASS,
  PlayerPanelContent,
} from '@/components/PlayerPanelTabBar';
import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import SkeletonText from '@/components/SkeletonText';
import Spinner from '@/components/Spinner';
import {
  EpisodeProgressMark,
  getEpisodeProgressLabel,
} from '@/features/play/components/EpisodeSelector/EpisodeProgressMark';
import {
  DETAIL_SCROLL_ATTR,
  EpisodesTab,
} from '@/features/play/components/EpisodeSelector/EpisodesTab';
import type { InfoRating } from '@/features/play/components/EpisodeSelector/InfoTab';
import {
  DESKTOP_DETAIL_SCROLL_CLASS,
  DESKTOP_INFO_BODY_CLASS,
  DESKTOP_INFO_COVER_LARGE_CLASS,
  INFO_COVER_CLASS,
  INFO_HEADER_ROW_CLASS,
  INFO_HEADER_TEXT_CLASS,
  INFO_META_LINE_CLASS,
  INFO_RATING_LINE_CLASS,
  INFO_RATING_TEXT_CLASS,
} from '@/features/play/components/EpisodeSelector/layout';
import { SectionTitle } from '@/features/play/components/EpisodeSelector/SectionTitle';
import { TabBar } from '@/features/play/components/EpisodeSelector/TabBar';
import { useDoubanSubject } from '@/features/play/hooks/useDoubanSubject';
import type { DanmakuReloadHandler } from '@/features/play/lib/danmaku/types';
import type { EpisodeProgressView } from '@/features/play/lib/episodeProgress';
import type { SourcePlaybackDisplay } from '@/features/play/lib/playTypes';
import type { VideoInfo } from '@/features/play/lib/sourceProbeStore';
import { useVideoReviews } from '@/features/reviews/hooks/useVideoReviews';
import { MOBILE_QUERY } from '@/hooks/useIsMobileViewport';
import { useVerticalScrollEdgeFade } from '@/hooks/useVerticalScrollEdgeFade';
import { getVerticalScrollMaskStyle } from '@/lib/scroll-edge-fade';
import {
  collapseSourcesForDisplay,
  getSourceBundle,
} from '@/lib/source-bundle';
import { normalizeWorkTitle } from '@/lib/source-match';
import { SearchResult } from '@/lib/types';

const infoSkeletonLineWidths = [
  'w-full',
  'w-[96%]',
  'w-[92%]',
  'w-[98%]',
  'w-[88%]',
  'w-[94%]',
  'w-[84%]',
  'w-[90%]',
  'w-[72%]',
];

function EpisodeTabLoading() {
  return (
    <div className='flex min-h-0 flex-1 items-center justify-center p-6 text-sm text-gray-500 dark:text-gray-400'>
      加载中...
    </div>
  );
}

function InfoTabLoading({
  layout = 'mobile',
  withEpisodes = false,
}: {
  layout?: 'mobile' | 'desktop';
  withEpisodes?: boolean;
}) {
  const desktop = layout === 'desktop';
  const coverClass = !desktop
    ? INFO_COVER_CLASS
    : withEpisodes
      ? INFO_COVER_CLASS
      : DESKTOP_INFO_COVER_LARGE_CLASS;
  const headerRow = (
    <div className={`flex-shrink-0 ${INFO_HEADER_ROW_CLASS}`}>
      <div className={`skeleton flex-shrink-0 rounded-lg ${coverClass}`} />
      <div className={INFO_HEADER_TEXT_CLASS}>
        <div className='space-y-1.5'>
          <SkeletonText
            className='text-lg leading-snug'
            barClassName='h-4 w-2/3 rounded-md'
          />
          <SkeletonText
            className={INFO_META_LINE_CLASS}
            barClassName='h-3 w-1/3 rounded'
          />
          <SkeletonText
            className={INFO_META_LINE_CLASS}
            barClassName='h-3 w-1/4 rounded'
          />
          <div className='skeleton h-5 w-1/2 rounded' />
          <div className={INFO_RATING_LINE_CLASS}>
            <SkeletonText
              className={INFO_RATING_TEXT_CLASS}
              barClassName='h-3.5 w-24 rounded'
            />
          </div>
        </div>
        <div className='flex h-7 items-center gap-5'>
          {desktop && <div className='skeleton h-3.5 w-12 rounded' />}
          <div className='skeleton h-3.5 w-14 rounded' />
        </div>
      </div>
    </div>
  );
  const lineWidths =
    desktop && withEpisodes
      ? infoSkeletonLineWidths.slice(0, 3)
      : infoSkeletonLineWidths;
  const lines = (
    <div className='flex min-h-0 flex-col overflow-hidden'>
      {lineWidths.map((widthClass, index) => (
        <SkeletonText
          key={index}
          className='shrink-0 text-[13px] leading-[1.8]'
          barClassName={`h-3.5 rounded ${widthClass}`}
        />
      ))}
    </div>
  );

  return (
    <div
      data-play-detail-skeleton
      className={
        desktop
          ? DESKTOP_INFO_BODY_CLASS
          : `flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-hidden py-5 ${PLAYER_PANEL_INSET_CLASS}`
      }
    >
      {headerRow}
      {lines}
    </div>
  );
}

function pickDoubanId(
  candidates: SearchResult[],
  targetTitle: string,
  totalEpisodes: number,
) {
  const normalizedTarget = normalizeWorkTitle(targetTitle);
  if (!normalizedTarget) return 0;

  const counts = new Map<number, number>();
  for (const candidate of candidates) {
    const doubanId = candidate.douban_id || 0;
    if (doubanId <= 0) continue;
    if (normalizeWorkTitle(candidate.title) !== normalizedTarget) {
      continue;
    }

    const episodeCount = Math.max(
      candidate.episodes?.length || 0,
      candidate.episodes_titles?.length || 0,
    );
    if (
      totalEpisodes > 0 &&
      episodeCount > 0 &&
      episodeCount !== totalEpisodes
    ) {
      continue;
    }

    counts.set(doubanId, (counts.get(doubanId) || 0) + 1);
  }

  let selected = 0;
  let selectedCount = 0;
  counts.forEach((count, doubanId) => {
    if (count > selectedCount) {
      selected = doubanId;
      selectedCount = count;
    }
  });
  return selected;
}

const InfoTab = lazy(() =>
  import('@/features/play/components/EpisodeSelector/InfoTab').then((mod) => ({
    default: mod.InfoTab,
  })),
);
const SourcesTab = dynamic(
  () =>
    import('@/features/play/components/EpisodeSelector/SourcesTab').then(
      (mod) => mod.SourcesTab,
    ),
  { loading: EpisodeTabLoading },
);
const DanmakuTab = dynamic(
  () =>
    import('@/features/play/components/EpisodeSelector/DanmakuTab').then(
      (mod) => mod.DanmakuTab,
    ),
  { loading: EpisodeTabLoading },
);
const ReviewsTab = dynamic(
  () =>
    import('@/features/play/components/EpisodeSelector/ReviewsTab').then(
      (mod) => mod.ReviewsTab,
    ),
  { loading: EpisodeTabLoading },
);

interface EpisodeSelectorProps {
  totalEpisodes: number;
  episodes_titles: string[];
  episodesPerPage?: number;
  value?: number;
  onChange?: (episodeNumber: number) => void;
  onSourceChange?: (source: string, id: string, title: string) => void;
  currentSource?: string;
  currentId?: string;
  sourcePlaybackDisplay?: SourcePlaybackDisplay;
  videoTitle?: string;
  searchKeyword?: string;
  availableSources?: SearchResult[];
  sourceSearchLoading?: boolean;
  sourceSearchError?: string | null;
  precomputedVideoInfo?: Map<string, VideoInfo>;
  detail?: SearchResult | null;
  detailLoading?: boolean;
  videoYear?: string;
  favorited?: boolean;
  favoriteStatus?: 'loading' | 'error';
  onToggleFavorite?: () => void;
  videoCover?: string;
  videoDoubanId?: number;
  onSourceDetailFetched?: (updated: SearchResult) => void;
  onAddSources?: (newSources: SearchResult[]) => void;
  onDanmakuReload?: DanmakuReloadHandler;
  onDanmakuHeatmapChange?: (enabled: boolean) => void;
  /** 递增时打开换源面板（播放失败提示里的「选择其他源」或竖屏沉浸换源） */
  openSourcesRequest?: number;
  /** 递增时打开选集面板（竖屏沉浸底部选集栏） */
  openEpisodesRequest?: number;
  /** 递增时打开评价面板（竖屏沉浸右侧评价按钮） */
  openReviewsRequest?: number;
  /** 递增时打开弹幕设置面板（竖屏沉浸底部弹幕设置按钮） */
  openDanmakuRequest?: number;
  /** 处于竖屏沉浸模式（宽屏下仍通过底部面板响应打开请求） */
  immersive?: boolean;
  /** 点击移动端操作行「竖屏播放」按钮进入竖屏沉浸模式 */
  onEnterVertical?: () => void;
  /** 每集观看进度，下标为集索引 */
  episodeProgress?: (EpisodeProgressView | null)[];
}

type MobileSheetKey = 'episodes' | 'sources' | 'danmaku' | 'reviews';
type DesktopTabKey = 'main' | 'sources' | 'danmaku' | 'reviews';

export const MOBILE_EPISODE_STRIP_SIZE = 50;
const MOBILE_EPISODE_STRIP_LEADING = 24;
// 自动滚动时让当前集落在左侧第 4 个位置附近，左侧仍可见前 3 集
const MOBILE_EPISODE_STRIP_TARGET_OFFSET = 3;

export function buildMobileEpisodeStrip(
  totalEpisodes: number,
  value: number,
): number[] {
  if (totalEpisodes <= 1) {
    return [];
  }

  const current = Math.min(Math.max(1, value), totalEpisodes);
  const maxStart = Math.max(1, totalEpisodes - MOBILE_EPISODE_STRIP_SIZE + 1);
  const start = Math.min(
    Math.max(1, current - MOBILE_EPISODE_STRIP_LEADING),
    maxStart,
  );
  const end = Math.min(totalEpisodes, start + MOBILE_EPISODE_STRIP_SIZE - 1);
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

const EpisodeSelector: React.FC<EpisodeSelectorProps> = ({
  totalEpisodes,
  episodes_titles,
  episodesPerPage = 50,
  value = 1,
  onChange,
  onSourceChange,
  currentSource,
  currentId,
  sourcePlaybackDisplay,
  episodeProgress,
  videoTitle,
  searchKeyword,
  availableSources = [],
  sourceSearchLoading = false,
  sourceSearchError = null,
  precomputedVideoInfo,
  detail = null,
  detailLoading = false,
  videoYear = '',
  favorited = false,
  favoriteStatus,
  onToggleFavorite,
  videoCover = '',
  videoDoubanId = 0,
  onSourceDetailFetched,
  onAddSources,
  onDanmakuReload,
  onDanmakuHeatmapChange,
  openSourcesRequest = 0,
  openEpisodesRequest = 0,
  openReviewsRequest = 0,
  openDanmakuRequest = 0,
  immersive = false,
  onEnterVertical,
}) => {
  const runtimeConfig = useRuntimeConfig();
  const danmakuEnabled = runtimeConfig.ENABLE_DANMAKU;

  const variantSources = useMemo(() => {
    if (!detail) {
      return [];
    }

    return getSourceBundle(detail);
  }, [detail]);

  const resolvedDoubanId = useMemo(() => {
    if (videoDoubanId > 0) return videoDoubanId;
    if (detail?.douban_id && detail.douban_id > 0) return detail.douban_id;

    return pickDoubanId(
      [detail, ...variantSources, ...availableSources].filter(
        Boolean,
      ) as SearchResult[],
      detail?.title || videoTitle || '',
      totalEpisodes,
    );
  }, [
    availableSources,
    detail,
    totalEpisodes,
    variantSources,
    videoDoubanId,
    videoTitle,
  ]);

  // 单集且无其他版本时只有一个「正片」按钮，不提供选择意义；
  // 加载中集数未知时不画选集骨架，免得电影加载完后选集区闪现又消失
  const hasEpisodesTab = totalEpisodes > 1 || variantSources.length > 1;

  // 消息面板的评价详情可带 tab=reviews 进入，直接展示评价。参数打开面板后即从地址移除，
  // 否则换源同步地址时参数串变化会再次抢回评价；播放页之间跳转不会重新挂载，再次带参进入仍能触发
  const searchParams = useSearchParams();
  const reviewsRequest =
    searchParams.get('tab') === 'reviews' ? searchParams.toString() : null;
  const [mobileSheet, setMobileSheet] = useState<MobileSheetKey | null>(null);
  const [desktopTab, setDesktopTab] = useState<DesktopTabKey>(
    reviewsRequest ? 'reviews' : 'main',
  );
  useEffect(() => {
    if (!reviewsRequest) return;
    setDesktopTab('reviews');
    if (window.matchMedia(MOBILE_QUERY).matches) setMobileSheet('reviews');
    const url = new URL(window.location.href);
    url.searchParams.delete('tab');
    window.history.replaceState(null, '', url);
  }, [reviewsRequest]);
  const immersiveRef = useRef(immersive);
  useEffect(() => {
    const wasImmersive = immersiveRef.current;
    immersiveRef.current = immersive;
    if (
      wasImmersive &&
      !immersive &&
      !window.matchMedia(MOBILE_QUERY).matches
    ) {
      setMobileSheet(null);
    }
  }, [immersive]);
  useEffect(() => {
    if (!openSourcesRequest) return;
    setDesktopTab('sources');
    if (immersiveRef.current || window.matchMedia(MOBILE_QUERY).matches) {
      setMobileSheet('sources');
    }
  }, [openSourcesRequest]);
  useEffect(() => {
    if (!openEpisodesRequest) return;
    setDesktopTab('main');
    if (immersiveRef.current || window.matchMedia(MOBILE_QUERY).matches) {
      setMobileSheet('episodes');
    }
  }, [openEpisodesRequest]);
  useEffect(() => {
    if (!openReviewsRequest) return;
    setDesktopTab('reviews');
    if (immersiveRef.current || window.matchMedia(MOBILE_QUERY).matches) {
      setMobileSheet('reviews');
    }
  }, [openReviewsRequest]);
  useEffect(() => {
    if (!openDanmakuRequest || !danmakuEnabled) return;
    setDesktopTab('danmaku');
    if (immersiveRef.current || window.matchMedia(MOBILE_QUERY).matches) {
      setMobileSheet('danmaku');
    }
  }, [openDanmakuRequest, danmakuEnabled]);
  const [reviewEditRequested, setReviewEditRequested] = useState(false);

  const reviews = useVideoReviews({
    title: detail?.title || videoTitle || '',
    year: detail?.year || videoYear,
    cover: videoCover || detail?.poster || '',
    doubanId: resolvedDoubanId,
    sourceKey:
      currentSource && currentId ? `${currentSource}+${currentId}` : '',
    // 详情头部展示站内评分，移动端详情常驻，桌面默认停在详情
    summaryEnabled: true,
  });

  const siteSummary = reviews.summary;
  const siteAverage =
    siteSummary && siteSummary.count > 0 ? siteSummary.average : null;
  // 豆瓣摘要提供演职员与短评；站内无人评分或汇总失败时以其中的豆瓣评分兜底
  const doubanSubject = useDoubanSubject(resolvedDoubanId);
  const needsDoubanRating =
    siteAverage === null && (!!siteSummary || reviews.summaryError);
  const infoRating: InfoRating | null =
    siteSummary && siteAverage !== null
      ? { kind: 'site', average: siteAverage, count: siteSummary.count }
      : !needsDoubanRating || doubanSubject === undefined
        ? null
        : doubanSubject?.rate != null
          ? { kind: 'douban', average: doubanSubject.rate }
          : { kind: 'none' };
  const detailScrollFade = useVerticalScrollEdgeFade();

  const openDesktopReviewEditor = useCallback(() => {
    setDesktopTab('reviews');
    setReviewEditRequested(true);
  }, []);
  const handleReviewEditRequestHandled = useCallback(() => {
    setReviewEditRequested(false);
  }, []);
  const openMobileReviewEditor = useCallback(() => {
    setMobileSheet('reviews');
    setReviewEditRequested(true);
  }, []);

  const stripEpisodes = useMemo(
    () => buildMobileEpisodeStrip(totalEpisodes, value),
    [totalEpisodes, value],
  );
  const hasStrip = stripEpisodes.length > 0;
  const stripContainerRef = useRef<HTMLDivElement>(null);
  const stripScrollStateRef = useRef<{
    positioned: boolean;
    windowStart: number | null;
    lastWidth: number;
  }>({ positioned: false, windowStart: null, lastWidth: 0 });
  const latestStripRef = useRef({ stripEpisodes, value });

  const scrollStripToActive = useCallback((forceAuto: boolean) => {
    const container = stripContainerRef.current;
    if (!container) return;

    const width = container.clientWidth;
    const state = stripScrollStateRef.current;
    if (width <= 0) {
      state.lastWidth = 0;
      return;
    }

    const { stripEpisodes: episodes, value: currentEpisode } =
      latestStripRef.current;
    const activeIndex = episodes.indexOf(currentEpisode);
    if (activeIndex < 0) return;

    // 前 stripEpisodes.length 个直接子元素与 stripEpisodes 一一对应
    const firstButton = container.children[0] as HTMLElement | undefined;
    const anchorIndex = Math.max(
      0,
      activeIndex - MOBILE_EPISODE_STRIP_TARGET_OFFSET,
    );
    const anchorButton = container.children[anchorIndex] as
      | HTMLElement
      | undefined;
    if (!firstButton || !anchorButton) return;

    const maxScrollLeft = Math.max(0, container.scrollWidth - width);
    const left = Math.min(
      maxScrollLeft,
      Math.max(0, anchorButton.offsetLeft - firstButton.offsetLeft),
    );
    const windowStart = episodes[0] ?? null;
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const useAuto =
      forceAuto ||
      !state.positioned ||
      state.lastWidth <= 0 ||
      state.windowStart !== windowStart ||
      reducedMotion;

    container.scrollTo({
      left,
      behavior: useAuto ? 'auto' : 'smooth',
    });
    state.positioned = true;
    state.windowStart = windowStart;
    state.lastWidth = width;
  }, []);

  useLayoutEffect(() => {
    latestStripRef.current = { stripEpisodes, value };
    if (!hasStrip) {
      stripScrollStateRef.current = {
        positioned: false,
        windowStart: null,
        lastWidth: 0,
      };
      return;
    }
    scrollStripToActive(false);
  }, [hasStrip, stripEpisodes, value, scrollStripToActive]);

  useEffect(() => {
    if (!hasStrip || typeof ResizeObserver === 'undefined') return;
    const container = stripContainerRef.current;
    if (!container) return;

    const observer = new ResizeObserver(() => {
      const width = container.clientWidth;
      const prevWidth = stripScrollStateRef.current.lastWidth;
      if (width <= 0) {
        stripScrollStateRef.current.lastWidth = 0;
        return;
      }
      if (prevWidth <= 0) {
        scrollStripToActive(true);
      } else {
        stripScrollStateRef.current.lastWidth = width;
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [hasStrip, scrollStripToActive]);

  const sourceCount = useMemo(
    () =>
      sourceSearchLoading
        ? 0
        : collapseSourcesForDisplay(availableSources, currentSource, currentId)
            .length,
    [availableSources, currentId, currentSource, sourceSearchLoading],
  );

  const desktopTabs: { key: DesktopTabKey; label: string; count?: number }[] = [
    { key: 'main', label: '详情' },
    { key: 'sources', label: '换源', count: sourceCount },
    ...(danmakuEnabled ? [{ key: 'danmaku', label: '弹幕' } as const] : []),
    { key: 'reviews', label: '评价' },
  ];

  const renderEpisodesTab = (afterSelect?: () => void) => (
    <EpisodesTab
      totalEpisodes={totalEpisodes}
      episodes_titles={episodes_titles}
      episodesPerPage={episodesPerPage}
      value={value}
      onChange={(episodeNumber) => {
        onChange?.(episodeNumber);
        afterSelect?.();
      }}
      episodeGroups={detail?.episode_groups}
      episodeProgress={episodeProgress}
      variantSources={variantSources}
      currentSource={currentSource}
      currentId={currentId}
      onSourceChange={(source, id, title) => {
        onSourceChange?.(source, id, title);
        afterSelect?.();
      }}
    />
  );

  const renderInfoTab = (
    layout: 'mobile' | 'desktop',
    onOpenReview: () => void,
  ) => {
    if (detailLoading) {
      return <InfoTabLoading layout={layout} withEpisodes={hasEpisodesTab} />;
    }

    return (
      <Suspense
        fallback={
          <InfoTabLoading layout={layout} withEpisodes={hasEpisodesTab} />
        }
      >
        <InfoTab
          videoTitle={videoTitle || ''}
          detail={detail}
          videoYear={videoYear}
          favorited={favorited}
          onToggleFavorite={onToggleFavorite || (() => {})}
          favoriteStatus={favoriteStatus}
          videoCover={videoCover}
          videoDoubanId={resolvedDoubanId}
          layout={layout}
          myReview={reviews.myReview}
          onOpenReview={onOpenReview}
          rating={infoRating}
          douban={doubanSubject}
          withEpisodes={hasEpisodesTab}
          showShortComment={layout === 'mobile' || !hasEpisodesTab}
        />
      </Suspense>
    );
  };

  const renderSourcesTab = (afterSelect?: () => void) => (
    <div className='flex min-h-0 flex-1 flex-col'>
      <SourcesTab
        availableSources={availableSources}
        sourceSearchLoading={sourceSearchLoading}
        sourceSearchError={sourceSearchError}
        isActive={true}
        currentSource={currentSource}
        currentId={currentId}
        sourcePlaybackDisplay={sourcePlaybackDisplay}
        currentEpisodeIndex={Math.max(0, value - 1)}
        videoTitle={videoTitle}
        searchKeyword={searchKeyword}
        onSourceChange={(source, id, title) => {
          onSourceChange?.(source, id, title);
          afterSelect?.();
        }}
        precomputedVideoInfo={precomputedVideoInfo}
        activeDetail={detail}
        onSourceDetailFetched={onSourceDetailFetched}
        onAddSources={onAddSources}
      />
    </div>
  );

  const renderDanmakuTab = () => (
    <DanmakuTab
      source={currentSource ?? ''}
      videoId={currentId ?? ''}
      episodeIndex={Math.max(0, value - 1)}
      searchTitle={detail?.title || videoTitle || ''}
      onReload={onDanmakuReload}
      onHeatmapChange={onDanmakuHeatmapChange}
    />
  );

  const renderReviewsTab = () => (
    <ReviewsTab
      workTitle={detail?.title || videoTitle || ''}
      reviews={reviews}
      favorited={favorited}
      onAddFavorite={onToggleFavorite}
      editRequested={reviewEditRequested}
      onEditRequestHandled={handleReviewEditRequestHandled}
    />
  );

  const mobileIconButtonClass =
    'flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800';
  const mobileActionButtonClass =
    'flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-gray-900/[0.05] px-3 text-xs text-gray-700 transition-colors active:bg-gray-900/[0.09] dark:bg-white/[0.06] dark:text-gray-200 dark:active:bg-white/[0.1]';

  return (
    <div className='-mx-4 flex h-full flex-col overflow-hidden px-4 md:mx-0 md:ml-1 md:px-0'>
      <div className='flex min-h-0 flex-1 flex-col md:hidden'>
        <div className='scrollbar-hide -mx-4 flex shrink-0 items-center gap-1.5 overflow-x-auto px-4 py-1'>
          {onToggleFavorite && (
            <button
              type='button'
              aria-label={
                favoriteStatus === 'loading'
                  ? '正在读取收藏状态'
                  : favoriteStatus === 'error'
                    ? '重试收藏状态'
                    : favorited
                      ? '取消收藏'
                      : '添加收藏'
              }
              disabled={favoriteStatus === 'loading'}
              aria-busy={favoriteStatus === 'loading'}
              aria-pressed={favorited}
              className={mobileIconButtonClass}
              onClick={onToggleFavorite}
            >
              {favoriteStatus ? (
                favoriteStatus === 'loading' ? (
                  <Spinner className='h-4 w-4' />
                ) : (
                  <Heart className='h-4 w-4 text-gray-500 dark:text-gray-400' />
                )
              ) : (
                <Heart
                  className={`h-4 w-4 ${
                    favorited
                      ? 'fill-red-500 text-red-500'
                      : 'text-gray-500 dark:text-gray-400'
                  }`}
                />
              )}
            </button>
          )}
          {onEnterVertical && (
            <button
              type='button'
              aria-label='竖屏播放'
              title='竖屏播放'
              className={mobileIconButtonClass}
              onClick={onEnterVertical}
            >
              <Smartphone className='h-4 w-4 text-gray-500 dark:text-gray-400' />
            </button>
          )}
          {hasEpisodesTab && (
            <button
              type='button'
              className={mobileActionButtonClass}
              onClick={() => setMobileSheet('episodes')}
            >
              <LayoutGrid className='h-3.5 w-3.5' />
              选集
            </button>
          )}
          <button
            type='button'
            className={mobileActionButtonClass}
            onClick={() => setMobileSheet('sources')}
          >
            <ArrowLeftRight className='h-3.5 w-3.5' />
            换源
          </button>
          {danmakuEnabled && (
            <button
              type='button'
              className={mobileActionButtonClass}
              onClick={() => setMobileSheet('danmaku')}
            >
              <MessageSquare className='h-3.5 w-3.5' />
              弹幕
            </button>
          )}
          <button
            type='button'
            className={mobileActionButtonClass}
            onClick={() => setMobileSheet('reviews')}
          >
            <Star className='h-3.5 w-3.5' />
            评价
          </button>
        </div>

        {stripEpisodes.length > 0 && (
          <div
            ref={stripContainerRef}
            className='scrollbar-hide relative -mx-4 mt-2 flex scroll-px-4 gap-2 overflow-x-auto px-4 pb-1'
          >
            {stripEpisodes.map((episodeNumber) => {
              const active = episodeNumber === value;
              const progress = episodeProgress?.[episodeNumber - 1];
              const progressLabel = getEpisodeProgressLabel(progress);
              return (
                <button
                  key={episodeNumber}
                  type='button'
                  aria-current={active ? 'true' : undefined}
                  className={`relative h-10 min-w-[44px] shrink-0 overflow-hidden rounded-lg px-2 text-sm font-medium tabular-nums transition-colors ${
                    active
                      ? 'bg-brand-600 text-white'
                      : 'bg-gray-900/[0.05] text-gray-700 dark:bg-white/[0.06] dark:text-gray-200'
                  }`}
                  onClick={() => onChange?.(episodeNumber - 1)}
                >
                  <EpisodeProgressMark progress={progress} active={active} />
                  <span className='relative'>{episodeNumber}</span>
                  {progressLabel && (
                    <span className='sr-only'>{progressLabel}</span>
                  )}
                </button>
              );
            })}
            <button
              type='button'
              className='h-10 shrink-0 rounded-lg bg-gray-900/[0.05] px-3 text-sm text-gray-500 dark:bg-white/[0.06] dark:text-gray-400'
              onClick={() => setMobileSheet('episodes')}
            >
              全部
            </button>
          </div>
        )}

        <div
          className={`mt-3 flex min-h-0 flex-1 flex-col ${PLAYER_PANEL_SURFACE_CLASS}`}
        >
          {renderInfoTab('mobile', openMobileReviewEditor)}
        </div>

        <MobileSheet
          open={mobileSheet === 'episodes'}
          title='选集'
          allowWide={immersive}
          onClose={() => setMobileSheet(null)}
        >
          <div className='flex h-[60dvh] flex-col overflow-hidden'>
            {renderEpisodesTab(() => setMobileSheet(null))}
          </div>
        </MobileSheet>

        <MobileSheet
          open={mobileSheet === 'sources'}
          title='换源'
          allowWide={immersive}
          onClose={() => setMobileSheet(null)}
        >
          <div className='flex h-[60dvh] flex-col overflow-hidden'>
            {renderSourcesTab(() => setMobileSheet(null))}
          </div>
        </MobileSheet>

        {danmakuEnabled && (
          <MobileSheet
            open={mobileSheet === 'danmaku'}
            title='弹幕'
            allowWide={immersive}
            onClose={() => setMobileSheet(null)}
          >
            <div className='flex h-[60dvh] flex-col overflow-hidden'>
              {renderDanmakuTab()}
            </div>
          </MobileSheet>
        )}

        <MobileSheet
          open={mobileSheet === 'reviews'}
          title='评价'
          allowWide={immersive}
          onClose={() => setMobileSheet(null)}
        >
          <div className='flex h-[70dvh] flex-col overflow-hidden'>
            {renderReviewsTab()}
          </div>
        </MobileSheet>
      </div>

      <div
        className={`hidden min-h-0 flex-1 flex-col md:flex ${PLAYER_PANEL_SURFACE_CLASS}`}
      >
        <TabBar
          tabs={desktopTabs}
          active={desktopTab}
          onChange={setDesktopTab}
        />

        <PlayerPanelContent>
          {desktopTab === 'main' && (
            <div
              ref={detailScrollFade.ref}
              {...{ [DETAIL_SCROLL_ATTR]: '' }}
              className={DESKTOP_DETAIL_SCROLL_CLASS}
              onScroll={detailScrollFade.onScroll}
              // 只淡出底边：顶部是吸顶的选集标题与分页
              style={getVerticalScrollMaskStyle(
                false,
                detailScrollFade.hasBottomFade,
              )}
            >
              {renderInfoTab('desktop', openDesktopReviewEditor)}
              {hasEpisodesTab && (
                <section
                  aria-label='选集'
                  className='min-w-0 border-t border-gray-100 dark:border-white/[0.06]'
                >
                  <EpisodesTab
                    flow
                    title={
                      <div className={`pt-3 ${PLAYER_PANEL_INSET_CLASS}`}>
                        <SectionTitle
                          label='选集'
                          count={totalEpisodes > 1 ? totalEpisodes : undefined}
                        />
                      </div>
                    }
                    loading={detailLoading}
                    totalEpisodes={totalEpisodes}
                    episodes_titles={episodes_titles}
                    episodesPerPage={episodesPerPage}
                    value={value}
                    onChange={onChange}
                    episodeGroups={detail?.episode_groups}
                    episodeProgress={episodeProgress}
                    variantSources={variantSources}
                    currentSource={currentSource}
                    currentId={currentId}
                    onSourceChange={onSourceChange}
                  />
                </section>
              )}
            </div>
          )}
          {desktopTab === 'sources' && renderSourcesTab()}
          {danmakuEnabled && desktopTab === 'danmaku' && renderDanmakuTab()}
          {desktopTab === 'reviews' && renderReviewsTab()}
        </PlayerPanelContent>
      </div>
    </div>
  );
};

export default EpisodeSelector;
