import React, {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { PLAYER_PANEL_INSET_CLASS } from '@/components/PlayerPanelTabBar';
import {
  EpisodeProgressMark,
  getEpisodeProgressLabel,
} from '@/features/play/components/EpisodeSelector/EpisodeProgressMark';
import type { EpisodeProgressView } from '@/features/play/lib/episodeProgress';
import { SeasonEpisodeMark } from '@/features/season-skin/components/SeasonDecor';
import { getDisplayEpisodeCount } from '@/lib/episode-groups';
import { getVerticalScrollMaskStyle } from '@/lib/scroll-edge-fade';
import { EpisodeGroup, SearchResult } from '@/lib/types';
import { normalizeInlineText } from '@/lib/utils';

interface EpisodePage {
  label: string;
  start: number;
  end: number;
}

interface EpisodesTabProps {
  totalEpisodes: number;
  episodes_titles: string[];
  episodesPerPage: number;
  value: number;
  onChange?: (episodeNumber: number) => void;
  episodeGroups?: EpisodeGroup[];
  variantSources?: SearchResult[];
  currentSource?: string;
  currentId?: string;
  onSourceChange?: (source: string, id: string, title: string) => void;
  loading?: boolean;
  /** 下标为集索引 */
  episodeProgress?: (EpisodeProgressView | null)[];
  /**
   * 由外层 `[data-play-detail-scroll]` 容器滚动：集数网格不自带滚动，
   * 标题与版本、分页一起吸顶
   */
  flow?: boolean;
  title?: ReactNode;
}

export const DETAIL_SCROLL_ATTR = 'data-play-detail-scroll';

function buildNumericPages(
  totalEpisodes: number,
  episodesPerPage: number,
): EpisodePage[] {
  const pageCount = Math.ceil(totalEpisodes / episodesPerPage);
  return Array.from({ length: pageCount }, (_, i) => {
    const start = i * episodesPerPage + 1;
    const end = Math.min(start + episodesPerPage - 1, totalEpisodes);
    return { label: `${start}-${end}`, start, end };
  });
}

function buildGroupPages(
  groups: EpisodeGroup[],
  episodesPerPage: number,
): EpisodePage[] {
  const pages: EpisodePage[] = [];
  let start = 1;

  for (const group of groups) {
    const groupEnd = start + group.count - 1;
    if (group.count <= episodesPerPage) {
      pages.push({ label: group.label, start, end: groupEnd });
    } else {
      for (
        let pageStart = start;
        pageStart <= groupEnd;
        pageStart += episodesPerPage
      ) {
        const pageEnd = Math.min(pageStart + episodesPerPage - 1, groupEnd);
        pages.push({
          label: `${group.label} ${pageStart - start + 1}-${pageEnd - start + 1}`,
          start: pageStart,
          end: pageEnd,
        });
      }
    }
    start = groupEnd + 1;
  }

  return pages;
}

export function buildEpisodePages(
  totalEpisodes: number,
  episodesPerPage: number,
  episodeGroups?: EpisodeGroup[],
): EpisodePage[] {
  const groupTotal = (episodeGroups || []).reduce(
    (sum, group) => sum + group.count,
    0,
  );
  if (
    episodeGroups &&
    episodeGroups.length > 1 &&
    groupTotal === totalEpisodes
  ) {
    return buildGroupPages(episodeGroups, episodesPerPage);
  }
  return buildNumericPages(totalEpisodes, episodesPerPage);
}

export const EpisodesTab: React.FC<EpisodesTabProps> = ({
  totalEpisodes,
  episodes_titles,
  episodesPerPage,
  value,
  onChange,
  episodeGroups,
  variantSources = [],
  currentSource,
  currentId,
  onSourceChange,
  loading = false,
  episodeProgress,
  flow = false,
  title,
}) => {
  const pages = useMemo(
    () => buildEpisodePages(totalEpisodes, episodesPerPage, episodeGroups),
    [episodeGroups, episodesPerPage, totalEpisodes],
  );

  const findPageIndex = useCallback(
    (episodeNumber: number) => {
      const index = pages.findIndex(
        (page) => episodeNumber >= page.start && episodeNumber <= page.end,
      );
      return index >= 0 ? index : 0;
    },
    [pages],
  );

  const [currentPage, setCurrentPage] = useState<number>(() =>
    findPageIndex(value),
  );
  const pageCount = pages.length;
  const showPagination = pageCount > 1;

  const categoryContainerRef = useRef<HTMLDivElement>(null);
  const episodeContainerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const episodeButtonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const stickyRef = useRef<HTMLDivElement>(null);
  const lastFlowValueRef = useRef(value);
  const [isCategoryHovered, setIsCategoryHovered] = useState(false);
  const [hasEpisodeTopFade, setHasEpisodeTopFade] = useState(false);
  const [hasEpisodeBottomFade, setHasEpisodeBottomFade] = useState(false);

  const preventPageScroll = useCallback(
    (e: WheelEvent) => {
      if (isCategoryHovered) e.preventDefault();
    },
    [isCategoryHovered],
  );

  const handleWheel = useCallback(
    (e: WheelEvent) => {
      if (isCategoryHovered && categoryContainerRef.current) {
        e.preventDefault();
        categoryContainerRef.current.scrollBy({
          left: e.deltaY * 2,
          behavior: 'smooth',
        });
      }
    },
    [isCategoryHovered],
  );

  useEffect(() => {
    if (isCategoryHovered) {
      document.addEventListener('wheel', preventPageScroll, { passive: false });
      document.addEventListener('wheel', handleWheel, { passive: false });
    } else {
      document.removeEventListener('wheel', preventPageScroll);
      document.removeEventListener('wheel', handleWheel);
    }
    return () => {
      document.removeEventListener('wheel', preventPageScroll);
      document.removeEventListener('wheel', handleWheel);
    };
  }, [isCategoryHovered, preventPageScroll, handleWheel]);

  useEffect(() => {
    const btn = buttonRefs.current[currentPage];
    const container = categoryContainerRef.current;
    if (btn && container) {
      const containerRect = container.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      const scrollLeft = container.scrollLeft;
      const btnLeft = btnRect.left - containerRect.left + scrollLeft;
      const targetScrollLeft =
        btnLeft - (containerRect.width - btnRect.width) / 2;
      container.scrollTo({ left: targetScrollLeft, behavior: 'smooth' });
    }
  }, [currentPage, pageCount]);

  useEffect(() => {
    setCurrentPage(findPageIndex(value));
  }, [findPageIndex, value]);

  const handleCategoryClick = useCallback((index: number) => {
    setCurrentPage(index);
  }, []);

  const syncEpisodeFade = useCallback(() => {
    const container = episodeContainerRef.current;
    if (!container) return;

    const maxScrollTop = Math.max(
      0,
      container.scrollHeight - container.clientHeight,
    );
    setHasEpisodeTopFade(container.scrollTop > 4);
    setHasEpisodeBottomFade(container.scrollTop < maxScrollTop - 4);
  }, []);

  const activePage = pages[Math.min(currentPage, pageCount - 1)] || {
    label: '',
    start: 1,
    end: totalEpisodes,
  };
  const currentStart = activePage.start;
  const currentEnd = Math.min(activePage.end, totalEpisodes);

  useEffect(() => {
    if (flow) return;
    const timer = setTimeout(() => {
      const container = episodeContainerRef.current;
      const button = episodeButtonRefs.current[value];
      if (!container || !button) return;

      const containerRect = container.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      const isVisible =
        buttonRect.top >= containerRect.top &&
        buttonRect.bottom <= containerRect.bottom;

      if (isVisible) return;

      const targetScrollTop =
        container.scrollTop +
        (buttonRect.top - containerRect.top) -
        container.clientHeight / 2 +
        button.clientHeight / 2;
      const maxScrollTop = container.scrollHeight - container.clientHeight;

      container.scrollTo({
        top: Math.max(0, Math.min(targetScrollTop, maxScrollTop)),
        behavior: 'smooth',
      });
      setHasEpisodeTopFade(true);
      window.setTimeout(syncEpisodeFade, 120);
    }, 80);

    return () => clearTimeout(timer);
  }, [currentPage, currentEnd, currentStart, flow, syncEpisodeFade, value]);

  // 外层容器同时承载作品详情，首次进入不滚动以免把详情顶出视野，只在切集后把当前集带进可视区
  useEffect(() => {
    if (!flow || lastFlowValueRef.current === value) return;
    lastFlowValueRef.current = value;
    const timer = setTimeout(() => {
      const button = episodeButtonRefs.current[value];
      const container = button?.closest<HTMLElement>(`[${DETAIL_SCROLL_ATTR}]`);
      if (!button || !container) return;

      const containerRect = container.getBoundingClientRect();
      const visibleTop =
        containerRect.top + (stickyRef.current?.offsetHeight ?? 0);
      const buttonRect = button.getBoundingClientRect();
      if (
        buttonRect.top >= visibleTop &&
        buttonRect.bottom <= containerRect.bottom
      ) {
        return;
      }

      const visibleHeight = containerRect.bottom - visibleTop;
      const targetScrollTop =
        container.scrollTop +
        (buttonRect.top - visibleTop) -
        visibleHeight / 2 +
        buttonRect.height / 2;
      const maxScrollTop = container.scrollHeight - container.clientHeight;
      container.scrollTo({
        top: Math.max(0, Math.min(targetScrollTop, maxScrollTop)),
        behavior: 'smooth',
      });
    }, 80);

    return () => clearTimeout(timer);
  }, [flow, value]);

  useEffect(() => {
    if (flow) return;
    const timer = window.setTimeout(syncEpisodeFade, 0);
    return () => window.clearTimeout(timer);
  }, [currentPage, currentEnd, currentStart, flow, syncEpisodeFade, value]);

  const episodeContainerStyle = getVerticalScrollMaskStyle(
    hasEpisodeTopFade,
    hasEpisodeBottomFade,
  );

  const controls = (variantSources.length > 1 || showPagination) && (
    <div
      className={`flex min-w-0 flex-shrink-0 flex-col gap-2 pb-1 pt-1 ${PLAYER_PANEL_INSET_CLASS}`}
    >
      {variantSources.length > 1 && (
        <div className='flex min-w-0 flex-wrap gap-1.5'>
          {variantSources.map((variant, index) => {
            const isActive =
              variant.source === currentSource && variant.id === currentId;
            const episodeCount = getDisplayEpisodeCount(variant);
            const variantLabel = normalizeInlineText(
              variant.variant_label || `版本${index + 1}`,
            );

            return (
              <button
                key={`${variant.source}-${variant.id}`}
                disabled={loading}
                onClick={() => {
                  if (!isActive) {
                    onSourceChange?.(variant.source, variant.id, variant.title);
                  }
                }}
                className={`inline-flex h-8 max-w-full items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors
                      ${
                        loading
                          ? 'skeleton'
                          : isActive
                            ? 'bg-brand-500 text-white'
                            : 'bg-gray-900/[0.04] text-gray-700 hover:bg-gray-900/[0.08] dark:bg-white/[0.05] dark:text-gray-300 dark:hover:bg-white/[0.1]'
                      }
                    `.trim()}
                title={variantLabel}
              >
                <span
                  className={`max-w-[10rem] truncate ${loading ? 'invisible' : ''}`}
                >
                  {variantLabel}
                </span>
                {episodeCount > 0 && (
                  <span
                    className={`${loading ? 'invisible' : ''} text-[11px] tabular-nums ${
                      isActive
                        ? 'text-white/70'
                        : 'text-gray-400 dark:text-gray-500'
                    }`}
                  >
                    {episodeCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {showPagination && (
        <div
          className='min-w-0 overflow-x-auto'
          ref={categoryContainerRef}
          onMouseEnter={() => setIsCategoryHovered(true)}
          onMouseLeave={() => setIsCategoryHovered(false)}
        >
          <div className='flex w-max min-w-full gap-1'>
            {pages.map((page, idx) => {
              const isActive = idx === currentPage;
              return (
                <button
                  key={`${page.label}-${page.start}`}
                  ref={(el) => {
                    buttonRefs.current[idx] = el;
                  }}
                  disabled={loading}
                  onClick={() => handleCategoryClick(idx)}
                  className={`h-7 whitespace-nowrap rounded-md px-2.5 text-xs font-medium tabular-nums transition-colors
                        ${
                          loading
                            ? 'skeleton'
                            : isActive
                              ? 'bg-gray-900/[0.06] text-gray-900 dark:bg-white/[0.08] dark:text-white'
                              : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200'
                        }
                      `.trim()}
                >
                  <span className={loading ? 'invisible' : undefined}>
                    {page.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div
      data-play-episodes-skeleton={loading ? '' : undefined}
      aria-hidden={loading || undefined}
      className='contents'
    >
      {flow ? (
        <div
          ref={stickyRef}
          className='sticky top-0 z-10 bg-white pb-1 dark:bg-gray-900'
        >
          {title}
          {controls}
        </div>
      ) : (
        controls
      )}

      <div
        ref={episodeContainerRef}
        className={`grid min-w-0 grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] content-start gap-2 pb-5 pt-1 ${PLAYER_PANEL_INSET_CLASS} ${
          flow ? '' : 'min-h-0 flex-auto overflow-y-auto overflow-x-hidden'
        }`.trim()}
        onScroll={flow ? undefined : syncEpisodeFade}
        style={flow ? undefined : episodeContainerStyle}
      >
        {(() => {
          const len = currentEnd - currentStart + 1;
          return Array.from({ length: len }, (_, i) => currentStart + i);
        })().map((episodeNumber) => {
          const isActive = episodeNumber === value;
          const rawTitle = episodes_titles?.[episodeNumber - 1];
          const match = rawTitle?.match(/(?:第)?(\d+)(?:集|话)/);
          const displayTitle =
            totalEpisodes === 1
              ? '正片'
              : rawTitle
                ? match
                  ? match[1]
                  : rawTitle
                : `${episodeNumber}`;
          const estimatedPx = Array.from(displayTitle).reduce(
            (sum, char) =>
              sum +
              (/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(char)
                ? 13
                : 7.5),
            0,
          );
          const progress = loading
            ? null
            : episodeProgress?.[episodeNumber - 1];
          const progressLabel = getEpisodeProgressLabel(progress);
          const dynamicSpan = Math.max(
            1,
            Math.min(3, Math.ceil((estimatedPx + 24) / 56)),
          );
          return (
            <button
              key={episodeNumber}
              ref={(el) => {
                episodeButtonRefs.current[episodeNumber] = el;
              }}
              disabled={loading}
              onClick={() => onChange?.(episodeNumber - 1)}
              style={
                dynamicSpan > 1
                  ? { gridColumn: `span ${dynamicSpan} / span ${dynamicSpan}` }
                  : undefined
              }
              className={`relative h-10 min-w-0 ${isActive && !loading ? '' : 'overflow-hidden'} ${dynamicSpan > 1 ? 'px-2' : 'px-1'} flex items-center justify-center rounded-lg text-[13px] font-medium tabular-nums transition-colors
                ${
                  loading
                    ? 'skeleton'
                    : isActive
                      ? 'bg-brand-500 text-white'
                      : 'bg-gray-900/[0.04] text-gray-700 hover:bg-gray-900/[0.08] dark:bg-white/[0.05] dark:text-gray-300 dark:hover:bg-white/[0.1]'
                }`.trim()}
              title={[
                rawTitle ||
                  (totalEpisodes === 1 ? '正片' : `第 ${episodeNumber} 集`),
                progressLabel,
              ]
                .filter(Boolean)
                .join(' · ')}
            >
              <EpisodeProgressMark progress={progress} active={isActive} />
              {isActive && !loading && <SeasonEpisodeMark />}
              <span
                className={`relative truncate ${loading ? 'invisible' : ''}`}
              >
                {displayTitle}
              </span>
              {progressLabel && (
                <span className='sr-only'>{progressLabel}</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
