import 'server-only';

import { getConfigForRead } from '@/lib/config';
import { readJsonLimited } from '@/lib/proxy-response-limits';
import { fetchUpstream } from '@/lib/upstream-fetch.server';
import type { AdminConfig } from '@/types/admin';

export function getTmdbKeySource(
  site: Pick<AdminConfig['SiteConfig'], 'TmdbApiKey'>,
): 'admin' | 'env' | 'none' {
  if (site.TmdbApiKey?.trim()) return 'admin';
  return process.env.TMDB_KEY?.trim() ? 'env' : 'none';
}

export async function getTmdbApiKey(): Promise<string> {
  const config = await getConfigForRead();
  return (
    config.SiteConfig.TmdbApiKey?.trim() || process.env.TMDB_KEY?.trim() || ''
  );
}

class TmdbRequestError extends Error {
  constructor(readonly status: number) {
    // 不携带查询参数，v3 密钥位于 URL 中。
    super(`TMDB request failed (${status})`);
  }
}

export async function fetchTmdbJson(
  path: string,
  key: string,
  params: Record<string, string> = {},
): Promise<unknown> {
  const url = new URL(`https://api.themoviedb.org/3/${path}`);
  for (const [name, value] of Object.entries(params))
    url.searchParams.set(name, value);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  else url.searchParams.set('api_key', key);

  // 覆盖响应头与正文；共享加载独立于首页消费者的短等待预算。
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchUpstream(url.toString(), {
      headers,
      signal: controller.signal,
      timeoutMs: 5000,
      cache: 'no-store',
      redirect: 'error',
    });
    if (!response.ok) throw new TmdbRequestError(response.status);
    return await readJsonLimited(response, 2 * 1024 * 1024);
  } finally {
    clearTimeout(timer);
  }
}

// 只有上游明确拒绝凭证才阻止保存，临时网络故障留给后续正常请求重试。
export async function validateTmdbApiKey(key: string): Promise<boolean> {
  try {
    await fetchTmdbJson('configuration', key);
    return true;
  } catch (error) {
    return !(error instanceof TmdbRequestError && error.status === 401);
  }
}
