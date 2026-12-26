import { useCallback, useEffect, useRef, useState } from 'react';

import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import {
  useParty,
  usePartyState,
} from '@/features/watch-party/hooks/party-context';
import type { PartyOwnPosition } from '@/features/watch-party/hooks/usePartyPlayback';
import type { PartyInviteOffer } from '@/features/watch-party/types';
import {
  readPartyInviteEnabled,
  writePartyInviteEnabled,
} from '@/lib/local-preferences';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

const INVITE_VISIBLE_MS = 60_000;
// 误点一次忽略仍可再收到；连续忽略同一房主两次才静默一段时间
const IGNORE_LIMIT = 2;
const IGNORE_MUTE_MS = 30 * 60_000;
const ignoredHosts = new Map<string, { count: number; at: number }>();

function pruneIgnoredHosts() {
  for (const [id, { at }] of ignoredHosts)
    if (Date.now() - at >= IGNORE_MUTE_MS) ignoredHosts.delete(id);
}

// 随上报交给服务端过滤，静默的房主才不会占用本人的邀请间隔
function readMutedHosts(): string[] {
  pruneIgnoredHosts();
  return [...ignoredHosts]
    .filter(([, { count }]) => count >= IGNORE_LIMIT)
    .map(([id]) => id);
}

/** 收到的在看邀请。邀请针对当前作品，换作品、进房或超时即撤下。 */
export function usePartyInvite({
  workKey,
  sampleOwnPosition,
  saveProgress,
}: {
  workKey: string;
  sampleOwnPosition: () => PartyOwnPosition | null;
  // 房主换源会重新挂载播放页，进房前须先把当前位置写入个人记录
  saveProgress: () => Promise<void>;
}) {
  const enabled = useRuntimeConfig().ENABLE_WATCH_PARTY;
  const { session } = useParty();
  const idle = usePartyState((state) => state.status === 'idle');
  const [offer, setOffer] = useState<
    (PartyInviteOffer & { own: PartyOwnPosition | null }) | null
  >(null);
  const [joining, setJoining] = useState(false);
  const saveProgressRef = useRef(saveProgress);
  saveProgressRef.current = saveProgress;

  const acceptsInvite = useCallback(
    () =>
      enabled &&
      readPartyInviteEnabled() &&
      session.getState().status === 'idle',
    [enabled, session],
  );
  const receive = useCallback(
    (next: PartyInviteOffer) => {
      if (acceptsInvite()) setOffer({ ...next, own: sampleOwnPosition() });
    },
    [acceptsInvite, sampleOwnPosition],
  );
  // 换作品或离开页面后，仍在保存进度的接受操作作废
  const generationRef = useRef(0);
  const dismiss = useCallback(() => setOffer(null), []);

  useEffect(() => {
    if (!offer || joining) return;
    const timer = setTimeout(dismiss, INVITE_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [dismiss, joining, offer]);
  useEffect(
    () => () => {
      generationRef.current += 1;
      dismiss();
    },
    [dismiss, workKey],
  );

  const accept = useCallback(async () => {
    if (!offer) return;
    const generation = generationRef.current;
    ignoredHosts.delete(offer.host.id);
    setJoining(true);
    try {
      await saveProgressRef.current();
      if (generation !== generationRef.current) return;
      await session.join(offer.code);
    } catch (error) {
      showToast(getErrorMessage(error, '暂时无法加入观影室'), 'error');
    } finally {
      setJoining(false);
      setOffer(null);
    }
  }, [offer, session]);

  const ignore = useCallback(() => {
    if (!offer) return;
    const { id } = offer.host;
    pruneIgnoredHosts();
    ignoredHosts.set(id, {
      count: (ignoredHosts.get(id)?.count ?? 0) + 1,
      at: Date.now(),
    });
    setOffer(null);
  }, [offer]);

  const optOut = useCallback(() => {
    setOffer(null);
    showToast(
      writePartyInviteEnabled(false)
        ? '已关闭观影室邀请，可在本地设置中重新开启'
        : '设置保存失败，请检查浏览器存储权限',
      'info',
    );
  }, []);

  return {
    // 加入过程中保留卡片以显示进度
    offer: idle || joining ? offer : null,
    joining,
    acceptsInvite,
    readMutedHosts,
    receive,
    accept,
    ignore,
    optOut,
  };
}
