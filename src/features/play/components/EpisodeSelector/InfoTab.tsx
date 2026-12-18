import { ExternalLink, PencilLine, Quote, Star } from 'lucide-react';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import CoverImage from '@/components/CoverImage';
import ExpandableText from '@/components/ExpandableText';
import { FavoriteHeartButton } from '@/components/FavoriteHeartButton';
import { PLAYER_PANEL_INSET_CLASS } from '@/components/PlayerPanelTabBar';
import RatingStars from '@/components/RatingStars';
import SkeletonText from '@/components/SkeletonText';
import { DownloadActionButton } from '@/features/play/components/DownloadActionButton';
import { FollowedOpinionsButton } from '@/features/play/components/EpisodeSelector/FollowedOpinions';
import {
  DESKTOP_INFO_BODY_CLASS,
  DESKTOP_INFO_COVER_LARGE_CLASS,
  INFO_ACTION_BUTTON_CLASS,
  INFO_ACTION_ICON_BUTTON_CLASS,
  INFO_ACTION_ICON_ROW_CLASS,
  INFO_ACTION_ROW_CLASS,
  INFO_COVER_CLASS,
  INFO_CREDITS_CLASS,
  INFO_HEADER_ROW_CLASS,
  INFO_HEADER_TEXT_CLASS,
  INFO_META_LINE_CLASS,
  INFO_RATING_LINE_CLASS,
  INFO_RATING_TEXT_CLASS,
} from '@/features/play/components/EpisodeSelector/layout';
import type { VodDownloadControl } from '@/features/play/hooks/useVodDownload';
import type { DoubanSubject } from '@/lib/douban-subject';
import { formatRating } from '@/lib/rating';
import { getVerticalScrollMaskStyle } from '@/lib/scroll-edge-fade';
import { normalizeWorkYear } from '@/lib/source-match';
import { SearchResult, VideoReview } from '@/lib/types';

export type InfoRating =
  | { kind: 'site'; average: number; count: number }
  | { kind: 'douban'; average: number }
  | { kind: 'none' };

interface InfoTabProps {
  videoTitle: string;
  detail: SearchResult | null;
  videoYear: string;
  favorited: boolean;
  favoriteStatus?: 'loading' | 'error';
  onToggleFavorite: () => void;
  // 站点开启下载时提供
  download?: VodDownloadControl | null;
  videoCover: string;
  videoDoubanId: number;
  // mobile：自带滚动的整块面板；desktop：由父级滚动容器承载，选集接在其后
  layout?: 'mobile' | 'desktop';
  myReview?: VideoReview | null;
  onOpenReview?: () => void;
  // null 表示评分未就绪，保留占位高度
  rating?: InfoRating | null;
  // undefined 表示豆瓣摘要加载中，null 表示没有
  douban?: DoubanSubject | null;
  // 桌面下方紧接选集：封面收小、简介折叠，把首屏留给选集
  withEpisodes?: boolean;
  showShortComment?: boolean;
}

const DESC_PARAGRAPH_SEPARATOR = /(?:\r?\n)+|[^\S\r\n]{2,}/;
const GENRE_SEPARATOR = /[,，、/|]+/;
const MAX_ACTORS = 6;
const COMPACT_DESC_LINES = 3;
const COMPACT_DESC_MAX_CHARS = 72;

// 豆瓣短评带首尾引号，末尾常附「→ ★ ★ ★」形式的星级
function cleanShortComment(content: string): string {
  return content
    .replace(/\s*→?\s*(?:★\s*)+$/u, '')
    .replace(/^[“"「]+|[”"」]+$/gu, '')
    .trim();
}

function InfoCreditsSkeleton() {
  return (
    <div className={INFO_CREDITS_CLASS}>
      {['w-24', 'w-48'].map((widthClass, index) => (
        <React.Fragment key={index}>
          <SkeletonText
            className='text-[13px] leading-5'
            barClassName='h-3 w-7 rounded'
          />
          <SkeletonText
            className='text-[13px] leading-5'
            barClassName={`h-3 rounded ${widthClass}`}
          />
        </React.Fragment>
      ))}
    </div>
  );
}

