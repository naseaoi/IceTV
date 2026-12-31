'use client';

import type Artplayer from 'artplayer';
import { useEffect, useRef, useState } from 'react';

import Spinner from '@/components/Spinner';
import { usePartyState } from '@/features/watch-party/hooks/party-context';
import { usePartyReconnecting } from '@/features/watch-party/hooks/usePartyReconnecting';
import { PARTY_CLOSED_MESSAGES } from '@/features/watch-party/lib/party-closed';

const CLOSED_NOTICE_MS = 6_000;

/** 全屏时播放器外的聊天面板与轻提示不可见，连接状态改在播放器内显示。 */
export function PartyPlayerNotice({
  artPlayer,
}: {
  artPlayer: Artplayer | null;
}) {
  const joined = usePartyState((state) => state.status === 'joined');
  const closedReason = usePartyState((state) => state.closedReason);
  const reconnecting = usePartyReconnecting();
  const [closedMessage, setClosedMessage] = useState('');

  const wasJoinedRef = useRef(joined);
  useEffect(() => {
    const wasJoined = wasJoinedRef.current;
    wasJoinedRef.current = joined;
    // 只有系统全屏会盖住轻提示，其余情况再显示就重复了
    if (joined || !wasJoined || !closedReason || !artPlayer?.fullscreen) return;
    setClosedMessage(PARTY_CLOSED_MESSAGES[closedReason]);
  }, [artPlayer, closedReason, joined]);

  useEffect(() => {
    if (!closedMessage) return;
    const timer = setTimeout(() => setClosedMessage(''), CLOSED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [closedMessage]);

  const message = joined
    ? reconnecting && '观影室正在重新连接…'
    : closedMessage;
  if (!message) return null;
  return (
    <div role='status' className='ice-party-notice'>
      {joined && <Spinner className='h-3.5 w-3.5' />}
      <span>{message}</span>
    </div>
  );
}
