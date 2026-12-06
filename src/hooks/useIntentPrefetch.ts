'use client';

import { useRouter } from 'next/navigation';
import { useCallback } from 'react';

export function useIntentPrefetch() {
  const router = useRouter();

  return useCallback(
    (href: string) => {
      if (!href) {
        return;
      }

      // 由 Next 复用有效缓存，让过期后的再次意图仍能重新预取。
      router.prefetch(href);
    },
    [router],
  );
}
