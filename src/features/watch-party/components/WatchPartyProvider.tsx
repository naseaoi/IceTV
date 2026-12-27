'use client';

import { useSearchParams } from 'next/navigation';
import {
  Fragment,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { buildPlayPagePath } from '@/features/play/lib/playPageUrl';
import type { PartyJoinFailure } from '@/features/watch-party/components/PartyJoinErrorView';
import {
  type DetachReason,
  type PartyChatDraft,
  type PartyPageTarget,
  matchesPartyTarget,
  PartyContext,
} from '@/features/watch-party/hooks/party-context';
import { PARTY_CLOSED_MESSAGES } from '@/features/watch-party/lib/party-closed';
import {
  parsePartyCode,
  PARTY_PARAM,
  writePartyParam,
} from '@/features/watch-party/lib/party-link';
import { PartyProgressGuard } from '@/features/watch-party/lib/party-progress';
import {
  PartyError,
  PartySession,
} from '@/features/watch-party/lib/party-session';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

export type PartyPageEntry = { pathname: string; blockAd: boolean } | null;

type Mount = { key: number; entry: PartyPageEntry };

/**
 * 持有观影室会话并决定播放页的挂载目标。
 * 会话独立于播放页：房主换源时成员按新目标重新挂载，连接与聊天不中断。
 */
export function WatchPartyProvider({
  renderJoining,
  renderJoinError,
  children,
}: {
  renderJoining: () => ReactNode;
  renderJoinError: (
    failure: PartyJoinFailure,
    actions: {
      submitting: boolean;
      onWatchAlone: () => void;
      onSubmitPassword: (password: string) => void;
    },
  ) => ReactNode;
  children: (entry: PartyPageEntry) => ReactNode;
}) {
  const searchParams = useSearchParams();
  // 同一密码可在解除锁定后再次提交，用 attempt 区分每次提交
  const [joinTarget, setJoinTarget] = useState<{
    code: string;
    password?: string;
    attempt: number;
  } | null>(() => {
    const code = parsePartyCode(searchParams.get(PARTY_PARAM));
    return code ? { code, attempt: 0 } : null;
  });
  const [phase, setPhase] = useState<'joining' | 'ready'>(
    joinTarget ? 'joining' : 'ready',
  );
  const [joinError, setJoinError] = useState<PartyJoinFailure | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [mount, setMount] = useState<Mount>({ key: 0, entry: null });
  const detachedRef = useRef<DetachReason | null>(null);
  const pageTargetRef = useRef<PartyPageTarget | null>(null);
  const chatDraftRef = useRef<PartyChatDraft>({ roomId: '', text: '' });
  const followedKeyRef = useRef('');
  const cancelJoinRef = useRef<(() => void) | null>(null);

  const [session] = useState(
    () =>
      new PartySession((reason) => {
        writePartyParam(null);
        showToast(
          PARTY_CLOSED_MESSAGES[reason],
          reason === 'restarting' ? 'notice' : 'info',
          { key: 'watch-party' },
        );
      }),
  );

  const [progressGuard] = useState(() => new PartyProgressGuard());
  useEffect(() => () => progressGuard.dispose(), [progressGuard]);

  const remount = useCallback(() => {
    const playback = session.getState().playback;
    if (!playback) return;
    pageTargetRef.current = null;
    const pathname = buildPlayPagePath({
      source: playback.source,
      id: playback.videoId,
    });
    setMount((prev) => ({
      key: prev.key + 1,
      entry: { pathname, blockAd: playback.blockAd },
    }));
  }, [session]);

  // 不在卸载时主动离开：刷新与开发模式的重复挂载都会经过这里，服务端按断线宽限处理
  useEffect(() => {
    if (!joinTarget) return () => session.dispose();
    let active = true;
    // 推迟到下一个任务：重复挂载时只发一次加入，否则后到的请求会顶掉先建立的会话
    const timer = setTimeout(() => {
      session.join(joinTarget.code, joinTarget.password).then(
        () => {
          if (!active) return;
          setJoinError(null);
          setSubmitting(false);
          setPhase('ready');
        },
        (error: unknown) => {
          if (!active) return;
          setSubmitting(false);
          setJoinError({
            message: getErrorMessage(error, '暂时无法加入观影室'),
            code: error instanceof PartyError ? error.code : '',
          });
        },
      );
    });
    const cancel = () => {
      active = false;
      clearTimeout(timer);
    };
    cancelJoinRef.current = cancel;
    return () => {
      cancel();
      if (cancelJoinRef.current === cancel) cancelJoinRef.current = null;
      session.dispose();
    };
  }, [joinTarget, session]);

  useEffect(() => {
    let joinedRoom = '';
    const sync = () => {
      const { status, roomId, code, playback } = session.getState();
      const nextRoom = status === 'joined' ? roomId : '';
      if (joinedRoom !== nextRoom) {
        if (joinedRoom) progressGuard.leave();
        joinedRoom = nextRoom;
        detachedRef.current = null;
        followedKeyRef.current = '';
        chatDraftRef.current = { roomId: nextRoom, text: '' };
      }
      if (status !== 'joined' || !playback) {
        followedKeyRef.current = '';
        return;
      }
      const current = new URL(window.location.href).searchParams.get(
        PARTY_PARAM,
      );
      if (current !== code) writePartyParam(code);
      if (session.isHost()) {
        detachedRef.current = null;
        followedKeyRef.current = '';
        return;
      }
      const key = JSON.stringify([
        playback.source,
        playback.videoId,
        playback.blockAd,
      ]);
      // 只在房主目标变化时重新挂载；成员因源失效落到别的源时不反复重试
      if (key === followedKeyRef.current) return;
      followedKeyRef.current = key;
      if (
        detachedRef.current ||
        matchesPartyTarget(pageTargetRef.current, playback)
      )
        return;
      remount();
    };
    sync();
    return session.subscribe(sync);
  }, [progressGuard, remount, session]);

  const context = useMemo(
    () => ({
      session,
      progressGuard,
      detachedRef,
      pageTargetRef,
      remount,
      chatDraftRef,
    }),
    [progressGuard, remount, session],
  );

  const watchAlone = () => {
    cancelJoinRef.current?.();
    session.dispose();
    writePartyParam(null);
    setJoinTarget(null);
    setJoinError(null);
    setSubmitting(false);
    setPhase('ready');
  };

  const submitPassword = (value: string) => {
    if (submitting) return;
    setSubmitting(true);
    setJoinTarget((current) =>
      current
        ? { code: current.code, password: value, attempt: current.attempt + 1 }
        : null,
    );
  };

  return (
    <PartyContext.Provider value={context}>
      {joinError ? (
        renderJoinError(joinError, {
          submitting,
          onWatchAlone: watchAlone,
          onSubmitPassword: submitPassword,
        })
      ) : phase === 'joining' ? (
        renderJoining()
      ) : (
        <Fragment key={mount.key}>{children(mount.entry)}</Fragment>
      )}
    </PartyContext.Provider>
  );
}
