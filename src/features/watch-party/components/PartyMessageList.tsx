'use client';

import { ChevronDown } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import ProfileAvatar from '@/components/ProfileAvatar';
import {
  type PartyUserHandler,
  PartyUserTrigger,
} from '@/features/watch-party/components/PartyUserTrigger';
import type { PartyMember, PartyMessage } from '@/features/watch-party/types';

interface PartyMessageListProps {
  messages: PartyMessage[];
  members: PartyMember[];
  selfId: string;
  onViewUser: PartyUserHandler;
  onUserMenu: PartyUserHandler;
}

const BOTTOM_THRESHOLD_PX = 40;

function formatMessageTime(timestamp: number): string {
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export const PartyMessageList = memo(function PartyMessageList({
  messages,
  members,
  selfId,
  onViewUser,
  onUserMenu,
}: PartyMessageListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const isAtBottomRef = useRef(true);
  const lastMessageIdRef = useRef<number | null>(null);
  const [hasNewMessages, setHasNewMessages] = useState(false);

  const memberAvatarMap = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const member of members) {
      map.set(member.id, member.avatar);
    }
    return map;
  }, [members]);

  const hasChatMessages = useMemo(
    () => messages.some((message) => message.kind === 'chat'),
    [messages],
  );

  const scrollToBottom = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
    isAtBottomRef.current = true;
    setHasNewMessages(false);
  }, []);

  const handleScroll = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const distanceFromBottom =
      list.scrollHeight - list.scrollTop - list.clientHeight;
    const atBottom = distanceFromBottom <= BOTTOM_THRESHOLD_PX;
    isAtBottomRef.current = atBottom;
    if (atBottom) setHasNewMessages(false);
  }, []);

  useEffect(() => {
    const lastMessage = messages[messages.length - 1] ?? null;
    const lastId = lastMessage?.id ?? null;
    const prevId = lastMessageIdRef.current;
    lastMessageIdRef.current = lastId;

    if (lastId === null) {
      setHasNewMessages(false);
      return;
    }

    // 首次渲染直接滚到底部
    if (prevId === null) {
      scrollToBottom();
      return;
    }

    if (lastId === prevId) return;

    const isSelfMessage =
      lastMessage.kind === 'chat' && lastMessage.authorId === selfId;
    if (isAtBottomRef.current || isSelfMessage) {
      scrollToBottom();
    } else if (lastMessage.kind === 'chat') {
      setHasNewMessages(true);
    }
  }, [messages, scrollToBottom, selfId]);

  // 输入框增高、软键盘弹出或面板由隐藏变可见时保持贴底
  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (isAtBottomRef.current) scrollToBottom();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [scrollToBottom]);

  return (
    <div className='relative flex min-h-0 flex-1 flex-col'>
      <div
        ref={listRef}
        onScroll={handleScroll}
        data-party-message-list=''
        className='flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden px-4 py-3'
      >
        {messages.map((message, index) => {
          if (message.kind === 'system') {
            return (
              <div
                key={message.id}
                className='my-2 text-center text-xs text-gray-400 dark:text-gray-500'
              >
                <span className='break-words'>{message.text}</span>
              </div>
            );
          }

          const previous = index > 0 ? messages[index - 1] : null;
          const grouped =
            previous?.kind === 'chat' && previous.authorId === message.authorId;
          const isSelf = message.authorId === selfId;
          const timeText = formatMessageTime(message.at);
          const avatarSeed = memberAvatarMap.get(message.authorId) ?? null;

          return (
            <div
              key={message.id}
              data-party-message-id={message.id}
              data-party-message-self={isSelf ? 'true' : undefined}
              className={`flex gap-2 ${isSelf ? 'flex-row-reverse' : ''} ${
                grouped ? 'mt-1' : 'mt-3 first:mt-0'
              }`}
            >
              {grouped ? (
                <div aria-hidden='true' className='w-7 shrink-0' />
              ) : (
                <PartyUserTrigger
                  user={{
                    id: message.authorId,
                    nickname: message.nickname,
                    avatar: avatarSeed,
                  }}
                  onView={onViewUser}
                  onMenu={onUserMenu}
                  className='mt-0.5 h-7 w-7 shrink-0 self-start rounded-full'
                >
                  <ProfileAvatar
                    user={{ profileId: message.authorId, avatarSeed }}
                    className='h-7 w-7 rounded-full'
                  />
                </PartyUserTrigger>
              )}
              <div
                className={`flex min-w-0 max-w-[80%] flex-col ${
                  isSelf ? 'items-end' : 'items-start'
                }`}
              >
                {!grouped && (
                  <div
                    className={`mb-1 flex items-baseline gap-1.5 text-[11px] ${
                      isSelf ? 'flex-row-reverse' : ''
                    }`}
                  >
                    <span className='truncate font-medium text-gray-600 dark:text-gray-300'>
                      {message.nickname}
                    </span>
                    <time
                      dateTime={new Date(message.at).toISOString()}
                      className='shrink-0 tabular-nums text-gray-400 dark:text-gray-500'
                    >
                      {timeText}
                    </time>
                  </div>
                )}
                <div
                  className={`flex items-end gap-1.5 ${
                    isSelf ? 'flex-row-reverse' : ''
                  }`}
                >
                  <p
                    className={`whitespace-pre-wrap break-words rounded-2xl px-3 py-1.5 text-[13px] leading-relaxed [overflow-wrap:anywhere] ${
                      isSelf
                        ? `${grouped ? '' : 'rounded-tr-sm '}bg-brand-600 text-white dark:bg-brand-500`
                        : `${grouped ? '' : 'rounded-tl-sm '}bg-gray-100 text-gray-900 dark:bg-white/[0.08] dark:text-gray-100`
                    }`}
                  >
                    {message.text}
                  </p>
                  {grouped && (
                    <time
                      dateTime={new Date(message.at).toISOString()}
                      className='shrink-0 pb-0.5 text-[10px] tabular-nums text-gray-400 dark:text-gray-500'
                    >
                      {timeText}
                    </time>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {!hasChatMessages && (
          <div className='flex flex-1 items-center justify-center py-6'>
            <p className='text-xs text-gray-400 dark:text-gray-500'>
              发条消息打个招呼吧
            </p>
          </div>
        )}
      </div>

      {hasNewMessages && (
        <button
          type='button'
          onClick={scrollToBottom}
          className='absolute bottom-2.5 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1 rounded-full bg-brand-600 px-3 py-1 text-xs font-medium text-white shadow-md transition-colors hover:bg-brand-500 dark:bg-brand-500 dark:hover:bg-brand-400'
        >
          <ChevronDown aria-hidden='true' className='h-3.5 w-3.5' />
          新消息
        </button>
      )}
    </div>
  );
});