export const InfoTab: React.FC<InfoTabProps> = ({
  videoTitle,
  detail,
  videoYear,
  favorited,
  favoriteStatus,
  onToggleFavorite,
  download,
  videoCover,
  videoDoubanId,
  layout = 'mobile',
  myReview = null,
  onOpenReview,
  rating = null,
  douban,
  withEpisodes = false,
  showShortComment = false,
}) => {
  const formattedDesc = useMemo(() => {
    const raw = detail?.desc;
    if (!raw) return '';

    const paragraphs = raw
      .split(DESC_PARAGRAPH_SEPARATOR)
      .map((p) => p.trim())
      .filter(Boolean);

    return paragraphs.join('\n');
  }, [detail?.desc]);

  const desktop = layout === 'desktop';
  const panelRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [hasTopFade, setHasTopFade] = useState(false);
  const [hasBottomFade, setHasBottomFade] = useState(false);

  const syncScrollFade = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;

    const maxScrollTop = Math.max(0, panel.scrollHeight - panel.clientHeight);
    setHasTopFade(panel.scrollTop > 4);
    setHasBottomFade(maxScrollTop > 4 && panel.scrollTop < maxScrollTop - 4);
  }, []);

  useEffect(() => {
    if (desktop) return;
    const panel = panelRef.current;
    const content = contentRef.current;
    if (!panel || !content) return;

    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(syncScrollFade);
    observer?.observe(panel);
    observer?.observe(content);
    const timer = window.setTimeout(syncScrollFade, 0);
    window.addEventListener('resize', syncScrollFade);

    return () => {
      observer?.disconnect();
      window.clearTimeout(timer);
      window.removeEventListener('resize', syncScrollFade);
    };
  }, [desktop, formattedDesc, syncScrollFade]);

  const doubanId =
    Number.isFinite(videoDoubanId) && videoDoubanId > 0 ? videoDoubanId : 0;
  const scrollMaskStyle = getVerticalScrollMaskStyle(hasTopFade, hasBottomFade);
  const placeItems = [
    normalizeWorkYear(detail?.year || videoYear),
    douban?.region || detail?.type_name,
  ].filter(Boolean);
  const duration = douban?.duration;
  const sourceGenres = Array.from(
    new Set(
      (detail?.class || '')
        .split(GENRE_SEPARATOR)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );
  const genres = sourceGenres.length > 0 ? sourceGenres : (douban?.types ?? []);
  const directors = douban?.directors ?? [];
  const actors = (douban?.actors ?? []).slice(0, MAX_ACTORS);
  const shortComment =
    showShortComment && douban?.shortComment
      ? {
          content: cleanShortComment(douban.shortComment.content),
          author: douban.shortComment.author,
        }
      : null;

  const ratingLine = (
    <div className={INFO_RATING_LINE_CLASS}>
      {rating &&
        (rating.kind === 'none' ? (
          <span className='text-xs leading-none text-gray-400 dark:text-gray-500'>
            暂无评分
          </span>
        ) : (
          <>
            <span
              className={`${INFO_RATING_TEXT_CLASS} text-amber-600 dark:text-amber-400`}
            >
              {formatRating(rating.average)}
            </span>
            <RatingStars value={rating.average} size='sm' />
            <span className='truncate text-xs leading-none text-gray-500 dark:text-gray-400'>
              {rating.kind === 'site' ? `${rating.count} 人评分` : '豆瓣评分'}
            </span>
          </>
        ))}
    </div>
  );

  const titleBlock = (
    <div className='min-w-0 space-y-1.5'>
      <h3 className='line-clamp-2 text-lg font-bold leading-snug text-gray-900 dark:text-gray-50'>
        {videoTitle || '影片标题'}
      </h3>
      {/* 年份地区一行、片长与豆瓣入口一行，窄栏里不挤成一长串 */}
      {placeItems.length > 0 && (
        <p className={INFO_META_LINE_CLASS}>{placeItems.join(' · ')}</p>
      )}
      {(duration || doubanId > 0) && (
        <p className={INFO_META_LINE_CLASS}>
          {duration}
          {duration && doubanId > 0 && ' · '}
          {doubanId > 0 && (
            <a
              href={`https://movie.douban.com/subject/${doubanId}`}
              target='_blank'
              rel='noopener noreferrer'
              className='inline-flex items-center gap-0.5 align-bottom transition-colors hover:text-gray-900 dark:hover:text-white'
            >
              豆瓣
              <ExternalLink aria-hidden='true' className='h-3 w-3' />
            </a>
          )}
        </p>
      )}
      {genres.length > 0 && (
        <ul
          aria-label='类型'
          className='flex max-h-[3.25rem] flex-wrap gap-1 overflow-hidden'
        >
          {genres.map((genre) => (
            <li
              key={genre}
              className='rounded bg-gray-900/[0.05] px-1.5 py-0.5 text-[11px] leading-4 text-gray-500 dark:bg-white/[0.06] dark:text-gray-400'
            >
              {genre}
            </li>
          ))}
        </ul>
      )}
      {ratingLine}
    </div>
  );

  const iconOnlyActions = Boolean(download);
  const actionButtonClass = iconOnlyActions
    ? INFO_ACTION_ICON_BUTTON_CLASS
    : INFO_ACTION_BUTTON_CLASS;
  const actionRowClass = iconOnlyActions
    ? INFO_ACTION_ICON_ROW_CLASS
    : INFO_ACTION_ROW_CLASS;

  const reviewButton = onOpenReview && (
    <button
      type='button'
      aria-label={myReview ? '编辑我的评价' : '写评价'}
      className={actionButtonClass}
      onClick={onOpenReview}
    >
      {/* 与相邻收藏按钮同样图标与文字居中；琥珀色只用于分数展示，未评分时用中性色操作图标 */}
      {myReview?.rating ? (
        <Star
          aria-hidden='true'
          className='h-3.5 w-3.5 fill-current text-amber-500'
        />
      ) : (
        <PencilLine
          aria-hidden='true'
          className='h-3.5 w-3.5 text-gray-500 dark:text-gray-400'
        />
      )}
      {myReview?.rating ? (
        <span>
          {!iconOnlyActions && '我的 '}
          <span className='font-semibold tabular-nums text-amber-600 dark:text-amber-400'>
            {formatRating(myReview.rating)}
          </span>
        </span>
      ) : iconOnlyActions ? null : myReview ? (
        '已评价'
      ) : (
        '写评价'
      )}
    </button>
  );

  const downloadButton = download && (
    <DownloadActionButton
      download={download}
      className={actionButtonClass}
      iconOnly={iconOnlyActions}
    />
  );

  const followedOpinions = (
    <FollowedOpinionsButton
      title={videoTitle}
      year={detail?.year || videoYear}
    />
  );

  const credits =
    douban === undefined && doubanId > 0 ? (
      <InfoCreditsSkeleton />
    ) : directors.length > 0 || actors.length > 0 ? (
      <dl className={INFO_CREDITS_CLASS}>
        {directors.length > 0 && (
          <>
            <dt className='text-gray-400 dark:text-gray-500'>导演</dt>
            <dd className='truncate text-gray-700 dark:text-gray-300'>
              {directors.join(' / ')}
            </dd>
          </>
        )}
        {actors.length > 0 && (
          <>
            <dt className='text-gray-400 dark:text-gray-500'>主演</dt>
            <dd className='line-clamp-2 text-gray-700 dark:text-gray-300'>
              {actors.join(' / ')}
            </dd>
          </>
        )}
      </dl>
    ) : null;

  const descTextClass =
    'min-w-0 text-[13px] leading-[1.8] text-gray-600 dark:text-gray-400';
  const desc = !formattedDesc ? null : desktop && withEpisodes ? (
    <div className='min-w-0'>
      <ExpandableText
        text={formattedDesc}
        lines={COMPACT_DESC_LINES}
        maxChars={COMPACT_DESC_MAX_CHARS}
        className={descTextClass}
      />
    </div>
  ) : (
    <p className={`whitespace-pre-line break-words ${descTextClass}`}>
      {formattedDesc}
    </p>
  );

  const shortCommentCard = shortComment?.content ? (
    <figure className='min-w-0 rounded-lg bg-gray-900/[0.03] px-4 py-3 dark:bg-white/[0.04]'>
      <Quote
        aria-hidden='true'
        className='h-4 w-4 fill-current text-gray-300 dark:text-gray-600'
      />
      <blockquote className='mt-1.5 break-words text-[13px] leading-[1.8] text-gray-700 dark:text-gray-300'>
        {shortComment.content}
      </blockquote>
      <figcaption className='mt-1.5 truncate text-xs text-gray-400 dark:text-gray-500'>
        {shortComment.author ? `${shortComment.author} · 豆瓣短评` : '豆瓣短评'}
      </figcaption>
    </figure>
  ) : null;

  if (desktop) {
    return (
      <div className={DESKTOP_INFO_BODY_CLASS}>
        <div className={INFO_HEADER_ROW_CLASS}>
          <div
            data-play-detail-cover
            className={`relative flex-shrink-0 overflow-hidden rounded-lg bg-gray-200 shadow-lg shadow-black/15 ring-1 ring-black/10 dark:bg-gray-800 dark:shadow-black/40 dark:ring-white/10 ${
              withEpisodes ? INFO_COVER_CLASS : DESKTOP_INFO_COVER_LARGE_CLASS
            }`}
          >
            <CoverImage
              src={videoCover}
              alt={videoTitle}
              sizes='120px'
              quality={60}
              priority
            />
          </div>
          <div className={INFO_HEADER_TEXT_CLASS}>
            {titleBlock}
            <div className={actionRowClass}>
              <FavoriteHeartButton
                favorited={favorited}
                status={favoriteStatus}
                onClick={onToggleFavorite}
                className={actionButtonClass}
                iconSize={14}
                unfavoritedIconClassName='text-gray-500 dark:text-gray-400'
                label={
                  iconOnlyActions ? undefined : favorited ? '已收藏' : '收藏'
                }
              />
              {reviewButton}
              {downloadButton}
            </div>
          </div>
        </div>
        {followedOpinions}
        {credits}
        {desc}
        {shortCommentCard}
      </div>
    );
  }

  return (
    <div
      ref={panelRef}
      data-play-detail-scroll-panel=''
      data-top-fade={hasTopFade}
      data-bottom-fade={hasBottomFade}
      className={`min-w-0 flex-1 overflow-y-auto overflow-x-hidden py-5 ${PLAYER_PANEL_INSET_CLASS}`}
      onScroll={syncScrollFade}
      style={scrollMaskStyle}
    >
      <div ref={contentRef} className='space-y-4'>
        <div className={`shrink-0 ${INFO_HEADER_ROW_CLASS}`}>
          <div
            data-play-detail-cover
            className={`relative flex-shrink-0 overflow-hidden rounded-lg bg-gray-200 shadow-md shadow-black/10 ring-1 ring-black/10 dark:bg-gray-800 dark:shadow-black/30 dark:ring-white/10 ${INFO_COVER_CLASS}`}
          >
            <CoverImage
              src={videoCover}
              alt={videoTitle}
              sizes='120px'
              quality={60}
              priority
            />
            <FavoriteHeartButton
              favorited={favorited}
              status={favoriteStatus}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onToggleFavorite();
              }}
              className='absolute bottom-2.5 right-2.5 z-20'
            />
          </div>

          <div className={INFO_HEADER_TEXT_CLASS}>
            {titleBlock}
            <div className={actionRowClass}>
              {reviewButton}
              {downloadButton}
            </div>
          </div>
        </div>
        {followedOpinions}
        {credits}
        {desc}
        {shortCommentCard}
      </div>
    </div>
  );
};
