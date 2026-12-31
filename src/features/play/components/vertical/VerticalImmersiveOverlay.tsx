'use client';

import type Artplayer from 'artplayer';
import {
  ArrowLeft,
  ArrowLeftRight,
  ChevronRight,
  LayoutGrid,
  MessageCircle,
  MessageSquareOff,
  MessageSquareText,
  MessagesSquare,
  Play,
  RectangleHorizontal,
  Settings,
  SlidersHorizontal,
} from 'lucide-react';
import { type RefObject, useEffect, useRef, useState } from 'react';

import { FavoriteHeartButton } from '@/components/FavoriteHeartButton';
import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import { VerticalProgressBar } from '@/features/play/components/vertical/VerticalProgressBar';
import { usePlayerVideoElement } from '@/features/play/hooks/usePlayerVideoElement';
import {
  type VerticalSwipeLock,
  resolveVerticalSwipeAction,
  resolveVerticalSwipeLock,
} from '@/features/play/lib/verticalImmersive';
import { usePartyChatUnread } from '@/features/watch-party/hooks/usePartyChatUnread';
import { getEpisodeDisplayNumber } from '@/lib/episode-groups';
import { isPlayerFastForwarding } from '@/lib/player-runtime';
import { showTimedArtNotice } from '@/lib/player-utils';
import type { EpisodeGroup } from '@/lib/types';
import { USER_DANMAKU_MAX_LENGTH } from '@/lib/user-danmaku';

interface VerticalImmersiveOverlayProps {
  artRef: RefObject<HTMLDivElement | null>;
  artPlayerRef?: RefObject<Artplayer | null>;
  videoTitle: string;
  totalEpisodes: number;
  displayEpisodeCount: number;
  episodesTitles: string[];
  episodeGroups?: EpisodeGroup[];
  currentEpisodeIndex: number;
  previousEpisodeIndex: number | null;
  nextEpisodeIndex: number | null;
  favorited: boolean;
  favoriteStatus?: 'loading' | 'error';
  onToggleFavorite: () => void;
  danmakuEnabled: boolean;
  onToggleDanmaku?: () => void;
  onSendDanmaku?: (text: string) => Promise<boolean>;
  isVideoLoading: boolean;
  hasBlockingOverlay: boolean;
  startupLocked?: boolean;
  onEpisodeChange: (episodeIndex: number) => void;
  onOpenEpisodes: () => void;
  onOpenSources: () => void;
  onOpenReviews: () => void;
  // 仅在观影室内传入
  onTogglePartyChat?: () => void;
  // 聊天已打开或已开启消息飘屏时为 true，不记未读
  partyChatViewing?: boolean;
  onOpenDanmakuSettings?: () => void;
  onBack: () => void;
  onSwitchToNormal: () => void;
}

const SWIPE_SNAP_BACK_MS = 260;
const EDGE_RUBBER_BAND_FACTOR = 0.32;
const CLICK_SUPPRESS_AFTER_SWIPE_MS = 400;

function isGestureIgnoredTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      '[data-vertical-ignore-gesture], [data-player-overlay], .ice-player-prompt, .art-bottom, .art-control, .art-settings, .art-contextmenus, .art-layer-lock, button, a, input, textarea',
    ),
  );
}

