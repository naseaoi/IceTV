'use client';

import ProfileAvatar from '@/components/ProfileAvatar';
import Spinner from '@/components/Spinner';
import { formatTimeSimple } from '@/features/play/lib/formatTime';
import type { PartyOwnPosition } from '@/features/watch-party/hooks/usePartyPlayback';
import type {
  PartyEpisode,
  PartyInviteOffer,
} from '@/features/watch-party/types';

function formatPosition(
  episode: PartyEpisode,
  time: number,
  showEpisode: boolean,
): string {
  return `${
    showEpisode ? `第${episode.groupIndex ?? episode.index + 1}集 ` : ''
  }${formatTimeSimple(time)}`;
}

/** 播放器内的在看邀请，非全屏与全屏共用。 */
export function PartyInviteCard({
  offer,
  showEpisode,
  joining,
  onAccept,
  onDismiss,
  onOptOut,
}: {
  offer: PartyInviteOffer & { own: PartyOwnPosition | null };
  // 单集作品不标集数
  showEpisode: boolean;
  joining: boolean;
  onAccept: () => void;
  onDismiss: () => void;
  onOptOut: () => void;
}) {
  const { own } = offer;
  return (
    <section aria-label='观影室邀请' className='ice-party-invite'>
      <div className='flex items-center gap-2.5'>
        <ProfileAvatar
          user={{ profileId: offer.host.id, avatarSeed: offer.host.avatar }}
          className='h-8 w-8 rounded-full'
        />
        <p className='min-w-0 flex-1 text-[13px] leading-5'>
          <span className='block truncate font-medium text-white'>
            {offer.host.nickname}
          </span>
          <span className='block text-gray-300'>邀请你一起看</span>
        </p>
      </div>
      <dl className='mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs tabular-nums leading-5'>
        <dt className='text-gray-400'>房间进度</dt>
        <dd className='text-gray-100'>
          {formatPosition(offer.episode, offer.position, showEpisode)}
        </dd>
        {own && (
          <>
            <dt className='text-gray-400'>你的进度</dt>
            <dd className='text-gray-100'>
              {formatPosition(own.episode, own.time, showEpisode)}
            </dd>
          </>
        )}
      </dl>
      <p className='mt-1.5 text-xs leading-5 text-gray-400'>
        加入后房内可见你的昵称，你的进度会保留
      </p>
      <div className='mt-2.5 flex items-center gap-1.5 text-[13px]'>
        <button
          type='button'
          disabled={joining}
          onClick={onAccept}
          className='inline-flex h-8 min-w-16 items-center justify-center rounded-full bg-brand-600 px-4 font-medium text-white transition-colors hover:bg-brand-500 disabled:opacity-70'
        >
          {joining ? <Spinner className='h-4 w-4' label='正在加入' /> : '加入'}
        </button>
        <button
          type='button'
          disabled={joining}
          onClick={onDismiss}
          className='h-8 rounded-full px-3 text-gray-200 transition-colors hover:bg-white/10 disabled:opacity-50'
        >
          忽略
        </button>
        <button
          type='button'
          disabled={joining}
          onClick={onOptOut}
          className='ml-auto h-8 rounded-full px-2 text-xs text-gray-400 transition-colors hover:text-gray-200 disabled:opacity-50'
        >
          不再接收
        </button>
      </div>
    </section>
  );
}
