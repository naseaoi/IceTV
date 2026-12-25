import { useEffect, useState } from 'react';

import { usePartyState } from '@/features/watch-party/hooks/party-context';
import type { PartyState } from '@/features/watch-party/lib/party-session';

function selectLatestOtherChatId({ messages, selfId }: PartyState): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.kind === 'chat' && message.authorId !== selfId)
      return message.id;
  }
  return 0;
}

/** 未查看聊天期间收到他人消息时为 true；系统消息不计。 */
export function usePartyChatUnread(viewing: boolean): boolean {
  const latest = usePartyState(selectLatestOtherChatId);
  const [seen, setSeen] = useState(latest);
  useEffect(() => {
    // 换房后消息编号从头开始，也要把已读位置收回
    setSeen((prev) => (viewing || latest < prev ? latest : prev));
  }, [latest, viewing]);
  return !viewing && latest > seen;
}
