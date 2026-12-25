'use client';

import ProfileAvatar from '@/components/ProfileAvatar';
import type { PartyMember } from '@/features/watch-party/types';

interface PartyMemberListProps {
  members: PartyMember[];
  selfId: string;
  isHost: boolean;
  onKick: (member: PartyMember) => void;
}

export function PartyMemberList({
  members,
  selfId,
  isHost,
  onKick,
}: PartyMemberListProps) {
  return (
    <ul
      aria-label='观影室成员'
      className='divide-y divide-gray-100 py-1 dark:divide-white/[0.06]'
    >
      {members.map((member) => {
        const isSelf = member.id === selfId;
        return (
          <li key={member.id} className='flex items-center gap-2.5 px-4 py-2'>
            <ProfileAvatar
              user={{ profileId: member.id, avatarSeed: member.avatar }}
              className={`h-8 w-8 rounded-full ${member.online ? '' : 'opacity-50'}`}
            />
            <div className='min-w-0 flex-1'>
              <div className='flex min-w-0 items-center gap-1.5'>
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
              </div>
            </div>
            {isHost && !isSelf && (
              <button
                type='button'
                aria-label={`移出 ${member.nickname}`}
                onClick={() => onKick(member)}
                className='shrink-0 rounded-full px-2.5 py-1 text-xs font-medium text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/10'
              >
                移出
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
