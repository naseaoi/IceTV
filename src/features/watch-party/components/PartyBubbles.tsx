'use client';

import { useEffect, useRef, useState } from 'react';

import { usePartyState } from '@/features/watch-party/hooks/party-context';
import type { PartyMessage } from '@/features/watch-party/types';

// 与 globals.css 中 ice-party-bubble 动画时长一致
const BUBBLE_VISIBLE_MS = 6_000;
const BUBBLE_LIMIT = 3;
const RECENT_LIMIT = 6;

function PartyBubble({
  message,
  fading,
}: {
  message: PartyMessage;
  fading: boolean;
}) {
  return (
    <li className={`ice-party-bubble ${fading ? 'ice-party-bubble-fade' : ''}`}>
      {message.kind === 'chat' && (
        <span className='ice-party-bubble-name'>{message.nickname}</span>
      )}
      <span className={message.kind === 'system' ? 'text-gray-300' : ''}>
        {message.text}
      </span>
    </li>
  );
}

/** 新消息短暂浮现；输入时改为常驻显示最近几条。换房须以房间 ID 作 key 重挂。 */
export function PartyBubbles({
  enabled,
  pinned,
}: {
  enabled: boolean;
  pinned: boolean;
}) {
  const messages = usePartyState((state) => state.messages);
  const [shown, setShown] = useState<PartyMessage[]>([]);
  const lastIdRef = useRef(messages.at(-1)?.id ?? 0);
  const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const timers = timersRef.current;
    return () => timers.forEach(clearTimeout);
  }, []);

  useEffect(() => {
    const fresh = messages.filter((message) => message.id > lastIdRef.current);
    if (!fresh.length) return;
    lastIdRef.current = fresh[fresh.length - 1].id;
    if (!enabled) return;
    setShown((current) => [...current, ...fresh].slice(-BUBBLE_LIMIT));
    const ids = new Set(fresh.map((message) => message.id));
    const timer = setTimeout(() => {
      timersRef.current.delete(timer);
      setShown((current) => current.filter(({ id }) => !ids.has(id)));
    }, BUBBLE_VISIBLE_MS);
    timersRef.current.add(timer);
  }, [enabled, messages]);

  const visible = pinned ? messages.slice(-RECENT_LIMIT) : enabled ? shown : [];
  if (!visible.length) return null;
  return (
    <ul aria-label='观影室消息' className='ice-party-bubbles'>
      {visible.map((message) => (
        <PartyBubble key={message.id} message={message} fading={!pinned} />
      ))}
    </ul>
  );
}
