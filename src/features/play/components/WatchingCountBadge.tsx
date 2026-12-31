'use client';

import { UserPlus } from 'lucide-react';
import { useState } from 'react';

import AnimatedCount from '@/components/AnimatedCount';
import {
  PLAYER_TITLE_CHIP_ACTIVE_CLASS,
  PLAYER_TITLE_CHIP_BASE_CLASS,
} from '@/components/player-title-chip';

interface WatchingCountBadgeProps {
  viewerCount: number;
  onInviteViewers?: () => void;
  disabled?: boolean;
}

export function WatchingCountBadge({
  viewerCount,
  onInviteViewers,
  disabled = false,
}: WatchingCountBadgeProps) {
  const [ringDone, setRingDone] = useState(false);
  if (viewerCount < 2) return null;

  const baseClass = `${PLAYER_TITLE_CHIP_BASE_CLASS} ${PLAYER_TITLE_CHIP_ACTIVE_CLASS}`;
  const content = (
    <>
      <span
        aria-hidden='true'
        className='relative inline-flex h-1.5 w-1.5 shrink-0'
      >
        {!ringDone && (
          <span
            className='watching-dot-ring absolute inset-0 rounded-full bg-emerald-500 dark:bg-emerald-400'
            onAnimationEnd={() => setRingDone(true)}
          />
        )}
        <span className='relative h-1.5 w-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400' />
      </span>
      <span className='inline-flex items-center whitespace-nowrap tabular-nums'>
        <AnimatedCount value={viewerCount} />
        <span>人在看</span>
      </span>
    </>
  );

  // 能否邀请会随进出房间改变并更换元素，动效放在外层与状态里才不会重播
  return (
    <span className='motion-badge-in inline-flex shrink-0 origin-right'>
      {onInviteViewers ? (
        <button
          type='button'
          title='邀请在看的人一起看'
          disabled={disabled}
          onClick={onInviteViewers}
          className={`${baseClass} hover:bg-brand-100 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-brand-900/50`}
        >
          {content}
          <UserPlus aria-hidden='true' className='h-3 w-3 shrink-0' />
        </button>
      ) : (
        <span className={baseClass}>{content}</span>
      )}
    </span>
  );
}
