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

  const createParty = useCallback(async (): Promise<boolean> => {
    if (creatingRef.current) return false;
    const playback = samplePlayback?.() ?? null;
    if (!playback) {
      showToast('影片尚未就绪', 'info');
      return false;
    }
    creatingRef.current = true;
    setCreating(true);
    try {
      await session.create(playback);
      // 剪贴板授权可能长时间无人应答，不计入创建过程；浏览器拒绝时不提示，聊天面板内有复制入口
      void copyPartyInvite(session).then((copied) => {
        if (copied) showToast('邀请链接已复制', 'success');
      });
      return true;
    } catch (error) {
      showToast(getErrorMessage(error, '创建观影室失败'), 'error');
      return false;
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }, [samplePlayback, session]);

  return { creating, createParty };
}
