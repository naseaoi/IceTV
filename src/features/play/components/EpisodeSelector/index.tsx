import type Artplayer from 'artplayer';
import {
  ArrowLeftRight,
  LayoutGrid,
  MessageSquare,
  Smartphone,
  UsersRound,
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
  PlayerPanelContent,
} from '@/components/PlayerPanelTabBar';
import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import Spinner from '@/components/Spinner';
import { getEpisodeButtonLabel } from '@/features/play/components/EpisodeSelector/episodeLabel';
import {
  EpisodeProgressMark,
  getEpisodeProgressLabel,
} from '@/features/play/components/EpisodeSelector/EpisodeProgressMark';
import {
  DETAIL_SCROLL_ATTR,
  EpisodesTab,
} from '@/features/play/components/EpisodeSelector/EpisodesTab';
import type { InfoRating } from '@/features/play/components/EpisodeSelector/InfoTab';
import { InfoTabLoading } from '@/features/play/components/EpisodeSelector/InfoTabLoading';
import {
  DESKTOP_DETAIL_SCROLL_CLASS,
  DESKTOP_PANEL_CLASS,
  EPISODE_SELECTOR_ROOT_CLASS,
  MOBILE_ACTION_BUTTON_CLASS,
  MOBILE_ACTION_ROW_CLASS,
  MOBILE_ICON_BUTTON_CLASS,
  MOBILE_INFO_SURFACE_CLASS,
  MOBILE_PANEL_CLASS,
} from '@/features/play/components/EpisodeSelector/layout';
import { SectionTitle } from '@/features/play/components/EpisodeSelector/SectionTitle';
import { TabBar } from '@/features/play/components/EpisodeSelector/TabBar';
import { useDoubanSubject } from '@/features/play/hooks/useDoubanSubject';
import type { VodDownloadControl } from '@/features/play/hooks/useVodDownload';
import type { DanmakuReloadHandler } from '@/features/play/lib/danmaku/types';
import type { EpisodeProgressView } from '@/features/play/lib/episodeProgress';
import type { SourcePlaybackDisplay } from '@/features/play/lib/playTypes';
import type { VideoInfo } from '@/features/play/lib/sourceProbeStore';
import { useVideoReviews } from '@/features/reviews/hooks/useVideoReviews';
import {
  SeasonEpisodeMark,
  SeasonMark,
  SeasonPanelDecor,
} from '@/features/season-skin/components/SeasonDecor';
import {
  useParty,
  usePartyState,
} from '@/features/watch-party/hooks/party-context';
import { usePartyChatUnread } from '@/features/watch-party/hooks/usePartyChatUnread';
import { BackContainerVisible } from '@/hooks/useCloseOnBack';
import {
  MOBILE_QUERY,
  useIsMobileViewport,
  useViewportQuery,
} from '@/hooks/useIsMobileViewport';
import { useVerticalScrollEdgeFade } from '@/hooks/useVerticalScrollEdgeFade';
import {
  getDisplayEpisodeCount,
  resolveEpisodeGroupPosition,
} from '@/lib/episode-groups';
import { getVerticalScrollMaskStyle } from '@/lib/scroll-edge-fade';
import {
  collapseSourcesForDisplay,
  getSourceBundle,
} from '@/lib/source-bundle';
import { normalizeWorkTitle } from '@/lib/source-match';
import { EpisodeGroup, SearchResult } from '@/lib/types';

