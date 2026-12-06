'use client';

import { useEffect, useState } from 'react';

import type { DoubanSubject } from '@/lib/douban-subject';

// undefined 表示加载中，null 表示无信息或获取失败；doubanId <= 0 时不请求
export function useDoubanSubject(
  doubanId: number,
): DoubanSubject | null | undefined {
  const [result, setResult] = useState<{
    id: number;
    subject: DoubanSubject | null;
  } | null>(null);

  useEffect(() => {
    if (doubanId <= 0) return;
    let cancelled = false;
    fetch(`/api/douban/subject?id=${doubanId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { subject?: DoubanSubject | null } | null) => {
        if (cancelled) return;
        setResult({ id: doubanId, subject: data?.subject ?? null });
      })
      .catch(() => {
        if (!cancelled) setResult({ id: doubanId, subject: null });
      });
    return () => {
      cancelled = true;
    };
  }, [doubanId]);

  if (doubanId <= 0) return null;
  return result?.id === doubanId ? result.subject : undefined;
}
