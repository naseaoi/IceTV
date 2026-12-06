/** @jest-environment node */
import type { NextRequest } from 'next/server';

import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import { shouldHandleTmdbImageCache } from '@/lib/sw-cache-rules';
import {
  buildTmdbImageUrl,
  isValidTmdbImagePath,
  TMDB_IMAGE_SIZES,
} from '@/lib/tmdb-image';
import { fetchUpstream } from '@/lib/upstream-fetch.server';

jest.mock('@/lib/upstream-fetch.server', () => ({ fetchUpstream: jest.fn() }));
installStreamPolyfills();

function request() {
  return { signal: new AbortController().signal } as NextRequest;
}
async function get(size: string, file: string, head = false) {
  const { GET, HEAD } = require('./route');
  return (head ? HEAD : GET)(request(), {
    params: Promise.resolve({ size, file }),
  });
}
beforeEach(() => jest.clearAllMocks());

it.each(TMDB_IMAGE_SIZES)(
  '允许游客读取白名单尺寸 %s，固定图床并返回公共缓存',
  async (size) => {
    jest
      .mocked(fetchUpstream)
      .mockResolvedValue(
        new Response('image', { headers: { 'Content-Type': 'image/jpeg' } }),
      );
    const response = await get(size, 'abc_123-x.jpg');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('image');
    expect(response.headers.get('cache-control')).toContain('public');
    expect(response.headers.get('cdn-cache-control')).toContain('s-maxage');
    expect(fetchUpstream).toHaveBeenCalledWith(
      `https://image.tmdb.org/t/p/${size}/abc_123-x.jpg`,
      expect.objectContaining({ redirect: 'error' }),
    );
    const path = buildTmdbImageUrl('/abc_123-x.jpg', size);
    expect(path).toBe(`/api/tmdb-image/${size}/abc_123-x.jpg`);
    expect(shouldHandleTmdbImageCache({ pathname: path })).toBe(true);
  },
);
it.each([
  ['original', 'abc.jpg'],
  ['w200', 'abc.jpg'],
  ['w1280', '../abc.jpg'],
  ['w1280', 'abc.svg'],
  ['w1280', 'abc.jpg?x=1'],
  ['w1280', '%2fabc.jpg'],
  ['w1280', 'abc.jpg\n'],
  ['w1280', 'https://evil.example/a.jpg'],
])('拒绝尺寸或路径 %s/%s 且不回源', async (size, file) => {
  expect((await get(size, file)).status).toBe(400);
  expect(fetchUpstream).not.toHaveBeenCalled();
  expect(
    shouldHandleTmdbImageCache({ pathname: `/api/tmdb-image/${size}/${file}` }),
  ).toBe(false);
});
it('图片路径严格限制扩展名与前导斜杠', () => {
  expect(isValidTmdbImagePath('/a.webp')).toBe(true);
  expect(isValidTmdbImagePath('/a.png')).toBe(true);
  expect(isValidTmdbImagePath('/a.jpg\n')).toBe(false);
  expect(buildTmdbImageUrl('a.jpg', 'w780')).toBe('');
});
it('拒绝 HTML 与超大图片，取消响应体', async () => {
  const html = new Response('error', {
    headers: { 'Content-Type': 'text/html' },
  });
  const cancel = jest.spyOn(html.body!, 'cancel');
  jest
    .mocked(fetchUpstream)
    .mockResolvedValueOnce(html)
    .mockResolvedValueOnce(
      new Response('image', {
        headers: {
          'Content-Type': 'image/png',
          'Content-Length': String(9 * 1024 * 1024),
        },
      }),
    );
  expect((await get('w780', 'a.png')).status).toBe(502);
  expect(cancel).toHaveBeenCalled();
  expect((await get('w780', 'a.png')).status).toBe(413);
});
it('正文流即使缺少长度头也限制字节', async () => {
  jest.mocked(fetchUpstream).mockResolvedValue(
    new Response(new Uint8Array(8 * 1024 * 1024 + 1), {
      headers: { 'Content-Type': 'image/jpeg' },
    }),
  );
  const response = await get('w1280', 'large.jpg');
  await expect(response.arrayBuffer()).rejects.toThrow(
    'Response body too large',
  );
});
it('HEAD 不传输正文，失败响应没有公共长缓存', async () => {
  jest
    .mocked(fetchUpstream)
    .mockResolvedValueOnce(
      new Response(null, { headers: { 'Content-Type': 'image/jpeg' } }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect(await (await get('w780', 'a.jpg', true)).text()).toBe('');
  const missing = await get('w780', 'missing.jpg');
  expect(missing.status).toBe(404);
  expect(missing.headers.get('cache-control')).toBeNull();
});