function EpisodeTabLoading() {
  return (
    <div className='flex min-h-0 flex-1 items-center justify-center p-6 text-sm text-gray-500 dark:text-gray-400'>
      加载中...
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

    const episodeCount = getDisplayEpisodeCount(candidate);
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
const PartyChatPanel = dynamic(
  () =>
    import('@/features/watch-party/components/PartyChatPanel').then(
      (mod) => mod.PartyChatPanel,
    ),
  { loading: EpisodeTabLoading },
);

// 仅挂载当前断点的一套聊天面板；水合首帧视口未知时不挂，避免双挂与水合不一致
function PartyChatSlot({
  mobile = false,
  onInviteViewers,
  focusRequest,
  onFocusHandled,
}: {
  mobile?: boolean;
  onInviteViewers?: () => void;
  focusRequest: number;
  onFocusHandled: () => void;
}) {
  const isMobile = useIsMobileViewport();
  if (isMobile === null || isMobile !== mobile) return null;
  return (
    <PartyChatPanel
      mobile={mobile}
      onInviteViewers={onInviteViewers}
      focusRequest={focusRequest}
      onFocusHandled={onFocusHandled}
    />
  );
}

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
  download?: VodDownloadControl | null;
  videoCover?: string;
  videoDoubanId?: number;
  onSourceDetailFetched?: (updated: SearchResult) => void;
  onAddSources?: (newSources: SearchResult[]) => void;
  onDanmakuReload?: DanmakuReloadHandler;
  onDanmakuHeatmapChange?: (enabled: boolean) => void;
  artPlayer?: Artplayer | null;
  /** 递增时打开换源面板（播放失败提示里的「选择其他源」或竖屏沉浸换源） */
  openSourcesRequest?: number;
  /** 递增时打开选集面板（竖屏沉浸底部选集栏） */
  openEpisodesRequest?: number;
  /** 递增时打开评价面板（竖屏沉浸右侧评价按钮） */
  openReviewsRequest?: number;
  /** 递增时打开弹幕设置面板（竖屏沉浸底部弹幕设置按钮） */
  openDanmakuRequest?: number;
  /** 递增时切到观影室聊天标签并聚焦输入框（普通页面按聊天快捷键） */
  openPartyChatRequest?: number;
  /** 处于竖屏沉浸模式（宽屏下仍通过底部面板响应打开请求） */
  isEpisodeSelectorCollapsed?: boolean;
  immersive?: boolean;
  /** 点击移动端操作行「竖屏播放」按钮进入竖屏沉浸模式 */
  onEnterVertical?: () => void;
  /** 每集观看进度，下标为集索引 */
  episodeProgress?: (EpisodeProgressView | null)[];
  /** 是否可新建观影室 */
  canCreateParty?: boolean;
  /** 是否正在创建观影室 */
  creatingParty?: boolean;
  /** 创建私密观影室 */
  onCreateParty?: () => Promise<boolean> | void;
  /** 邀请正在看同一作品的人 */
  onInviteViewers?: () => void;
}

type MobileSheetKey = 'episodes' | 'sources' | 'danmaku' | 'reviews';
type MobileContentTabKey = 'chat' | 'info';
type DesktopTabKey = 'chat' | 'main' | 'sources' | 'danmaku' | 'reviews';

export const MOBILE_EPISODE_STRIP_SIZE = 50;
const MOBILE_EPISODE_STRIP_LEADING = 24;
// 自动滚动时让当前集落在左侧第 4 个位置附近，左侧仍可见前 3 集
const MOBILE_EPISODE_STRIP_TARGET_OFFSET = 3;

export function buildMobileEpisodeStrip(
  totalEpisodes: number,
  value: number,
  episodeGroups?: EpisodeGroup[],
): number[] {
  if (totalEpisodes <= 1) {
    return [];
  }

  const current = Math.min(Math.max(1, value), totalEpisodes);
  const position = resolveEpisodeGroupPosition(
    episodeGroups,
    current - 1,
    totalEpisodes,
  );
  const rangeStart = position ? current - position.episodeOffset : 1;
  const rangeCount = position ? position.groupCount : totalEpisodes;
  const localCurrent = current - rangeStart + 1;

  const maxStart = Math.max(1, rangeCount - MOBILE_EPISODE_STRIP_SIZE + 1);
  const localStart = Math.min(
    Math.max(1, localCurrent - MOBILE_EPISODE_STRIP_LEADING),
    maxStart,
  );
  const localEnd = Math.min(
    rangeCount,
    localStart + MOBILE_EPISODE_STRIP_SIZE - 1,
  );
  return Array.from(
    { length: localEnd - localStart + 1 },
    (_, i) => rangeStart + localStart + i - 1,
  );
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
  download,
  videoCover = '',
  videoDoubanId = 0,
  onSourceDetailFetched,
  onAddSources,
  onDanmakuReload,
  onDanmakuHeatmapChange,
  artPlayer = null,
  openSourcesRequest = 0,
  openEpisodesRequest = 0,
  openReviewsRequest = 0,
  openDanmakuRequest = 0,
  openPartyChatRequest = 0,
  immersive = false,
  isEpisodeSelectorCollapsed = false,
  onEnterVertical,
  canCreateParty = false,
  creatingParty = false,
  onCreateParty,
  onInviteViewers,
}) => {
  const isMobile = useIsMobileViewport();
  // md 以上对应 split，窄屏对应 phone-landscape；竖屏平板收起后仍显示侧栏。
  const sideBySide = useViewportQuery(
    '(orientation: landscape), (min-width: 1280px)',
  );
  const desktopVisible =
    isMobile === false &&
    !immersive &&
    (!isEpisodeSelectorCollapsed || sideBySide === false);
  const runtimeConfig = useRuntimeConfig();
  const danmakuEnabled = runtimeConfig.ENABLE_DANMAKU;

  const { session } = useParty();
  const inParty = usePartyState((state) => state.status === 'joined');

  const variantSources = useMemo(() => {
    if (!detail) {
      return [];
    }

    return getSourceBundle(detail);
  }, [detail]);

  const displayEpisodeCount = detail
    ? getDisplayEpisodeCount(detail)
    : totalEpisodes;
  const resolvedDoubanId = useMemo(() => {
    if (videoDoubanId > 0) return videoDoubanId;
    if (detail?.douban_id && detail.douban_id > 0) return detail.douban_id;

    return pickDoubanId(
      [detail, ...variantSources, ...availableSources].filter(
        Boolean,
      ) as SearchResult[],
      detail?.title || videoTitle || '',
      displayEpisodeCount,
    );
  }, [
    availableSources,
    detail,
    displayEpisodeCount,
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
  const [desktopTab, setDesktopTab] = useState<DesktopTabKey>(() => {
    if (reviewsRequest) return 'reviews';
    return session.getState().status === 'joined' ? 'chat' : 'main';
  });
  const [mobileContentTab, setMobileContentTab] = useState<MobileContentTabKey>(
    () => (session.getState().status === 'joined' ? 'chat' : 'info'),
  );
  const [chatFocusRequest, setChatFocusRequest] = useState(0);
  const handleChatFocusHandled = useCallback(() => {
    setChatFocusRequest(0);
  }, []);
  const prevInPartyRef = useRef(inParty);
  useEffect(() => {
    const wasInParty = prevInPartyRef.current;
    prevInPartyRef.current = inParty;
    if (!wasInParty && inParty) {
      setDesktopTab('chat');
      setMobileContentTab('chat');
    } else if (wasInParty && !inParty) {
      setDesktopTab('main');
      setMobileContentTab('info');
      setChatFocusRequest(0);
    }
  }, [inParty]);
  // 记下已处理的请求，退出后再进房不会重复抢焦点
  const handledChatRequestRef = useRef(openPartyChatRequest);
  useEffect(() => {
    if (openPartyChatRequest === handledChatRequestRef.current || !inParty)
      return;
    handledChatRequestRef.current = openPartyChatRequest;
    setDesktopTab('chat');
    setMobileContentTab('chat');
    setMobileSheet(null);
    setChatFocusRequest(openPartyChatRequest);
  }, [inParty, openPartyChatRequest]);
  useEffect(() => {
    if (desktopTab !== 'chat' || mobileContentTab !== 'chat') {
      setChatFocusRequest(0);
    }
  }, [desktopTab, mobileContentTab]);

  const desktopChatUnread = usePartyChatUnread(desktopTab === 'chat');
  const mobileChatUnread = usePartyChatUnread(mobileContentTab === 'chat');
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
  const openMobileReviews = useCallback(() => {
    setReviewEditRequested(false);
    setMobileSheet('reviews');
  }, []);

  const stripEpisodes = useMemo(
    () => buildMobileEpisodeStrip(totalEpisodes, value, detail?.episode_groups),
    [detail?.episode_groups, totalEpisodes, value],
  );
  const stripItems = useMemo(
    () =>
      stripEpisodes.map((episodeNumber) => ({
        episodeNumber,
        ...getEpisodeButtonLabel(
          episodes_titles?.[episodeNumber - 1],
          episodeNumber - 1,
          totalEpisodes,
          detail?.episode_groups,
        ),
      })),
    [detail?.episode_groups, episodes_titles, stripEpisodes, totalEpisodes],
  );
  const stripLabelsKey = useMemo(
    () => stripItems.map((item) => item.label).join('\0'),
    [stripItems],
  );
  const hasStrip = stripEpisodes.length > 0;
  const stripContainerRef = useRef<HTMLDivElement>(null);
  const stripScrollStateRef = useRef<{
    positioned: boolean;
    windowStart: number | null;
    labelsKey: string | null;
    lastWidth: number;
  }>({ positioned: false, windowStart: null, labelsKey: null, lastWidth: 0 });
  const latestStripRef = useRef({ stripEpisodes, stripLabelsKey, value });

  const scrollStripToActive = useCallback((forceAuto: boolean) => {
    const container = stripContainerRef.current;
    if (!container) return;

    const width = container.clientWidth;
    const state = stripScrollStateRef.current;
    if (width <= 0) {
      state.lastWidth = 0;
      return;
    }

    const {
      stripEpisodes: episodes,
      stripLabelsKey: labelsKey,
      value: currentEpisode,
    } = latestStripRef.current;
    const activeIndex = episodes.indexOf(currentEpisode);
    if (activeIndex < 0) return;

    // 前 stripEpisodes.length 个直接子元素与 stripEpisodes 一一对应
    const firstButton = container.children[0] as HTMLElement | undefined;
    const activeButton = container.children[activeIndex] as
      | HTMLElement
      | undefined;
    const anchorIndex = Math.max(
      0,
      activeIndex - MOBILE_EPISODE_STRIP_TARGET_OFFSET,
    );
    const anchorButton = container.children[anchorIndex] as
      | HTMLElement
      | undefined;
    if (!firstButton || !activeButton || !anchorButton) return;

    const baseLeft = firstButton.offsetLeft;
    const anchorLeft = anchorButton.offsetLeft - baseLeft;
    const activeLeft = activeButton.offsetLeft - baseLeft;
    // 前置按钮较宽时保证当前集不被推出可视区右侧
    const minLeftForActiveRight =
      activeButton.offsetLeft + activeButton.offsetWidth - width;
    const desiredLeft = Math.min(
      activeLeft,
      Math.max(anchorLeft, minLeftForActiveRight),
    );
    const maxScrollLeft = Math.max(0, container.scrollWidth - width);
    const left = Math.min(maxScrollLeft, Math.max(0, desiredLeft));
    const windowStart = episodes[0] ?? null;
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const useAuto =
      forceAuto ||
      !state.positioned ||
      state.lastWidth <= 0 ||
      state.windowStart !== windowStart ||
      state.labelsKey !== labelsKey ||
      reducedMotion;

    container.scrollTo({
      left,
      behavior: useAuto ? 'auto' : 'smooth',
    });
    state.positioned = true;
    state.windowStart = windowStart;
    state.labelsKey = labelsKey;
    state.lastWidth = width;
  }, []);

  useLayoutEffect(() => {
    latestStripRef.current = { stripEpisodes, stripLabelsKey, value };
    if (!hasStrip) {
      stripScrollStateRef.current = {
        positioned: false,
        windowStart: null,
        labelsKey: null,
        lastWidth: 0,
      };
      return;
    }
    scrollStripToActive(false);
  }, [hasStrip, stripEpisodes, stripLabelsKey, value, scrollStripToActive]);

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
      collapseSourcesForDisplay(availableSources, currentSource, currentId)
        .length,
    [availableSources, currentId, currentSource],
  );

  const desktopTabs: {
    key: DesktopTabKey;
    label: string;
    count?: number;
    dot?: boolean;
  }[] = [
    ...(inParty
      ? [{ key: 'chat' as const, label: '聊天', dot: desktopChatUnread }]
      : []),
    { key: 'main', label: '详情' },
    { key: 'sources', label: '换源', count: sourceCount },
    ...(danmakuEnabled ? [{ key: 'danmaku', label: '弹幕' } as const] : []),
    { key: 'reviews', label: '评价' },
  ];

  const mobileContentTabs: {
    key: MobileContentTabKey;
    label: string;
    dot?: boolean;
  }[] = [
    { key: 'chat', label: '聊天', dot: mobileChatUnread },
    { key: 'info', label: '详情' },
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
          download={download}
          onCreateWatchParty={
            layout === 'desktop' && canCreateParty && onCreateParty
              ? () => void onCreateParty()
              : undefined
          }
          watchPartyCreating={creatingParty}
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

  const renderDanmakuTab = (showDisplaySettings: boolean) => (
    <DanmakuTab
      source={currentSource ?? ''}
      videoId={currentId ?? ''}
      episodeIndex={Math.max(0, value - 1)}
      searchTitle={detail?.title || videoTitle || ''}
      onReload={onDanmakuReload}
      onHeatmapChange={onDanmakuHeatmapChange}
      artPlayer={artPlayer}
      showDisplaySettings={showDisplaySettings}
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

  return (
    <div className={EPISODE_SELECTOR_ROOT_CLASS}>
      <div className={MOBILE_PANEL_CLASS}>
        <div className={MOBILE_ACTION_ROW_CLASS}>
          {onEnterVertical && (
            <button
              type='button'
              aria-label='竖屏播放'
              title='竖屏播放'
              className={MOBILE_ICON_BUTTON_CLASS}
              onClick={onEnterVertical}
            >
              <Smartphone className='h-4 w-4 text-gray-500 dark:text-gray-400' />
            </button>
          )}
          {hasEpisodesTab && (
            <button
              type='button'
              className={MOBILE_ACTION_BUTTON_CLASS}
              onClick={() => setMobileSheet('episodes')}
            >
              <LayoutGrid className='h-3.5 w-3.5' />
              选集
            </button>
          )}
          <button
            type='button'
            className={MOBILE_ACTION_BUTTON_CLASS}
            onClick={() => setMobileSheet('sources')}
          >
            <ArrowLeftRight className='h-3.5 w-3.5' />
            换源
          </button>
          {danmakuEnabled && (
            <button
              type='button'
              className={MOBILE_ACTION_BUTTON_CLASS}
              onClick={() => setMobileSheet('danmaku')}
            >
              <MessageSquare className='h-3.5 w-3.5' />
              弹幕
            </button>
          )}
          {canCreateParty && onCreateParty && (
            <button
              type='button'
              disabled={creatingParty}
              aria-busy={creatingParty}
              className={MOBILE_ACTION_BUTTON_CLASS}
              onClick={() => void onCreateParty()}
            >
              {creatingParty ? (
                <Spinner className='h-3.5 w-3.5' />
              ) : (
                <UsersRound className='h-3.5 w-3.5' />
              )}
              一起看
            </button>
          )}
        </div>

        {stripItems.length > 0 && (
          <div
            ref={stripContainerRef}
            className='scrollbar-hide relative -mx-4 mt-0.5 flex scroll-px-4 gap-2 overflow-x-auto px-4 pb-1 pt-1.5'
          >
            {stripItems.map(({ episodeNumber, label, fullTitle }) => {
              const active = episodeNumber === value;
              const progress = episodeProgress?.[episodeNumber - 1];
              const progressLabel = getEpisodeProgressLabel(progress);
              const buttonTitle = [fullTitle, progressLabel]
                .filter(Boolean)
                .join(' · ');
              return (
                <button
                  key={episodeNumber}
                  type='button'
                  aria-current={active ? 'true' : undefined}
                  aria-label={buttonTitle}
                  title={buttonTitle}
                  className={`relative flex h-10 min-w-[44px] max-w-[10rem] shrink-0 items-center justify-center rounded-lg px-2 text-sm font-medium tabular-nums transition-colors ${
                    active
                      ? 'bg-brand-600 text-white'
                      : 'overflow-hidden bg-gray-900/[0.05] text-gray-700 dark:bg-white/[0.06] dark:text-gray-200'
                  }`}
                  onClick={() => onChange?.(episodeNumber - 1)}
                >
                  <EpisodeProgressMark progress={progress} active={active} />
                  {active && <SeasonEpisodeMark />}
                  <span className='relative block max-w-full truncate'>
                    {label}
                  </span>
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

        <div className={MOBILE_INFO_SURFACE_CLASS}>
          {inParty ? (
            <>
              <TabBar
                tabs={mobileContentTabs}
                active={mobileContentTab}
                onChange={setMobileContentTab}
                ariaLabel='观影室与详情'
              />
              <PlayerPanelContent>
                {mobileContentTab === 'chat' ? (
                  <BackContainerVisible.Provider
                    value={!immersive && sideBySide === false}
                  >
                    <PartyChatSlot
                      mobile
                      onInviteViewers={onInviteViewers}
                      focusRequest={chatFocusRequest}
                      onFocusHandled={handleChatFocusHandled}
                    />
                  </BackContainerVisible.Provider>
                ) : (
                  renderInfoTab('mobile', openMobileReviews)
                )}
              </PlayerPanelContent>
            </>
          ) : (
            renderInfoTab('mobile', openMobileReviews)
          )}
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
              {renderDanmakuTab(immersive)}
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

      <BackContainerVisible.Provider value={desktopVisible}>
        <div className={DESKTOP_PANEL_CLASS}>
          <SeasonPanelDecor />
          <TabBar
            tabs={desktopTabs}
            active={desktopTab}
            onChange={setDesktopTab}
          />

          <PlayerPanelContent>
            {inParty && desktopTab === 'chat' && (
              <PartyChatSlot
                onInviteViewers={onInviteViewers}
                focusRequest={chatFocusRequest}
                onFocusHandled={handleChatFocusHandled}
              />
            )}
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
                            mark={<SeasonMark className='w-[18px] shrink-0' />}
                            count={
                              displayEpisodeCount > 1
                                ? displayEpisodeCount
                                : undefined
                            }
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
            {danmakuEnabled &&
              desktopTab === 'danmaku' &&
              renderDanmakuTab(false)}
            {desktopTab === 'reviews' && renderReviewsTab()}
          </PlayerPanelContent>
        </div>
      </BackContainerVisible.Provider>
    </div>
  );
};

export default EpisodeSelector;
