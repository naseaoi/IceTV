import {
  ExternalLink,
  PencilLine,
  Quote,
  Star,
  UserPlus,
  UsersRound,
} from 'lucide-react';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import CoverImage from '@/components/CoverImage';
import ExpandableText from '@/components/ExpandableText';
import { FavoriteHeartButton } from '@/components/FavoriteHeartButton';
import { PLAYER_PANEL_INSET_CLASS } from '@/components/PlayerPanelTabBar';
import { POSTER_BADGE_NEUTRAL_CLASS } from '@/components/poster-card-layout';
import RatingStars from '@/components/RatingStars';
import SkeletonText from '@/components/SkeletonText';
import Spinner from '@/components/Spinner';
import { DownloadActionButton } from '@/features/play/components/DownloadActionButton';
import { FollowedOpinionsButton } from '@/features/play/components/EpisodeSelector/FollowedOpinions';
import { GenreRow } from '@/features/play/components/EpisodeSelector/GenreRow';
import {
  DESKTOP_INFO_BODY_CLASS,
  DESKTOP_INFO_COVER_LARGE_CLASS,
  INFO_ACTION_BUTTON_CLASS,
  INFO_ACTION_ICON_BUTTON_CLASS,
  INFO_ACTION_ICON_ROW_CLASS,
  INFO_ACTION_ROW_CLASS,
  INFO_COVER_CLASS,
  INFO_CREDITS_CLASS,
  INFO_DOUBAN_LINK_CLASS,
  INFO_HEADER_ROW_CLASS,
  INFO_HEADER_TEXT_CLASS,
  INFO_META_LINE_CLASS,
  INFO_RATING_LINE_CLASS,
  INFO_RATING_TEXT_CLASS,
  INFO_TITLE_BLOCK_CLASS,
  INFO_TITLE_BLOCK_LARGE_CLASS,
} from '@/features/play/components/EpisodeSelector/layout';
import type { VodDownloadControl } from '@/features/play/hooks/useVodDownload';
import { SeasonBranch } from '@/features/season-skin/components/SeasonDecor';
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
  // 含本人的同作品在看人数
  viewerCount?: number;
  favorited: boolean;
  favoriteStatus?: 'loading' | 'error';
  onToggleFavorite: () => void;
  // 站点开启下载时提供
  download?: VodDownloadControl | null;
  // 桌面端「一起看」建房入口；移动端放操作行，不在此处重复
  onInviteViewers?: () => void;
  onCreateWatchParty?: () => void;
  watchPartyCreating?: boolean;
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

