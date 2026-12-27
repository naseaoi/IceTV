import type Artplayer from 'artplayer';
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import {
  useParty,
  usePartyState,
} from '@/features/watch-party/hooks/party-context';
import type { PartyOwnPosition } from '@/features/watch-party/hooks/usePartyPlayback';
import type { PartyInviteOffer } from '@/features/watch-party/types';
import { toDisplayText } from '@/lib/display-text';
import {
  PARTY_INVITE_CHANGE_EVENT,
  PARTY_INVITE_STORAGE_KEY,
  readPartyInviteEnabled,
  writePartyInviteEnabled,
} from '@/lib/local-preferences';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

const INVITE_VISIBLE_MS = 60_000;
const INVITE_MAX_AGE_MS = 3 * 60_000;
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
  artPlayerRef,
}: {
  workKey: string;
  sampleOwnPosition: () => PartyOwnPosition | null;
  // 房主换源会重新挂载播放页，进房前须先把当前位置写入个人记录
  saveProgress: () => Promise<void>;
  artPlayerRef?: RefObject<Artplayer | null>;
}) {
  const enabled = useRuntimeConfig().ENABLE_WATCH_PARTY;
  const { session } = useParty();
  const idle = usePartyState((state) => state.status === 'idle');
  const [offer, setOffer] = useState<
    (PartyInviteOffer & { own: PartyOwnPosition | null }) | null
  >(null);
  const [joining, setJoining] = useState(false);
  const [inviteEnabled, setInviteEnabled] = useState(readPartyInviteEnabled);
  const [mutedHosts, setMutedHosts] = useState(readMutedHosts);
  const offerReceivedAtRef = useRef(0);
  const saveProgressRef = useRef(saveProgress);
  saveProgressRef.current = saveProgress;

  useEffect(() => {
    const sync = () => setInviteEnabled(readPartyInviteEnabled());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === PARTY_INVITE_STORAGE_KEY) sync();
    };
    window.addEventListener(PARTY_INVITE_CHANGE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(PARTY_INVITE_CHANGE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // 静默到期后更新名单，订阅据此重连
  useEffect(() => {
    const expiries = mutedHosts.map(
      (id) => (ignoredHosts.get(id)?.at ?? 0) + IGNORE_MUTE_MS,
    );
    if (!expiries.length) return;
    const timer = setTimeout(
      () => setMutedHosts(readMutedHosts()),
      Math.max(0, Math.min(...expiries) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [mutedHosts]);

  const acceptsInvite = useCallback(
    () =>
      enabled &&
      readPartyInviteEnabled() &&
      session.getState().status === 'idle',
    [enabled, session],
  );
  const receive = useCallback(
    (next: PartyInviteOffer) => {
      if (!acceptsInvite()) return;
      offerReceivedAtRef.current = Date.now();
      setOffer({ ...next, own: sampleOwnPosition() });
    },
    [acceptsInvite, sampleOwnPosition],
  );
  // 换作品或离开页面后，仍在保存进度的接受操作作废
  const generationRef = useRef(0);
  const dismiss = useCallback(() => setOffer(null), []);

  useEffect(() => {
    if (!offer || joining) return;
    const receivedAt = offerReceivedAtRef.current;
    let remainingMs = INVITE_VISIBLE_MS;
    let visibleSince: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const startTimer = () => {
      clearTimer();
      if (Date.now() - receivedAt >= INVITE_MAX_AGE_MS || remainingMs <= 0) {
        dismiss();
        return;
      }
      visibleSince = Date.now();
      timer = setTimeout(dismiss, remainingMs);
    };

    const pauseTimer = () => {
      if (visibleSince !== null) {
        remainingMs = Math.max(0, remainingMs - (Date.now() - visibleSince));
        visibleSince = null;
      }
      clearTimer();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') startTimer();
      else pauseTimer();
    };

    if (document.visibilityState === 'visible') startTimer();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      clearTimer();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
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
    setMutedHosts(readMutedHosts());
    setJoining(true);
    try {
      await saveProgressRef.current();
      if (generation !== generationRef.current) return;
      await session.join(offer.code);
    } catch (error) {
      const message = getErrorMessage(error, '暂时无法加入观影室');
      const player = artPlayerRef?.current;
      if (player?.fullscreen) {
        player.notice.show = toDisplayText(message);
      } else {
        showToast(message, 'error');
      }
    } finally {
      setJoining(false);
      setOffer(null);
    }
  }, [artPlayerRef, offer, session]);

  const ignore = useCallback(() => {
    if (!offer) return;
    const { id } = offer.host;
    pruneIgnoredHosts();
    ignoredHosts.set(id, {
      count: (ignoredHosts.get(id)?.count ?? 0) + 1,
      at: Date.now(),
    });
    setMutedHosts(readMutedHosts());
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
    inviteEnabled,
    mutedHosts,
    acceptsInvite,
    readMutedHosts,
    receive,
    accept,
    ignore,
    optOut,
  };
}