function isTextInputFocused(): boolean {
  const active = document.activeElement;
  return (
    active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
  );
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

const TOP_BUTTON_CLASS =
  'pointer-events-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/10 transition-colors active:bg-black/75';
const ACTION_BUTTON_CLASS =
  'flex min-w-[44px] flex-col items-center gap-1 transition-transform active:scale-90 disabled:cursor-not-allowed disabled:opacity-50';
const ACTION_ICON_SHADOW_CLASS = 'drop-shadow-[0_2px_4px_rgba(0,0,0,0.65)]';
const ACTION_LABEL_CLASS =
  'text-[11px] font-medium tabular-nums text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]';

// 订阅放在叶子组件内，避免新消息到达时触发竖屏层与播放页重渲染
function VerticalPartyChatButton({
  viewing,
  onToggle,
}: {
  viewing: boolean;
  onToggle: () => void;
}) {
  const unread = usePartyChatUnread(viewing);
  return (
    <button
      type='button'
      aria-label='观影室聊天'
      // 按下不让聊天输入框失焦，否则会先关闭，随后的点击又重新打开
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={ACTION_BUTTON_CLASS}
    >
      <span className='relative inline-flex'>
        <MessagesSquare
          strokeWidth={2.5}
          className={`h-7 w-7 text-white ${ACTION_ICON_SHADOW_CLASS}`}
        />
        {unread && (
          <span
            aria-hidden='true'
            data-party-chat-unread
            className='absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-red-500'
          />
        )}
      </span>
      <span className={ACTION_LABEL_CLASS}>聊天</span>
    </button>
  );
}

export function VerticalImmersiveOverlay({
  artRef,
  artPlayerRef,
  videoTitle,
  totalEpisodes,
  displayEpisodeCount,
  episodesTitles,
  episodeGroups,
  currentEpisodeIndex,
  previousEpisodeIndex,
  nextEpisodeIndex,
  favorited,
  favoriteStatus,
  onToggleFavorite,
  danmakuEnabled,
  onToggleDanmaku,
  onSendDanmaku,
  isVideoLoading,
  hasBlockingOverlay,
  startupLocked = false,
  onEpisodeChange,
  onOpenEpisodes,
  onOpenSources,
  onOpenReviews,
  onTogglePartyChat,
  partyChatViewing = false,
  onOpenDanmakuSettings,
  onBack,
  onSwitchToNormal,
}: VerticalImmersiveOverlayProps) {
  const runtimeConfig = useRuntimeConfig();
  const danmakuFeatureEnabled = runtimeConfig.ENABLE_DANMAKU;
  const userDanmakuEnabled =
    danmakuFeatureEnabled && runtimeConfig.ENABLE_USER_DANMAKU;
  const [isPaused, setIsPaused] = useState(false);
  const [danmakuInput, setDanmakuInput] = useState('');
  const [sendingDanmaku, setSendingDanmaku] = useState(false);
  const sendingDanmakuRef = useRef(false);
  const danmakuInputRef = useRef<HTMLInputElement>(null);

  // 暂停时画面中央显示播放图标
  const video = usePlayerVideoElement(artRef);
  useEffect(() => {
    if (!video) return;
    const syncPaused = () => setIsPaused(video.paused);
    const events = ['play', 'playing', 'pause', 'ended'] as const;
    syncPaused();
    events.forEach((name) => video.addEventListener(name, syncPaused));
    return () =>
      events.forEach((name) => video.removeEventListener(name, syncPaused));
  }, [video]);

  const latestRef = useRef({
    previousEpisodeIndex,
    nextEpisodeIndex,
    onEpisodeChange,
  });
  latestRef.current = {
    previousEpisodeIndex,
    nextEpisodeIndex,
    onEpisodeChange,
  };

  // 复用播放器自带设置面板。按钮在播放器外，ArtPlayer 会把这次点击当作失焦并关闭面板，
  // 因此等本次点击派发完再打开
  const openSettingsTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (openSettingsTimerRef.current !== null) {
        window.clearTimeout(openSettingsTimerRef.current);
      }
    },
    [],
  );
  const handleOpenSettings = () => {
    if (openSettingsTimerRef.current !== null) {
      window.clearTimeout(openSettingsTimerRef.current);
    }
    openSettingsTimerRef.current = window.setTimeout(() => {
      openSettingsTimerRef.current = null;
      const player = artPlayerRef?.current;
      if (!player || player.isDestroy) return;
      player.setting.show = true;
    }, 0);
  };

  // 纵向滑动切集与单击切换播放/暂停；横向拖动和长按 3 倍速交回播放器原有手势
  useEffect(() => {
    const artEl = artRef.current;
    const host = artEl?.parentElement;
    if (!artEl || !host) return;

    // 设置面板打开时为模态，触摸与点击只交给 ArtPlayer 处理面板操作与点外关闭
    const isSettingsOpen = () => Boolean(artPlayerRef?.current?.setting?.show);

    let tracking = false;
    let startX = 0;
    let startY = 0;
    let lastY = 0;
    let lastTime = 0;
    let velocityY = 0;
    let lock: VerticalSwipeLock = null;
    let suppressClickUntil = 0;
    let resetTimer: number | null = null;

    const clearResetTimer = () => {
      if (resetTimer === null) return;
      window.clearTimeout(resetTimer);
      resetTimer = null;
    };

    const clearTransform = () => {
      clearResetTimer();
      artEl.style.transition = '';
      artEl.style.transform = '';
    };

    const snapBack = () => {
      clearResetTimer();
      if (prefersReducedMotion()) {
        clearTransform();
        return;
      }
      artEl.style.transition = `transform ${SWIPE_SNAP_BACK_MS}ms var(--motion-spring-soft)`;
      artEl.style.transform = 'translate3d(0, 0, 0)';
      resetTimer = window.setTimeout(() => {
        resetTimer = null;
        artEl.style.transition = '';
        artEl.style.transform = '';
      }, SWIPE_SNAP_BACK_MS + 40);
    };

    const handleTouchStart = (event: TouchEvent) => {
      if (startupLocked || event.touches.length !== 1) return;
      if (isSettingsOpen()) return;
      if (isGestureIgnoredTarget(event.target)) return;
      if (isTextInputFocused()) {
        (document.activeElement as HTMLElement).blur();
        suppressClickUntil = Date.now() + CLICK_SUPPRESS_AFTER_SWIPE_MS;
        return;
      }

      const touch = event.touches[0];
      clearResetTimer();
      tracking = true;
      startX = touch.clientX;
      startY = touch.clientY;
      lastY = touch.clientY;
      lastTime = performance.now();
      velocityY = 0;
      lock = null;
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (!tracking || event.touches.length !== 1) return;

      const touch = event.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (lock === null) {
        const player = artPlayerRef?.current;
        if (player && isPlayerFastForwarding(player)) {
          lock = 'horizontal';
          return;
        }
        lock = resolveVerticalSwipeLock(dx, dy);
        if (lock !== 'vertical') return;
      }

      if (lock !== 'vertical') return;

      event.preventDefault();

      const now = performance.now();
      const dt = now - lastTime;
      if (dt > 0) {
        velocityY = (touch.clientY - lastY) / dt;
      }
      lastY = touch.clientY;
      lastTime = now;

      const { previousEpisodeIndex: prev, nextEpisodeIndex: next } =
        latestRef.current;
      const atBoundary = (dy > 0 && prev === null) || (dy < 0 && next === null);
      const offsetY = atBoundary ? dy * EDGE_RUBBER_BAND_FACTOR : dy;

      artEl.style.transition = 'none';
      artEl.style.transform = `translate3d(0, ${offsetY}px, 0)`;
    };

    const handleTouchEnd = (event: TouchEvent) => {
      if (!tracking) return;
      tracking = false;

      if (lock !== 'vertical') {
        lock = null;
        return;
      }
      lock = null;
      suppressClickUntil = Date.now() + CLICK_SUPPRESS_AFTER_SWIPE_MS;

      const changed = event.changedTouches[0];
      const dy = changed ? changed.clientY - startY : lastY - startY;
      const viewportHeight = host.clientHeight || window.innerHeight || 0;
      const action =
        event.type === 'touchcancel'
          ? null
          : resolveVerticalSwipeAction(dy, velocityY, viewportHeight);

      if (!action) {
        snapBack();
        return;
      }

      const {
        previousEpisodeIndex: prev,
        nextEpisodeIndex: next,
        onEpisodeChange: switchTo,
      } = latestRef.current;

      if (action === 'prev') {
        if (prev === null) {
          snapBack();
          showTimedArtNotice(artPlayerRef?.current ?? null, '已是第一集');
          return;
        }
        clearTransform();
        switchTo(prev);
        return;
      }

      if (next === null) {
        snapBack();
        showTimedArtNotice(artPlayerRef?.current ?? null, '已是最后一集');
        return;
      }
      clearTransform();
      switchTo(next);
    };

    const handleClick = (event: MouseEvent) => {
      if (Date.now() < suppressClickUntil) return;
      if (isSettingsOpen()) return;
      if (isGestureIgnoredTarget(event.target)) return;
      if (isTextInputFocused()) return;
      if (!(event.target instanceof Node) || !artEl.contains(event.target)) {
        return;
      }

      // ArtPlayer 桌面模式单击已自行切换播放；移动端（.art-mobile）单击只切换控制栏，由这里接管
      const player = artPlayerRef?.current;
      if (player?.template?.$player?.classList.contains('art-mobile')) {
        player.toggle();
      }
    };

    host.addEventListener('touchstart', handleTouchStart, { passive: true });
    host.addEventListener('touchmove', handleTouchMove, { passive: false });
    host.addEventListener('touchend', handleTouchEnd, { passive: true });
    host.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    host.addEventListener('click', handleClick);

    return () => {
      clearTransform();
      host.removeEventListener('touchstart', handleTouchStart);
      host.removeEventListener('touchmove', handleTouchMove);
      host.removeEventListener('touchend', handleTouchEnd);
      host.removeEventListener('touchcancel', handleTouchEnd);
      host.removeEventListener('click', handleClick);
    };
  }, [artRef, artPlayerRef, startupLocked]);

  const rawEpisodeTitle =
    currentEpisodeIndex >= 0
      ? episodesTitles[currentEpisodeIndex]?.trim() || ''
      : '';
  const currentEpisodeLabel =
    currentEpisodeIndex >= 0 && totalEpisodes > 0
      ? rawEpisodeTitle
        ? /^\d+$/.test(rawEpisodeTitle)
          ? `第 ${Number(rawEpisodeTitle)} 集`
          : rawEpisodeTitle
        : `第 ${getEpisodeDisplayNumber(episodeGroups, currentEpisodeIndex, totalEpisodes)} 集`
      : '';
  const showEpisodesBar = totalEpisodes > 1;
  const episodesBarLabel =
    displayEpisodeCount > 1 ? `选集 · 共 ${displayEpisodeCount} 集` : '选集';
  const episodesBarAriaLabel =
    displayEpisodeCount > 1 ? `选集，共 ${displayEpisodeCount} 集` : '选集';
  const showCenterPlay = isPaused && !isVideoLoading && !hasBlockingOverlay;
  const canSendDanmaku =
    danmakuEnabled &&
    !sendingDanmaku &&
    danmakuInput.trim().length > 0 &&
    Boolean(onSendDanmaku);

  const handleSendDanmaku = async () => {
    if (!danmakuEnabled || sendingDanmakuRef.current || !onSendDanmaku) return;
    const text = danmakuInput.trim();
    if (!text) return;
    sendingDanmakuRef.current = true;
    setSendingDanmaku(true);
    try {
      const sent = await onSendDanmaku(text);
      if (sent) {
        setDanmakuInput('');
        danmakuInputRef.current?.blur();
      }
    } finally {
      sendingDanmakuRef.current = false;
      setSendingDanmaku(false);
    }
  };

  return (
    <div
      data-vertical-immersive-overlay
      className='pointer-events-none absolute inset-0 z-20 flex flex-col justify-between'
    >
      {/* 顶部栏：左上返回来源页，右上切回普通播放页 */}
      <div
        className='relative z-10 flex items-center justify-between px-3.5'
        style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
      >
        <button
          type='button'
          data-vertical-ignore-gesture
          aria-label='返回'
          title='返回'
          onClick={(event) => {
            event.stopPropagation();
            onBack();
          }}
          className={TOP_BUTTON_CLASS}
        >
          <ArrowLeft className='h-5 w-5' />
        </button>
        <button
          type='button'
          data-vertical-ignore-gesture
          aria-label='切换普通播放'
          title='切换普通播放'
          onClick={(event) => {
            event.stopPropagation();
            onSwitchToNormal();
          }}
          className={TOP_BUTTON_CLASS}
        >
          <RectangleHorizontal className='h-5 w-5' />
        </button>
      </div>

      {/* 暂停时画面中央显示播放图标 */}
      {showCenterPlay && (
        <div
          aria-hidden='true'
          data-vertical-paused-icon
          className='pointer-events-none absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2'
        >
          <div className='flex h-16 w-16 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/15'>
            <Play className='ml-1 h-7 w-7 fill-white' />
          </div>
        </div>
      )}

      {/* 底部渐变遮罩，保证信息区、进度条、选集栏与弹幕栏白字可读 */}
      <div
        aria-hidden='true'
        className='pointer-events-none absolute inset-x-0 bottom-0 h-64 bg-gradient-to-t from-black/85 via-black/45 to-transparent'
      />

      {/* 底部叠放区：右侧操作列 + 左下信息区 + 细进度条 + 选集栏 + 最底部弹幕栏 */}
      <div className='relative z-10 flex flex-col'>
        <div className='flex items-end justify-between gap-4 px-3.5 pb-1'>
          {/* 左下信息区：作品标题 + 当前集，宽度避开右侧操作列 */}
          <div className='min-w-0 flex-1 pb-0.5'>
            <h2 className='line-clamp-2 text-base font-bold leading-snug text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.85)]'>
              {videoTitle}
            </h2>
            {currentEpisodeLabel && (
              <div className='mt-1 truncate text-xs tabular-nums text-white/85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]'>
                {currentEpisodeLabel}
              </div>
            )}
          </div>

          {/* 右侧竖排操作列：收藏、评价、换源、设置 */}
          <div
            data-vertical-ignore-gesture
            className='pointer-events-auto mb-3 flex shrink-0 flex-col items-center gap-5'
          >
            <FavoriteHeartButton
              favorited={favorited}
              status={favoriteStatus}
              onClick={(event) => {
                event.stopPropagation();
                onToggleFavorite();
              }}
              iconSize={28}
              className='min-w-[44px] flex-col gap-1 active:scale-90'
              iconClassName={ACTION_ICON_SHADOW_CLASS}
              unfavoritedIconClassName='fill-white stroke-white'
              label={
                <span aria-hidden='true' className={ACTION_LABEL_CLASS}>
                  {favorited ? '已收藏' : '收藏'}
                </span>
              }
            />

            {onTogglePartyChat && (
              <VerticalPartyChatButton
                viewing={partyChatViewing}
                onToggle={onTogglePartyChat}
              />
            )}

            <button
              type='button'
              aria-label='评价'
              onClick={(event) => {
                event.stopPropagation();
                onOpenReviews();
              }}
              className={ACTION_BUTTON_CLASS}
            >
              <MessageCircle
                className={`h-7 w-7 fill-white text-white ${ACTION_ICON_SHADOW_CLASS}`}
              />
              <span className={ACTION_LABEL_CLASS}>评价</span>
            </button>

            <button
              type='button'
              aria-label='换源'
              disabled={startupLocked}
              onClick={(event) => {
                event.stopPropagation();
                onOpenSources();
              }}
              className={ACTION_BUTTON_CLASS}
            >
              <ArrowLeftRight
                strokeWidth={2.5}
                className={`h-7 w-7 text-white ${ACTION_ICON_SHADOW_CLASS}`}
              />
              <span className={ACTION_LABEL_CLASS}>换源</span>
            </button>

            <button
              type='button'
              aria-label='设置'
              disabled={startupLocked}
              onClick={(event) => {
                event.stopPropagation();
                handleOpenSettings();
              }}
              className={ACTION_BUTTON_CLASS}
            >
              <Settings
                strokeWidth={2.5}
                className={`h-7 w-7 text-white ${ACTION_ICON_SHADOW_CLASS}`}
              />
              <span className={ACTION_LABEL_CLASS}>设置</span>
            </button>
          </div>
        </div>

        {/* 细进度条：位于信息区与选集栏之间 */}
        <div
          style={
            showEpisodesBar || danmakuFeatureEnabled
              ? undefined
              : { paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }
          }
        >
          <VerticalProgressBar artRef={artRef} artPlayerRef={artPlayerRef} />
        </div>

        {/* 整宽「选集」栏：只有一集时不显示 */}
        {showEpisodesBar && (
          <div
            className='border-t border-white/10 bg-black/40'
            style={
              danmakuFeatureEnabled
                ? undefined
                : { paddingBottom: 'env(safe-area-inset-bottom)' }
            }
          >
            <button
              type='button'
              data-vertical-ignore-gesture
              data-vertical-episodes-bar
              aria-label={episodesBarAriaLabel}
              disabled={startupLocked}
              onClick={(event) => {
                event.stopPropagation();
                onOpenEpisodes();
              }}
              className='pointer-events-auto flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs text-white transition-colors active:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50'
            >
              <span className='flex min-w-0 items-center gap-1.5 font-medium tabular-nums'>
                <LayoutGrid className='h-3.5 w-3.5 shrink-0 text-white/80' />
                <span className='truncate'>{episodesBarLabel}</span>
              </span>
              <ChevronRight className='h-4 w-4 shrink-0 text-white/70' />
            </button>
          </div>
        )}

        {/* 最底部弹幕栏：ENABLE_DANMAKU 开启时显示，承接 safe-area-inset-bottom */}
        {danmakuFeatureEnabled && (
          <div
            data-vertical-ignore-gesture
            data-vertical-danmaku-bar
            onClick={(event) => event.stopPropagation()}
            className='pointer-events-auto border-t border-white/10 bg-black/65'
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div className='flex items-center gap-1.5 px-3 py-2'>
              {onToggleDanmaku && (
                <button
                  type='button'
                  aria-label={danmakuEnabled ? '关闭弹幕' : '开启弹幕'}
                  aria-pressed={danmakuEnabled}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleDanmaku();
                  }}
                  className='flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors active:bg-white/15'
                >
                  {danmakuEnabled ? (
                    <MessageSquareText className='h-5 w-5 text-brand-400' />
                  ) : (
                    <MessageSquareOff className='h-5 w-5 text-white/60' />
                  )}
                </button>
              )}

              {onOpenDanmakuSettings && (
                <button
                  type='button'
                  aria-label='弹幕设置'
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenDanmakuSettings();
                  }}
                  className='flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/80 transition-colors active:bg-white/15'
                >
                  <SlidersHorizontal className='h-5 w-5' />
                </button>
              )}

              {userDanmakuEnabled && (
                <div
                  className={`flex h-9 min-w-0 flex-1 items-center rounded-full pl-3.5 pr-1 ring-1 ring-inset transition-colors ${
                    danmakuEnabled
                      ? 'bg-white/15 ring-white/10 focus-within:bg-white/20 focus-within:ring-brand-400/70'
                      : 'bg-white/[0.07] ring-white/[0.06]'
                  }`}
                >
                  <input
                    ref={danmakuInputRef}
                    type='text'
                    value={danmakuInput}
                    onChange={(event) => setDanmakuInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (
                        event.key === 'Enter' &&
                        !event.nativeEvent.isComposing &&
                        event.keyCode !== 229
                      ) {
                        event.preventDefault();
                        void handleSendDanmaku();
                      }
                    }}
                    onClick={(event) => event.stopPropagation()}
                    maxLength={USER_DANMAKU_MAX_LENGTH}
                    enterKeyHint='send'
                    autoComplete='off'
                    disabled={!danmakuEnabled}
                    aria-label='弹幕内容'
                    placeholder={danmakuEnabled ? '发条弹幕...' : '弹幕已关闭'}
                    className='min-w-0 flex-1 border-0 bg-transparent p-0 pr-2 text-xs text-white placeholder:text-white/50 focus:outline-none focus:ring-0 disabled:cursor-not-allowed disabled:text-white/40 disabled:placeholder:text-white/40 supports-[-webkit-touch-callout:none]:text-base'
                  />
                  <button
                    type='button'
                    disabled={!canSendDanmaku}
                    onClick={(event) => {
                      event.stopPropagation();
                      void handleSendDanmaku();
                    }}
                    className='flex h-7 shrink-0 items-center justify-center rounded-full bg-brand-500 px-3 text-xs font-medium text-white transition-colors active:bg-brand-600 disabled:bg-white/10 disabled:text-white/40'
                  >
                    发送
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
