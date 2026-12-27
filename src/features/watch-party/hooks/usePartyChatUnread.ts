import { useState } from 'react';

import {
  useParty,
  usePartyState,
} from '@/features/watch-party/hooks/party-context';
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
  const { session } = useParty();
  // 查看期间返回固定值，收到新消息不触发调用方重渲染
  const latest = usePartyState((state) =>
    viewing ? 0 : selectLatestOtherChatId(state),
  );
  const [seen, setSeen] = useState<number | null>(() =>
    viewing ? null : selectLatestOtherChatId(session.getState()),
  );

  // 查看期间置 null；刚离开查看（或换房编号回落）时同步到当前最新消息，避免旧消息闪出红点
  if (viewing && seen !== null) {
    setSeen(null);
  } else if (!viewing && (seen === null || latest < seen)) {
    setSeen(latest);
  }

  return !viewing && seen !== null && latest > seen;
}
