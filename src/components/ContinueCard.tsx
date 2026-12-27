'use client';

import { Check, MoreVertical } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';

import {
  type CardActionAnchor,
  buildCardActions,
} from '@/components/card-actions/actions';
import { useCardInteractionManager } from '@/components/CardInteractionProvider';
import {
  CONTINUE_CARD_CLASS,
  CONTINUE_CARD_COVER_CLASS,
  CONTINUE_CARD_FLUID_CLASS,
  CONTINUE_CARD_META_ROW_CLASS,
  CONTINUE_CARD_TITLE_ROW_CLASS,
} from '@/components/continue-card/layout';
import { buildContinuePlayUrl } from '@/components/continue-card/play-url';
import CoverImage from '@/components/CoverImage';
import { useOpenListPicker } from '@/components/list-picker-context';
import NavigationPendingOverlay from '@/components/NavigationPendingOverlay';
import {
  POSTER_BADGE_CLASS,
  POSTER_CARD_INTERACTION_CLASS,
  POSTER_HOVER_SHADE_CLASS,
} from '@/components/poster-card-layout';
import { VideoCardTitle } from '@/components/video-card/VideoCardTitle';
import { useOpenWatchRecord } from '@/components/watch-record-context';
import { warmupDanmakuForNavigation } from '@/features/play/lib/danmaku/navigation-warmup';
import { useLongPress } from '@/hooks/useLongPress';
import { usePendingNavigation } from '@/hooks/usePendingNavigation';
import { usePlaybackIntentPrefetch } from '@/hooks/usePlaybackIntentPrefetch';
import { getAuthInfoFromBrowserCookie } from '@/lib/auth.client';
import {
  deleteFavorite,
  deletePlayRecord,
  isFavorited,
  markPlayRecordUpdateRead,
  saveFavorite,
  setFavoriteTracking,
  setPlayRecordTracking,
} from '@/lib/db.client';
import type { ResumeGroupIdentity } from '@/lib/episode-groups';
import {
  getCurrentNavigationPath,
  withReturnTo,
} from '@/lib/navigation-return';
import { savePlayIntent } from '@/lib/play-intent';
import { hasPlayRecordUpdate, isTrackingEnabled } from '@/lib/play-records';
import { formatTime } from '@/lib/player-utils';
import { showToast } from '@/lib/toast';
import { canUseNetworkPrefetch, warmupForPlayback } from '@/lib/video-prefetch';

