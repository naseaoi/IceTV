/** @jest-environment node */
import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import { getConfigForRead } from '@/lib/config';
import { fetchUpstream } from '@/lib/upstream-fetch.server';

import {
  fetchTmdbJson,
  getTmdbApiKey,
  getTmdbKeySource,
  validateTmdbApiKey,
} from './tmdb.server';

jest.mock('@/lib/config', () => ({ getConfigForRead: jest.fn() }));
jest.mock('@/lib/upstream-fetch.server', () => ({ fetchUpstream: jest.fn() }));
installStreamPolyfills();
const originalKey = process.env.TMDB_KEY;
afterEach(() => {
  if (originalKey === undefined) delete process.env.TMDB_KEY;
  else process.env.TMDB_KEY = originalKey;
  jest.clearAllMocks();
});

it('后台密钥优先，清空后回落环境；来源字段与有效值一致', async () => {
  process.env.TMDB_KEY = ' env-key ';
  jest
    .mocked(getConfigForRead)
    .mockResolvedValue({ SiteConfig: { TmdbApiKey: ' admin-key ' } } as never);
  expect(await getTmdbApiKey()).toBe('admin-key');
  expect(getTmdbKeySource({ TmdbApiKey: ' admin-key ' })).toBe('admin');
  jest
    .mocked(getConfigForRead)
    .mockResolvedValue({ SiteConfig: { TmdbApiKey: '' } } as never);
  expect(await getTmdbApiKey()).toBe('env-key');
  expect(getTmdbKeySource({})).toBe('env');
  delete process.env.TMDB_KEY;
  expect(getTmdbKeySource({})).toBe('none');
  expect(await getTmdbApiKey()).toBe('');
});

it.each(['v3-key', 'eyJ.jwt-token'])(
  '支持凭证 %s 且关闭缓存和重定向',
  async (key) => {
    jest.mocked(fetchUpstream).mockResolvedValue(new Response('{}'));
    await fetchTmdbJson('configuration', key);
    const [target, init] = jest.mocked(fetchUpstream).mock.calls[0];
    const url = new URL(target);
    expect(url.origin).toBe('https://api.themoviedb.org');
    expect(url.searchParams.get('api_key')).toBe(
      key.startsWith('eyJ') ? null : key,
    );
    expect(init?.headers).toEqual(
      key.startsWith('eyJ')
        ? { Accept: 'application/json', Authorization: `Bearer ${key}` }
        : { Accept: 'application/json' },
    );
    expect(init).toMatchObject({
      cache: 'no-store',
      redirect: 'error',
      timeoutMs: 5000,
    });
  },
);

it('只有明确的 401 拒绝密钥，网络错误与 5xx 允许保存', async () => {
  jest
    .mocked(fetchUpstream)
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockRejectedValueOnce(new Error('network'));
  expect(await validateTmdbApiKey('key')).toBe(false);
  expect(await validateTmdbApiKey('key')).toBe(true);
  expect(await validateTmdbApiKey('key')).toBe(true);
});
