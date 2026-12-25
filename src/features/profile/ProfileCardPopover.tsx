'use client';

import {
  type CSSProperties,
  type MouseEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import type { CardActionAnchor } from '@/components/card-actions/actions';
import LoadErrorState from '@/components/LoadErrorState';
import { hasOpenModalShell } from '@/components/modals/ModalShell';
import { useFollowToggle } from '@/features/profile/hooks/useFollowToggle';
import {
  ProfileHero,
  ProfileHeroSkeleton,
} from '@/features/profile/ProfileHero';
import { useCloseOnBack } from '@/hooks/useCloseOnBack';
import { usePresence } from '@/hooks/usePresence';
import { useRetainedValue } from '@/hooks/useRetainedValue';
import { snapToDevicePixel } from '@/lib/pixel-snap';
import { getUserProfile } from '@/lib/profile.client';
import { showToast } from '@/lib/toast';
import type { UserProfileView } from '@/lib/types';
import { getErrorMessage, isAbortError } from '@/lib/user-facing-error';

const EXIT_MS = 200;
const ANCHOR_GAP = 12;
const VIEWPORT_GAP = 12;
// 窄屏放不下锚点旁的位置，改为居中加遮罩
const CENTERED_QUERY = '(max-width: 639px)';

export interface ProfileCardTarget {
  profileId: string;
  anchor: CardActionAnchor;
}

function ProfileCardContent({ profileId }: { profileId: string }) {
  const [profile, setProfile] = useState<UserProfileView | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const { busy, toggleFollow } = useFollowToggle(
    profile,
    setProfile,
    (message) => showToast(message, 'error'),
  );

  useEffect(() => {
    let active = true;
    setError('');
    getUserProfile(profileId).then(
      (value) => active && setProfile(value),
      (reason) => {
        if (active && !isAbortError(reason))
          setError(getErrorMessage(reason, '资料加载失败'));
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, profileId]);

  if (profile)
    return (
      <ProfileHero
        profile={profile}
        profileId={profileId}
        busy={busy}
        onFollow={() => void toggleFollow()}
      />
    );
  if (error)
    return (
      <div className='rounded-3xl bg-white ring-1 ring-gray-900/[0.08] dark:bg-gray-900 dark:ring-white/10'>
        <LoadErrorState
          message={error}
          onRetry={() => setAttempt((value) => value + 1)}
        />
      </div>
    );
  return (
    <div role='status' aria-label='加载中'>
      <ProfileHeroSkeleton preview />
    </div>
  );
}

/** 在触发位置旁悬浮展示用户资料卡，不离开当前页面。 */
export function ProfileCardPopover({
  target,
  onClose,
}: {
  target: ProfileCardTarget | null;
  onClose: () => void;
}) {
  const open = target !== null;
  const shown = useRetainedValue(target);
  const presence = usePresence(open, EXIT_MS);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useCloseOnBack(open, onClose);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!presence.mounted || !panel || !shown) return;
    const place = () => {
      const { anchor } = shown;
      const { offsetWidth: width, offsetHeight: height } = panel;
      const maxLeft = window.innerWidth - width - VIEWPORT_GAP;
      const maxTop = window.innerHeight - height - VIEWPORT_GAP;
      let left = maxLeft / 2 + VIEWPORT_GAP / 2;
      let top = maxTop / 2 + VIEWPORT_GAP / 2;
      let origin = 'center';
      if (!window.matchMedia(CENTERED_QUERY).matches) {
        left = anchor.left - ANCHOR_GAP - width;
        origin = 'right';
        if (left < VIEWPORT_GAP) {
          left = anchor.left + anchor.width + ANCHOR_GAP;
          origin = 'left';
        }
        top = anchor.top - ANCHOR_GAP;
      }
      panel.style.left = `${snapToDevicePixel(Math.max(VIEWPORT_GAP, Math.min(left, maxLeft)))}px`;
      panel.style.top = `${snapToDevicePixel(Math.max(VIEWPORT_GAP, Math.min(top, maxTop)))}px`;
      panel.style.setProperty('--popover-origin', `top ${origin}`);
    };
    place();
    // 资料到达后高度可能变化，须重新收进视口
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [presence.mounted, shown]);

  useEffect(() => {
    if (!open || !presence.mounted) return;
    const panel = panelRef.current;
    const previousFocus = document.activeElement;
    panel?.focus({ preventScroll: true });
    const close = () => onCloseRef.current();
    // 卡内会再打开弹窗，操作弹窗不算点到外部
    const handlePointerDown = (event: PointerEvent) => {
      if (!hasOpenModalShell() && !panel?.contains(event.target as Node))
        close();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || hasOpenModalShell()) return;
      event.stopImmediatePropagation();
      close();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', close);
      if (
        previousFocus instanceof HTMLElement &&
        panel?.contains(document.activeElement)
      )
        previousFocus.focus({ preventScroll: true });
    };
  }, [open, presence.mounted]);

  if (!presence.mounted || !shown) return null;

  // 当前页面可能正在播放，卡内链接一律开新标签
  const openLinkInNewTab = (event: MouseEvent) => {
    const link = (event.target as Element).closest('a[href]');
    if (!(link instanceof HTMLAnchorElement)) return;
    event.preventDefault();
    window.open(link.href, '_blank', 'noopener');
  };

  return createPortal(
    <div className='pointer-events-none fixed inset-0 z-[9998]'>
      <div
        aria-hidden='true'
        data-open={presence.visible}
        className='motion-backdrop pointer-events-auto absolute inset-0 bg-black/50 sm:hidden'
      />
      <div
        ref={panelRef}
        role='dialog'
        aria-label='用户资料'
        tabIndex={-1}
        data-open={presence.visible}
        onClickCapture={openLinkInNewTab}
        style={{ '--popover-shift': '0px' } as CSSProperties}
        className='motion-popover pointer-events-auto absolute left-0 top-0 max-h-[calc(100dvh-24px)] w-[min(340px,calc(100vw-24px))] overflow-y-auto rounded-3xl shadow-2xl shadow-black/20 outline-none [scrollbar-width:none] dark:shadow-black/60 sm:w-[400px] lg:w-[300px] [&::-webkit-scrollbar]:hidden'
      >
        <ProfileCardContent key={shown.profileId} profileId={shown.profileId} />
      </div>
    </div>,
    document.body,
  );
}
