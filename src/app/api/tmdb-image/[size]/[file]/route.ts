import { NextRequest, NextResponse } from 'next/server';

import {
  assertContentLength,
  createLimitedReadableStream,
  ResponseSizeLimitError,
} from '@/lib/proxy-response-limits';
import { resourceLimitResponse } from '@/lib/server-resource-errors';
import { isValidTmdbImagePath, isValidTmdbImageSize } from '@/lib/tmdb-image';
import { fetchUpstream } from '@/lib/upstream-fetch.server';

export const runtime = 'nodejs';
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
type Context = { params: Promise<{ size: string; file: string }> };

async function handleImage(
  request: NextRequest,
  context: Context,
  method: 'GET' | 'HEAD',
) {
  const { size, file } = await context.params;
  if (!isValidTmdbImageSize(size) || !isValidTmdbImagePath(`/${file}`)) {
    return NextResponse.json({ error: 'TMDB 图片地址无效' }, { status: 400 });
  }
  try {
    const response = await fetchUpstream(
      `https://image.tmdb.org/t/p/${size}/${file}`,
      {
        method,
        headers: { Accept: 'image/jpeg,image/png,image/webp' },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
        timeoutMs: 10000,
        redirect: 'error',
        cache: 'no-store',
      },
    );
    if (!response.ok) {
      return NextResponse.json(
        { error: 'TMDB 图片加载失败' },
        { status: response.status === 404 ? 404 : 502 },
      );
    }
    const contentType = response.headers
      .get('content-type')
      ?.split(';')[0]
      .trim()
      .toLowerCase();
    if (
      !contentType ||
      !['image/jpeg', 'image/png', 'image/webp'].includes(contentType) ||
      (method === 'GET' && !response.body)
    ) {
      await response.body?.cancel();
      return NextResponse.json({ error: 'TMDB 图片响应无效' }, { status: 502 });
    }
    try {
      assertContentLength(response.headers, MAX_IMAGE_BYTES);
    } catch (error) {
      await response.body?.cancel();
      throw error;
    }
    const headers = new Headers({
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control':
        'public, max-age=2592000, s-maxage=2592000, stale-while-revalidate=86400',
      'CDN-Cache-Control': 'public, s-maxage=15720000',
      'Vercel-CDN-Cache-Control': 'public, s-maxage=15720000',
    });
    for (const name of ['etag', 'last-modified']) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (method === 'HEAD') {
      await response.body?.cancel();
      return new Response(null, { headers });
    }
    return new Response(
      createLimitedReadableStream(response.body, MAX_IMAGE_BYTES),
      { headers },
    );
  } catch (error) {
    if (request.signal.aborted)
      return NextResponse.json({ error: '请求已取消' }, { status: 499 });
    const busy = resourceLimitResponse(error);
    if (busy) return busy;
    return NextResponse.json(
      { error: 'TMDB 图片加载失败' },
      { status: error instanceof ResponseSizeLimitError ? 413 : 502 },
    );
  }
}

export async function GET(request: NextRequest, context: Context) {
  return handleImage(request, context, 'GET');
}

export async function HEAD(request: NextRequest, context: Context) {
  return handleImage(request, context, 'HEAD');
}
