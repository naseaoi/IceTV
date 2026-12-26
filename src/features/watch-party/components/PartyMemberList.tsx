'use client';

import { MoreHorizontal } from 'lucide-react';

import ProfileAvatar from '@/components/ProfileAvatar';
import {
  type PartyUserHandler,
  PartyUserTrigger,
} from '@/features/watch-party/components/PartyUserTrigger';
import type { PartyMember } from '@/features/watch-party/types';

interface PartyMemberListProps {
  members: PartyMember[];
  selfId: string;
  isHost: boolean;
  onViewUser: PartyUserHandler;
  onUserMenu: PartyUserHandler;
}

export function PartyMemberList({
  members,
  selfId,
  isHost,
  onViewUser,
  onUserMenu,
}: PartyMemberListProps) {
  return (
    <ul
      aria-label='观影室成员'
      className='divide-y divide-gray-100 py-1 dark:divide-white/[0.06]'
    >
      {members.map((member) => {
        const isSelf = member.id === selfId;
        return (
          <li key={member.id} className='flex items-center gap-1 px-2'>
            <PartyUserTrigger
              user={member}
              onView={onViewUser}
              onMenu={onUserMenu}
              className='my-0.5 flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-gray-900/[0.04] dark:hover:bg-white/[0.05]'
            >
              <ProfileAvatar
                user={{ profileId: member.id, avatarSeed: member.avatar }}
                className={`h-8 w-8 rounded-full ${member.online ? '' : 'opacity-50'}`}
              />
              <span className='flex min-w-0 flex-1 items-center gap-1.5'>
                <span
                  className={`truncate text-sm font-medium ${
                    member.online
                      ? 'text-gray-900 dark:text-gray-100'
                      : 'text-gray-500 dark:text-gray-400'
                  }`}
                >
                  {member.nickname}
                </span>
                {member.isHost && (
                  <span className='shrink-0 rounded-full bg-brand-50 px-1.5 py-0.5 text-[11px] font-medium leading-none text-brand-700 dark:bg-brand-500/15 dark:text-brand-300'>
                    房主
                  </span>
                )}
                {isSelf && (
                  <span className='shrink-0 text-xs text-brand-600 dark:text-brand-400'>
                    我
                  </span>
                )}
                {!member.online && (
                  <span className='shrink-0 text-xs text-gray-400 dark:text-gray-500'>
                    离开中
                  </span>
                )}
              </span>
            </PartyUserTrigger>
            {isHost && !isSelf && (
              <button
                type='button'
                aria-label={`${member.nickname} 的更多操作`}
                aria-haspopup='menu'
                onClick={(event) =>
                  onUserMenu(
                    member,
                    event.currentTarget.getBoundingClientRect(),
                  )
                }
                className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-gray-900/[0.05] hover:text-gray-700 dark:text-gray-500 dark:hover:bg-white/[0.07] dark:hover:text-gray-200'
              >
                <MoreHorizontal aria-hidden='true' className='h-4 w-4' />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
