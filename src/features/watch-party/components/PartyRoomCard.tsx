'use client';

import { Clapperboard, LockKeyhole, Pause, UsersRound, X } from 'lucide-react';
import Link from 'next/link';

import CoverImage from '@/components/CoverImage';
import ProfileAvatar from '@/components/ProfileAvatar';
import { buildPartyPath } from '@/features/watch-party/lib/party-link';
import {
  type PartyListing,
  PARTY_MEMBER_LIMIT,
} from '@/features/watch-party/types';

export function PartyRoomCard({
  room,
  onClose,
}: {
  room: PartyListing;
  // 仅管理员传入
  onClose?: () => void;
}) {
  const { episode } = room;
  // 房间不带总集数，单集分组与第 1 集均不标注
  const episodeLabel =
    episode.index > 0 && episode.groupTotal !== 1
      ? [episode.groupLabel, `第${episode.groupIndex ?? episode.index + 1}集`]
          .filter(Boolean)
          .join(' ')
      : '';
  const full = room.memberCount >= PARTY_MEMBER_LIMIT;
  return (
    <article className='group relative rounded-2xl bg-white/70 shadow-sm ring-1 ring-inset ring-black/[0.06] transition hover:bg-white dark:bg-white/[0.04] dark:shadow-none dark:ring-white/[0.06] dark:hover:bg-white/[0.07]'>
      <Link
        href={buildPartyPath(room.code)}
        prefetch={false}
        className='flex gap-3.5 rounded-2xl p-3'
      >
        <div className='relative aspect-[2/3] w-[72px] shrink-0 overflow-hidden rounded-lg bg-gray-200/70 dark:bg-white/[0.05]'>
          {room.cover ? (
            <CoverImage src={room.cover} alt='' sizes='72px' fallbackLabel='' />
          ) : (
            <Clapperboard
              aria-hidden='true'
              className='absolute inset-0 m-auto h-6 w-6 text-gray-400 dark:text-gray-600'
            />
          )}
        </div>
        <div className='flex min-w-0 flex-1 flex-col py-0.5'>
          <h2
            className={`truncate text-[15px] font-medium leading-6 text-gray-900 transition-colors group-hover:text-brand-600 dark:text-gray-100 dark:group-hover:text-brand-400 ${onClose ? 'pr-8' : ''}`}
          >
            {room.title}
          </h2>
          <p className='flex h-5 items-center gap-1.5 text-[13px] text-gray-500 dark:text-gray-400'>
            <span className='truncate'>
              {[episodeLabel, room.year].filter(Boolean).join(' · ')}
            </span>
            {!room.playing && (
              <span className='inline-flex shrink-0 items-center gap-0.5'>
                <Pause aria-hidden='true' className='h-3 w-3' />
                暂停中
              </span>
            )}
          </p>
          <div className='mt-auto flex items-center gap-3 text-xs leading-5 text-gray-500 dark:text-gray-400'>
            <span className='inline-flex min-w-0 flex-1 items-center gap-1.5 text-gray-700 dark:text-gray-300'>
              <ProfileAvatar
                user={{ profileId: room.host.id, avatarSeed: room.host.avatar }}
                className='h-5 w-5 rounded-full'
              />
              <span className='truncate'>{room.host.nickname}</span>
            </span>
            {room.hasPassword && (
              <LockKeyhole
                role='img'
                aria-label='需要密码'
                className='h-3.5 w-3.5 shrink-0'
              />
            )}
            <span className='inline-flex shrink-0 items-center gap-1.5'>
              <span
                aria-label={`${room.memberCount} 人在房内，最多 ${PARTY_MEMBER_LIMIT} 人`}
                className={`inline-flex items-center gap-1 tabular-nums ${full ? 'text-rose-600 dark:text-rose-400' : ''}`}
              >
                <UsersRound aria-hidden='true' className='h-3.5 w-3.5' />
                {room.memberCount}/{PARTY_MEMBER_LIMIT}
              </span>
              {full && (
                <span className='rounded-full bg-rose-50 px-1.5 py-0.5 text-[11px] font-medium leading-none text-rose-600 dark:bg-rose-500/15 dark:text-rose-400'>
                  已满
                </span>
              )}
            </span>
          </div>
        </div>
      </Link>
      {onClose && (
        <button
          type='button'
          aria-label={`关闭 ${room.host.nickname} 的观影室`}
          title='关闭观影室'
          onClick={onClose}
          className='absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full text-gray-400 transition hover:bg-gray-900/[0.06] hover:text-red-600 dark:text-gray-500 dark:hover:bg-white/10 dark:hover:text-red-400'
        >
          <X aria-hidden='true' className='h-4 w-4' />
        </button>
      )}
    </article>
  );
}