// 标题折成两行时头部要省出一行，封面高度才放得下
function useTitleWrapped(title: string) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [wrapped, setWrapped] = useState(false);

  useLayoutEffect(() => {
    const heading = ref.current;
    if (!heading) return;
    const measure = () => {
      const lineHeight = parseFloat(getComputedStyle(heading).lineHeight);
      setWrapped(heading.clientHeight > lineHeight * 1.5);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(heading);
    return () => observer.disconnect();
  }, [title]);

  return [ref, wrapped] as const;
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
  viewerCount = 0,
  favorited,
  favoriteStatus,
  onToggleFavorite,
  download,
  onInviteViewers,
  onCreateWatchParty,
  watchPartyCreating = false,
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
  const [titleRef, titleWrapped] = useTitleWrapped(videoTitle);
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

  const doubanUrl = doubanId
    ? `https://movie.douban.com/subject/${doubanId}`
    : null;
  const ratingValue = rating && rating.kind !== 'none' && (
    <>
      <span
        className={`${INFO_RATING_TEXT_CLASS} text-amber-600 dark:text-amber-400`}
      >
        {formatRating(rating.average)}
      </span>
      <RatingStars value={rating.average} size='sm' />
    </>
  );
  // 单行标题时豆瓣入口与片长同占一行；标题折行后并入评分行：
  // 豆瓣评分整体即入口，展示站内评分或暂无评分时入口跟在后面
  const ratingLinkUrl = titleWrapped ? doubanUrl : null;
  const ratingLine = (
    <div className={INFO_RATING_LINE_CLASS}>
      {rating?.kind === 'douban' && ratingLinkUrl ? (
        <a
          href={ratingLinkUrl}
          target='_blank'
          rel='noopener noreferrer'
          className={`${INFO_RATING_LINE_CLASS} ${INFO_DOUBAN_LINK_CLASS}`}
        >
          {ratingValue}
          <span className='truncate text-xs leading-none'>豆瓣评分</span>
          <ExternalLink
            aria-hidden='true'
            className='hidden h-3 w-3 shrink-0 sm:block'
          />
        </a>
      ) : (
        rating && (
          <>
            {ratingValue}
            <span className='truncate text-xs leading-none text-gray-500 dark:text-gray-400'>
              {rating.kind === 'site'
                ? `${rating.count} 人${ratingLinkUrl ? '' : '评分'}`
                : rating.kind === 'douban'
                  ? '豆瓣评分'
                  : '暂无评分'}
            </span>
            {ratingLinkUrl && (
              <a
                href={ratingLinkUrl}
                target='_blank'
                rel='noopener noreferrer'
                className={`shrink-0 text-xs leading-none underline underline-offset-2 ${INFO_DOUBAN_LINK_CLASS}`}
              >
                豆瓣
              </a>
            )}
          </>
        )
      )}
    </div>
  );

  const place = placeItems.join(' · ');
  const titleBlock = (
    <div
      className={
        desktop && !withEpisodes
          ? INFO_TITLE_BLOCK_LARGE_CLASS
          : INFO_TITLE_BLOCK_CLASS
      }
    >
      <h3
        ref={titleRef}
        className='line-clamp-2 text-lg font-bold leading-snug text-gray-900 dark:text-gray-50'
      >
        {videoTitle || '影片标题'}
      </h3>
      {titleWrapped ? (
        (place || duration) && (
          <p className={`flex ${INFO_META_LINE_CLASS}`}>
            {/* 地区过长时只截断地区，片长始终完整 */}
            {place && <span className='truncate'>{place}</span>}
            {duration && (
              <span className='shrink-0 whitespace-pre'>
                {place && ' · '}
                {duration}
              </span>
            )}
          </p>
        )
      ) : (
        <>
          {place && <p className={INFO_META_LINE_CLASS}>{place}</p>}
          {(duration || doubanUrl) && (
            <p className={INFO_META_LINE_CLASS}>
              {duration}
              {duration && doubanUrl && ' · '}
              {doubanUrl && (
                <a
                  href={doubanUrl}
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
        </>
      )}
      {genres.length > 0 && <GenreRow genres={genres} />}
      {ratingLine}
    </div>
  );

  const showWatchParty = desktop && Boolean(onCreateWatchParty);
  const actionCount =
    1 + (onOpenReview ? 1 : 0) + (download ? 1 : 0) + (showWatchParty ? 1 : 0);
  const iconOnlyActions = actionCount >= 3;
  const actionButtonClass = iconOnlyActions
    ? INFO_ACTION_ICON_BUTTON_CLASS
    : INFO_ACTION_BUTTON_CLASS;
  const actionRowClass = iconOnlyActions
    ? INFO_ACTION_ICON_ROW_CLASS
    : INFO_ACTION_ROW_CLASS;

  const favoriteButton = (
    <FavoriteHeartButton
      favorited={favorited}
      status={favoriteStatus}
      onClick={onToggleFavorite}
      className={actionButtonClass}
      iconSize={14}
      unfavoritedIconClassName='text-gray-500 dark:text-gray-400'
      label={iconOnlyActions ? undefined : favorited ? '已收藏' : '收藏'}
    />
  );

  const reviewButton = onOpenReview && (
    <button
      type='button'
      aria-label={myReview ? '编辑我的评价' : '写评价'}
      title={myReview ? '编辑我的评价' : '写评价'}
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

  const watchPartyButton = showWatchParty && (
    <button
      type='button'
      aria-label='一起看'
      title='一起看'
      disabled={watchPartyCreating}
      aria-busy={watchPartyCreating}
      className={actionButtonClass}
      onClick={onCreateWatchParty}
    >
      {watchPartyCreating ? (
        <Spinner className='h-3.5 w-3.5' />
      ) : (
        <UsersRound
          aria-hidden='true'
          className='h-3.5 w-3.5 text-gray-500 dark:text-gray-400'
        />
      )}
      {!iconOnlyActions && '一起看'}
    </button>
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

  // 叠在封面底部：头部高度须与封面对齐，出现和消失都不能推动排版
  const viewerCountLabel =
    viewerCount >= 2 &&
    (onInviteViewers ? (
      <button
        type='button'
        title='邀请在看的人一起看'
        onClick={onInviteViewers}
        className={`absolute bottom-1.5 left-1.5 gap-1 transition-colors hover:bg-black/90 ${POSTER_BADGE_NEUTRAL_CLASS}`}
      >
        {viewerCount}人在看
        <UserPlus aria-hidden='true' className='h-3 w-3' />
      </button>
    ) : (
      <span
        className={`absolute bottom-1.5 left-1.5 ${POSTER_BADGE_NEUTRAL_CLASS}`}
      >
        {viewerCount}人在看
      </span>
    ));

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
            {viewerCountLabel}
          </div>
          <div className={INFO_HEADER_TEXT_CLASS}>
            {titleBlock}
            <div className={actionRowClass}>
              {favoriteButton}
              {reviewButton}
              {downloadButton}
              {watchPartyButton}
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
            {viewerCountLabel}
          </div>

          <div className={INFO_HEADER_TEXT_CLASS}>
            {titleBlock}
            <div className={actionRowClass}>
              {favoriteButton}
              {reviewButton}
              {downloadButton}
            </div>
          </div>
        </div>
        {followedOpinions}
        {credits}
        {desc}
        {shortCommentCard}
        <SeasonBranch className='-mb-4 -mr-6 ml-auto w-[190px]' />
      </div>
    </div>
  );
};
