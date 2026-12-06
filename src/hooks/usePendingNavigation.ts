'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useLayoutEffect, useRef, useTransition } from 'react';

export function usePendingNavigation() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // 同一批次内的连续调用读到的 pending 仍是旧值，用同步锁挡住；导航结束时释放
  const lockedRef = useRef(false);
  const pendingRef = useRef(pending);
  useLayoutEffect(() => {
    pendingRef.current = pending;
    if (!pending) lockedRef.current = false;
  }, [pending]);

  const navigate = useCallback(
    (href: string) => {
      if (lockedRef.current) return;
      lockedRef.current = true;
      startTransition(() => router.push(href));
      // 导航当帧完成时 pending 不会停留在 true，交给下一个任务释放
      window.setTimeout(() => {
        if (!pendingRef.current) lockedRef.current = false;
      }, 0);
    },
    [router],
  );

  return { pending, navigate };
}
