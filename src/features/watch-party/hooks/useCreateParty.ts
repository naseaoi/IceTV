import { useCallback, useRef, useState } from 'react';

import { useParty } from '@/features/watch-party/hooks/party-context';
import { copyPartyInvite } from '@/features/watch-party/lib/copy-party-invite';
import type { PartyPlaybackInput } from '@/features/watch-party/types';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

export function useCreateParty(
  samplePlayback?: () => Omit<PartyPlaybackInput, 'seq'> | null,
) {
  const { session } = useParty();
  const creatingRef = useRef(false);
  const [creating, setCreating] = useState(false);

  const createParty = useCallback(async () => {
    if (creatingRef.current) return;
    const playback = samplePlayback?.() ?? null;
    if (!playback) {
      showToast('影片尚未就绪', 'info');
      return;
    }
    creatingRef.current = true;
    setCreating(true);
    try {
      await session.create(playback);
      // 浏览器拒绝时不提示，聊天面板内有复制入口
      if (await copyPartyInvite(session))
        showToast('邀请链接已复制', 'success');
    } catch (error) {
      showToast(getErrorMessage(error, '创建观影室失败'), 'error');
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }, [samplePlayback, session]);

  return { creating, createParty };
}
