import { useEffect, useState } from 'react';

import { usePartyState } from '@/features/watch-party/hooks/party-context';

const RECONNECT_DELAY_MS = 2_000;

/** 房内连接断开超过片刻才算重连中，短暂抖动不打扰观看。 */
export function usePartyReconnecting(): boolean {
  const offline = usePartyState(
    (state) => state.status === 'joined' && !state.connected,
  );
  const [reconnecting, setReconnecting] = useState(false);
  useEffect(() => {
    if (!offline) return;
    const timer = setTimeout(() => setReconnecting(true), RECONNECT_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setReconnecting(false);
    };
  }, [offline]);
  return reconnecting;
}
