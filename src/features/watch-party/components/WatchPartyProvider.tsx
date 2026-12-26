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
  type PartyPageTarget,
  PartyContext,
} from '@/features/watch-party/hooks/party-context';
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
import type { PartyClosedReason } from '@/features/watch-party/types';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

const CLOSED_MESSAGES: Record<PartyClosedReason, string> = {
  ended: '观影室已关闭',
  kicked: '你已被移出观影室',
  replaced: '已在其他页面进入该观影室',
  disabled: '观影室功能已关闭',
  moderated: '观影室已被管理员关闭',
  unauthorized: '登录状态已失效，已退出观影室',
};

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
      onWatchAlone: () => void;
      onSubmitPassword: (password: string) => void;
    },
  ) => ReactNode;
  children: (entry: PartyPageEntry) => ReactNode;
}) {
  const searchParams = useSearchParams();
  const [initialCode] = useState(() =>
    parsePartyCode(searchParams.get(PARTY_PARAM)),
  );
  const [phase, setPhase] = useState<'joining' | 'ready'>(
    initialCode ? 'joining' : 'ready',
  );
  const [joinError, setJoinError] = useState<PartyJoinFailure | null>(null);
  const [password, setPassword] = useState<string>();
  // 同一密码可在解除锁定后再次提交
  const [attempt, setAttempt] = useState(0);
  const [mount, setMount] = useState<Mount>({ key: 0, entry: null });
  const pageTargetRef = useRef<PartyPageTarget | null>(null);
  const followedKeyRef = useRef('');

  const [session] = useState(
    () =>
      new PartySession((reason) => {
        writePartyParam(null);
        showToast(CLOSED_MESSAGES[reason], 'info', { key: 'watch-party' });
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
    if (!initialCode) return () => session.dispose();
    let active = true;
    setPhase('joining');
    // 推迟到下一个任务：重复挂载时只发一次加入，否则后到的请求会顶掉先建立的会话
    const timer = setTimeout(() => {
      session.join(initialCode, password).then(
        () => {
          if (active) setPhase('ready');
        },
        (error: unknown) => {
          if (active)
            setJoinError({
              message: getErrorMessage(error, '暂时无法加入观影室'),
              code: error instanceof PartyError ? error.code : '',
            });
        },
      );
    });
    return () => {
      active = false;
      clearTimeout(timer);
      session.dispose();
    };
  }, [initialCode, password, attempt, session]);

  useEffect(() => {
    const sync = () => {
      const { status, code, playback } = session.getState();
      if (status !== 'joined' || !playback) {
        followedKeyRef.current = '';
        return;
      }
      const current = new URL(window.location.href).searchParams.get(
        PARTY_PARAM,
      );
      if (current !== code) writePartyParam(code);
      if (session.isHost()) {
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
      const page = pageTargetRef.current;
      if (
        page?.source === playback.source &&
        page.id === playback.videoId &&
        page.blockAd === playback.blockAd
      )
        return;
      remount();
    };
    sync();
    return session.subscribe(sync);
  }, [remount, session]);

  const context = useMemo(
    () => ({ session, progressGuard, pageTargetRef, remount }),
    [progressGuard, remount, session],
  );

  const watchAlone = () => {
    writePartyParam(null);
    setJoinError(null);
    setPhase('ready');
  };

  const submitPassword = (value: string) => {
    setJoinError(null);
    setPassword(value);
    setAttempt((current) => current + 1);
  };

  return (
    <PartyContext.Provider value={context}>
      {joinError ? (
        renderJoinError(joinError, {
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