function formatRemaining(seconds: number) {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes < 60) return `剩 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `剩 ${hours} 小时 ${rest} 分` : `剩 ${hours} 小时`;
}

// 时长已知时给剩余时间，未知时退回已看到的位置
function describeProgress(resumeTime: number, duration?: number) {
  if (!(resumeTime > 0)) return null;
  if (duration && duration > resumeTime) {
    return formatRemaining(duration - resumeTime);
  }
  return `看到 ${formatTime(resumeTime)}`;
}

interface ContinueCardProps {
  source: string;
  id: string;
  title: string;
  poster: string;
  year?: string;
  sourceName?: string;
  currentEpisode: number;
  totalEpisodes: number;
  hasUpdate?: boolean;
  trackingEnabled?: boolean;
  availableEpisodes?: number;
  /** 播放记录的真实集索引（0-based）；分组源展示集数与真实索引不一致时使用 */
  resumeEpisodeIndex?: number;
  /** 分组源的分组身份；上游更新后据此重新对齐集索引 */
  resumeGroup?: ResumeGroupIdentity;
  progress: number;
  resumeTime: number;
  recordDuration?: number;
  query?: string;
  onDelete?: () => void;
  /** 铺满网格格子，横排滚动时保持固定宽度 */
  fluid?: boolean;
  /** favorite 为尚未观看的收藏：没有进度与可删除的播放记录，追更开关写在收藏上 */
  kind?: 'record' | 'favorite';
  /** 追更视图的播出日角标，有更新时让位给更新角标 */
  schedule?: { tone: 'today' | 'scheduled'; label: string } | null;
  /** 批量编辑：点击切换选中，不播放也不弹菜单 */
  selectable?: boolean;
  selected?: boolean;
  onSelect?: () => void;
}

export default function ContinueCard({
  source,
  id,
  title,
  poster,
  year,
  sourceName,
  currentEpisode,
  totalEpisodes,
  hasUpdate = false,
  trackingEnabled = true,
  availableEpisodes = totalEpisodes,
  resumeEpisodeIndex,
  resumeGroup,
  progress,
  resumeTime,
  recordDuration,
  query,
  onDelete,
  fluid = false,
  kind = 'record',
  schedule = null,
  selectable = false,
  selected = false,
  onSelect,
}: ContinueCardProps) {
  const { pending: navigating, navigate } = usePendingNavigation();
  const prefetchProps = usePlaybackIntentPrefetch({
    source,
    id,
    disabled: selectable,
  });
  const interactionId = useId();
  const openWatchRecord = useOpenWatchRecord();
  const openListPicker = useOpenListPicker();
  const { showActionSheet, showConfirm } = useCardInteractionManager();
  const [visibleHasUpdate, setVisibleHasUpdate] = useState(hasUpdate);
  const [visibleTrackingEnabled, setVisibleTrackingEnabled] =
    useState(trackingEnabled);

  useEffect(() => setVisibleHasUpdate(hasUpdate), [hasUpdate]);
  useEffect(
    () => setVisibleTrackingEnabled(trackingEnabled),
    [trackingEnabled],
  );

  const handlePlay = useCallback(() => {
    if (navigating) return;
    const playUrl = withReturnTo(
      buildContinuePlayUrl({ source, id, title, year, query }),
      getCurrentNavigationPath(),
    );
    const authInfo = getAuthInfoFromBrowserCookie();
    if (authInfo?.username) {
      if (currentEpisode && Number.isFinite(resumeTime) && resumeTime > 0) {
        savePlayIntent({
          source,
          id,
          episodeIndex: resumeEpisodeIndex ?? Math.max(0, currentEpisode - 1),
          resumeTime,
          recordDuration,
          knownEpisodeCount: availableEpisodes,
          groupLabel: resumeGroup?.label,
          groupIndex: resumeGroup?.index,
          groupTotal: resumeGroup?.total,
        });
      }

      if (canUseNetworkPrefetch()) {
        warmupForPlayback(source, id);
        void warmupDanmakuForNavigation({
          source,
          videoId: id,
          episodeIndex: resumeEpisodeIndex ?? Math.max(0, currentEpisode - 1),
          searchTitle: title,
          searchYear: year || '',
        });
      }
    }

    navigate(playUrl);
  }, [
    navigating,
    navigate,
    source,
    id,
    title,
    year,
    query,
    currentEpisode,
    resumeEpisodeIndex,
    resumeGroup,
    resumeTime,
    recordDuration,
    availableEpisodes,
  ]);

  const handleDelete = useCallback(() => {
    showConfirm(interactionId, {
      objectKey: `${source}+${id}`,
      title: '确认删除播放记录？',
      message: `将删除《${title}》的播放记录`,
      cancelText: '取消',
      confirmText: '确认删除',
      onConfirm: async () => {
        await deletePlayRecord(source, id);
        onDelete?.();
      },
    });
  }, [showConfirm, interactionId, title, source, id, onDelete]);

  const handleMarkUpdateRead = useCallback(async () => {
    await markPlayRecordUpdateRead(source, id);
    setVisibleHasUpdate(false);
  }, [id, source]);

  const handleToggleTracking = useCallback(async () => {
    let enabled: boolean;
    if (kind === 'favorite') {
      const favorite = await setFavoriteTracking(
        source,
        id,
        !visibleTrackingEnabled,
      );
      enabled = favorite.tracking_enabled !== false;
    } else {
      const record = await setPlayRecordTracking(
        source,
        id,
        !visibleTrackingEnabled,
      );
      enabled = isTrackingEnabled(record);
      setVisibleHasUpdate(hasPlayRecordUpdate(record));
    }
    setVisibleTrackingEnabled(enabled);
    showToast(enabled ? '已开启追更' : '已取消追更', 'success');
  }, [id, kind, source, visibleTrackingEnabled]);

  // 当前组可能是短线路或单季，首次获取详情后再确定收藏总数。
  const favoriteEpisodes = resumeGroup ? 0 : totalEpisodes;
  const openActions = useCallback(
    async (anchorRect?: CardActionAnchor) => {
      let favorited: boolean | null = null;
      try {
        favorited = await isFavorited(source, id);
      } catch {
        // 数据层已提示失败，收藏项保持未知并禁用，重新打开菜单时重试。
      }

      showActionSheet(interactionId, {
        objectKey: `${source}+${id}`,
        title,
        poster,
        actions: buildCardActions({
          play: { onClick: handlePlay },
          favorite: {
            favorited,
            onToggle: async () => {
              if (favorited === null) return;
              if (favorited) {
                await deleteFavorite(source, id);
                showToast('已取消收藏', 'success');
                return;
              }
              await saveFavorite(source, id, {
                title,
                source_name: sourceName || '',
                year: year || '',
                cover: poster,
                total_episodes: favoriteEpisodes,
                save_time: Date.now(),
                search_title: query || '',
              });
              showToast('已加入收藏', 'success');
            },
          },
          addToList: openListPicker
            ? () =>
                openListPicker({
                  source,
                  id,
                  title,
                  year,
                  cover: poster,
                  searchTitle: query || undefined,
                })
            : null,
          watchRecord: openWatchRecord
            ? () =>
                openWatchRecord({
                  source,
                  id,
                  title,
                  year,
                  cover: poster,
                  sourceName: sourceName || '',
                  totalEpisodes: favoriteEpisodes,
                  searchTitle: query || undefined,
                })
            : null,
          updates: {
            // 收藏的更新只能在消息中心标为已读
            hasUpdate: kind === 'record' && visibleHasUpdate,
            onMarkRead: handleMarkUpdateRead,
            tracking: visibleTrackingEnabled,
            onToggleTracking: handleToggleTracking,
          },
          remove: kind === 'record' ? handleDelete : undefined,
        }),
        sourceName: sourceName?.trim() || source,
        anchorRect: anchorRect ?? null,
      });
    },
    [
      showActionSheet,
      interactionId,
      title,
      poster,
      source,
      id,
      sourceName,
      year,
      favoriteEpisodes,
      query,
      handlePlay,
      handleDelete,
      handleMarkUpdateRead,
      handleToggleTracking,
      kind,
      openListPicker,
      openWatchRecord,
      visibleHasUpdate,
      visibleTrackingEnabled,
    ],
  );

  const longPressProps = useLongPress({
    onLongPress: () => void openActions(),
    onClick: handlePlay,
  });
  const handleActivate = selectable ? () => onSelect?.() : handlePlay;

  const progressPercent = Math.min(100, Math.max(0, progress));
  const showUpdate = visibleHasUpdate && availableEpisodes > 1;
  const progressText = describeProgress(resumeTime, recordDuration);
  const metaText =
    kind === 'favorite'
      ? totalEpisodes > 1
        ? `共 ${totalEpisodes} 集 · 未开始`
        : '未开始'
      : totalEpisodes > 1
        ? [`第 ${currentEpisode}/${totalEpisodes} 集`, progressText]
            .filter(Boolean)
            .join(' · ')
        : (progressText ?? '未开始');

  return (
    <div className={fluid ? CONTINUE_CARD_FLUID_CLASS : CONTINUE_CARD_CLASS}>
      <div
        role={selectable ? 'button' : 'link'}
        data-continue-card
        {...prefetchProps}
        tabIndex={0}
        aria-label={
          selectable
            ? `选择 ${title}`
            : `${kind === 'favorite' ? '播放' : '继续播放'} ${title}`
        }
        aria-pressed={selectable ? selected : undefined}
        aria-busy={navigating || undefined}
        className={`${POSTER_CARD_INTERACTION_CLASS} select-none outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-4 focus-visible:ring-offset-white dark:focus-visible:ring-offset-gray-950`}
        onClick={handleActivate}
        onContextMenu={(event) => {
          event.preventDefault();
          if (selectable) return;
          void openActions({
            top: event.clientY,
            left: event.clientX,
            width: 0,
            height: 0,
          });
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || (selectable && event.key === ' ')) {
            event.preventDefault();
            handleActivate();
          }
        }}
        {...(selectable ? {} : longPressProps)}
      >
        <div
          className={`${CONTINUE_CARD_COVER_CLASS} poster-rounded-clip relative overflow-hidden bg-gray-100 dark:bg-gray-800`}
        >
          <CoverImage src={poster} alt={title} checkClientCacheBeforeLoad />
          <div className={POSTER_HOVER_SHADE_CLASS} />
          {showUpdate ? (
            <span
              data-continue-update
              className={`pointer-events-none absolute bottom-2.5 left-2 bg-amber-500 font-semibold text-white ${POSTER_BADGE_CLASS}`}
            >
              更新至 {availableEpisodes} 集
            </span>
          ) : (
            schedule && (
              <span
                data-continue-schedule
                className={`pointer-events-none absolute bottom-2.5 left-2 text-white ${POSTER_BADGE_CLASS} ${
                  schedule.tone === 'today'
                    ? 'bg-brand-500 font-semibold'
                    : 'bg-black/70'
                }`}
              >
                {schedule.label}
              </span>
            )
          )}
          {kind === 'record' && (
            <div
              data-continue-progress
              className='pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/40'
            >
              <div
                className='h-full bg-brand-500'
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          )}
          {selectable && (
            <div
              className={`absolute inset-0 rounded-lg transition ${
                selected
                  ? 'bg-black/30 ring-2 ring-inset ring-brand-500 dark:ring-brand-400'
                  : 'group-hover:bg-black/10'
              }`}
            >
              <span
                className={`absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full border-2 transition ${
                  selected
                    ? 'border-brand-500 bg-brand-500 text-white'
                    : 'border-white/90 bg-black/20'
                }`}
              >
                {selected && <Check className='h-3 w-3' strokeWidth={3} />}
              </span>
            </div>
          )}
          <NavigationPendingOverlay pending={navigating} />
        </div>
        <div className={`relative ${CONTINUE_CARD_TITLE_ROW_CLASS}`}>
          <VideoCardTitle title={title} className={selectable ? '' : 'pr-6'} />
          {!selectable && (
            <button
              type='button'
              data-button
              aria-label='更多操作'
              className='absolute -right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-gray-400 transition-[color,background-color,opacity] hover:bg-gray-900/[0.06] hover:text-gray-700 focus-visible:opacity-100 group-hover:opacity-100 dark:text-gray-500 dark:hover:bg-white/[0.08] dark:hover:text-gray-200 [@media(pointer:fine)]:opacity-0'
              onClick={(event) => {
                event.stopPropagation();
                const rect = event.currentTarget.getBoundingClientRect();
                void openActions({
                  top: rect.top,
                  left: rect.left,
                  width: rect.width,
                  height: rect.height,
                });
              }}
            >
              <MoreVertical className='h-4 w-4' />
            </button>
          )}
        </div>
        <p
          data-continue-meta
          className={`${CONTINUE_CARD_META_ROW_CLASS} truncate tabular-nums text-gray-500 dark:text-gray-400`}
        >
          {metaText}
        </p>
      </div>
    </div>
  );
}
