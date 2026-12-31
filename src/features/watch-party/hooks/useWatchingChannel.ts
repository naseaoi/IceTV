'use client';

import { useEffect, useRef } from 'react';

import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import type {
  PartyInviteOffer,
  PartyWatchingEvents,
} from '@/features/watch-party/types';

const RECONNECT_DELAYS_MS = [10_000, 30_000, 60_000];

/** 播放页可见期间订阅 /api/watch-party/watching，实时接收在看人数与观影室邀请。 */
export function useWatchingChannel({
  enabled,
  title,
  year,
  source,
  accept,
  mutedHosts,
  onViewers,
  onInvite,
}: {
  enabled: boolean;
  title: string;
  year: string;
  source: string;
  accept: boolean;
  mutedHosts: string[];
  onViewers: (viewerCount: number) => void;
  onInvite: (offer: PartyInviteOffer) => void;
}): void {
  const watchPartyEnabled = useRuntimeConfig().ENABLE_WATCH_PARTY;
  const onViewersRef = useRef(onViewers);
  onViewersRef.current = onViewers;
  const onInviteRef = useRef(onInvite);
  onInviteRef.current = onInvite;

  const normalizedTitle = title.trim();
  const normalizedSource = source.trim();
  const canConnect =
    watchPartyEnabled &&
    enabled &&
    normalizedTitle.length > 0 &&
    normalizedSource.length > 0;

  const params = new URLSearchParams({
    title: normalizedTitle,
    year: year.trim(),
    source: normalizedSource,
  });
  if (accept) {
    params.set('accept', '1');
    for (const hostId of mutedHosts) {
      if (hostId) params.append('muted', hostId);
    }
  }
  const url = `/api/watch-party/watching?${params}`;

  useEffect(() => {
    if (!canConnect) return;

    let stream: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryAttempts = 0;
    let disposed = false;

    const clearRetry = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const closeStream = () => {
      clearRetry();
      if (stream) {
        stream.close();
        stream = null;
      }
    };

    const scheduleRetry = () => {
      if (
        disposed ||
        document.visibilityState !== 'visible' ||
        retryTimer !== null
      )
        return;
      const delay =
        RECONNECT_DELAYS_MS[
          Math.min(retryAttempts, RECONNECT_DELAYS_MS.length - 1)
        ];
      retryAttempts += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!disposed && document.visibilityState === 'visible') openStream();
      }, delay);
    };

    const openStream = () => {
      if (disposed || document.visibilityState !== 'visible') return;
      closeStream();
      const next = new EventSource(url);
      stream = next;

      const on = <K extends keyof PartyWatchingEvents>(
        name: K,
        handler: (data: PartyWatchingEvents[K]) => void,
      ) => {
        next.addEventListener(name, (event) => {
          if (stream !== next || disposed) return;
          retryAttempts = 0;
          handler(JSON.parse((event as MessageEvent<string>).data));
        });
      };

      on('viewers', ({ viewerCount }) => onViewersRef.current(viewerCount));
      on('invite', (offer) => onInviteRef.current(offer));

      next.onerror = () => {
        if (stream !== next || disposed) return;
        // 普通断线由浏览器自动重连；CLOSED 说明服务端拒绝了连接，退避重试
        if (next.readyState === EventSource.CLOSED) {
          next.close();
          stream = null;
          scheduleRetry();
        }
      };
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') openStream();
      else closeStream();
    };

    if (document.visibilityState === 'visible') openStream();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      closeStream();
    };
  }, [canConnect, url]);
}
