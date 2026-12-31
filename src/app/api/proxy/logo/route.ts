import { NextRequest, NextResponse } from 'next/server';

import { normalizeLiveLogoUrl } from '@/features/live/lib/liveLogoUrl';
import { getConfigForRead } from '@/lib/config';
import { createTimedAbortController } from '@/lib/downstream-sources/shared';
import { authorizeProxyRequest } from '@/lib/proxy-auth';
import {
  readArrayBufferLimited,
  ResponseSizeLimitError,
} from '@/lib/proxy-response-limits';
import { normalizeRuntimeParams } from '@/lib/runtime-params';
import { createSwrCache } from '@/lib/server-cache';
import { resourceLimitResponse } from '@/lib/server-resource-errors';
import {
  fetchWithUrlGuard,
  UrlValidationError,
  validateProxyUrlForRequest,
} from '@/lib/url-guard';

export const runtime = 'nodejs';

const MAX_LOGO_BYTES = 10 * 1024 * 1024;
const FAILURE_SECONDS = 120;
const failedLogos = createSwrCache<number>({
  name: 'failed-live-logos',
  maxSize: 512,
  freshMs: FAILURE_SECONDS * 1000,
  getTtl: (expiresAt) => ({ freshMs: expiresAt - Date.now() }),
  staleMs: 0,
});

function logoFailure(url: string, status?: number) {
  const maxAge =
    status === 403 || status === 404 || status === 410
      ? 2 * 60 * 60
      : FAILURE_SECONDS;
  failedLogos.set(url, Date.now() + maxAge * 1000);
  return failureResponse(maxAge);
}

function failureResponse(maxAge: number) {
  return NextResponse.json(
    { error: '台标暂时无法加载' },
    {
      status: 502,
      headers: { 'Cache-Control': `private, max-age=${maxAge}` },
    },
  );
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const imageUrl = searchParams.get('url');
  const source =
    searchParams.get('icetv-source') ||
    searchParams.get('moontv-source') ||
    searchParams.get('source');

  if (!imageUrl) {
    return NextResponse.json({ error: 'Missing image URL' }, { status: 400 });
  }

  const authFailure = await authorizeProxyRequest(request, 'logo', imageUrl);
  if (authFailure) {
    return authFailure;
  }

  const config = await getConfigForRead();
  const runtimeParams = normalizeRuntimeParams(config.SiteConfig);
  const timeoutMs = runtimeParams.ProxyRequestTimeoutSeconds * 1000;
  const abortState = createTimedAbortController(request.signal, timeoutMs);
  const signal = AbortSignal.any([request.signal, abortState.signal]);
  let logoUrl = normalizeLiveLogoUrl(imageUrl);
  try {
    const validation = await validateProxyUrlForRequest(logoUrl, {
      signal,
      timeoutMs,
    });
    if (!validation.ok) {
      return NextResponse.json({ error: 'Invalid URL' }, { status: 403 });
    }

    logoUrl = validation.url;
    const failure = failedLogos.peek(logoUrl);
    if (failure) {
      const remaining = Math.floor((failure.value - Date.now()) / 1000);
      return failureResponse(Math.max(0, remaining));
    }
    const liveSource = config.LiveConfig?.find((s: any) => s.key === source);
    const ua = liveSource?.ua || 'AptvPlayer/1.4.10';
    const imageResponse = await fetchWithUrlGuard(logoUrl, {
      useProxyPool: true,
      cache: 'no-cache',
      redirect: 'follow',
      credentials: 'same-origin',
      headers: {
        'User-Agent': ua,
      },
      skipInitialValidation: true,
      signal,
      timeoutMs,
    });
    abortState.cleanup();

    const contentType = imageResponse.headers.get('content-type');
    const imageData = imageResponse.ok
      ? await readArrayBufferLimited(imageResponse, MAX_LOGO_BYTES)
      : null;
    if (!imageData || !contentType?.toLowerCase().startsWith('image/')) {
      if (!imageResponse.ok) await imageResponse.body?.cancel().catch(() => {});
      console.warn('台标代理回源失败', {
        hostname: new URL(logoUrl).hostname,
        status: imageResponse.status,
        contentType,
        source,
      });
      return logoFailure(logoUrl, imageResponse.status);
    }
    failedLogos.invalidate(logoUrl);
    return new Response(bufferToArrayBuffer(imageData), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'private, max-age=86400',
      },
    });
  } catch (error) {
    const busy = resourceLimitResponse(error);
    if (busy) return busy;
    if (error instanceof UrlValidationError) {
      return NextResponse.json({ error: 'Invalid URL' }, { status: 403 });
    }
    if (error instanceof ResponseSizeLimitError) {
      return NextResponse.json({ error: '台标文件过大' }, { status: 413 });
    }

    if (request.signal.aborted) {
      return NextResponse.json({ error: '请求已取消' }, { status: 499 });
    }
    console.warn('台标代理回源失败', error);
    return logoFailure(logoUrl);
  } finally {
    abortState.cleanup();
  }
}

function bufferToArrayBuffer(buffer: ArrayBuffer | Buffer): ArrayBuffer {
  if (buffer instanceof ArrayBuffer) {
    return buffer;
  }
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
}
