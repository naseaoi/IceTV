import { NextRequest, NextResponse } from 'next/server';
import * as zlib from 'node:zlib';

import {
  getProxySourceKey,
  resolveProxyUserAgent,
} from '@/app/api/proxy/utils';
import { withSourceProbeBudget } from '@/features/play/lib/sourceProbeGuard.server';
import { resolveVodSegmentProxyTimeoutMs } from '@/features/play/lib/vodSourcePlaybackPolicy';
import type { ActiveUserInfo } from '@/lib/api-auth';
import { getOptionalActiveUser } from '@/lib/api-auth';
import { getClientIp } from '@/lib/client-ip';
import { getConfigForRead } from '@/lib/config';
import { createTimedAbortController } from '@/lib/downstream-sources/shared';
import {
  isServerRelayPaused,
  serverRelayPausedResponse,
} from '@/lib/host-traffic.server';
import {
  fetchStreamThroughProxy,
  getProxyUrlForTarget,
} from '@/lib/http-proxy-json';
import { canUserWatchLive } from '@/lib/live-access.server';
import { resolveProxyAuthorization } from '@/lib/proxy-auth';
import {
  classifyProxyFailure,
  createProxyFailureDiagnostic,
  logProxyFailure,
  ProxyRouteError,
  toProxyFailurePayload,
} from '@/lib/proxy-diagnostics';
import {
  assertContentLength,
  createLimitedReadableStream,
} from '@/lib/proxy-response-limits';
import { normalizeRuntimeParams } from '@/lib/runtime-params';
import { requireServerProxyQuota } from '@/lib/server-proxy-guard';
import { resourceLimitResponse } from '@/lib/server-resource-errors';
import { recordSourceProxyFailure } from '@/lib/source-proxy-failures.server';
import {
  fetchWithUrlGuard,
  UrlValidationError,
  validateProxyUrlForRequest,
} from '@/lib/url-guard';

export const runtime = 'nodejs';

const MAX_SEGMENT_BYTES = 256 * 1024 * 1024;

function boundSegmentRange(range: string): string | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : null;
  const end = match[2] ? Number(match[2]) : null;
  if (
    (start !== null && !Number.isSafeInteger(start)) ||
    (end !== null && !Number.isSafeInteger(end))
  )
    return null;
  if (start === null) {
    return end && end > 0 ? `bytes=-${Math.min(end, MAX_SEGMENT_BYTES)}` : null;
  }
  if (end !== null && end < start) return null;
  // 原生 MP4 会请求 bytes=0-；截成合法的部分响应，浏览器会继续请求后续范围。
  const boundedEnd = Math.min(
    end ?? Number.MAX_SAFE_INTEGER,
    start + MAX_SEGMENT_BYTES - 1,
    Number.MAX_SAFE_INTEGER,
  );
  return `bytes=${start}-${boundedEnd}`;
}

export async function GET(request: NextRequest) {
  return withSourceProbeBudget(request, handleGet);
}

async function handleGet(request: NextRequest, auth?: ActiveUserInfo) {
  const startedAt = Date.now();
  const { searchParams } = new URL(request.url);
  const url = searchParams.get('url');
  const source = getProxySourceKey(searchParams);
  const isLiveStream = searchParams.get('icetv-live') === '1';
  const proxyMode = 'server-proxy';
  const userAction = searchParams.get('icetv-switch');
  const userInitiated = searchParams.get('icetv-user-switch') === '1';
  const range = request.headers.get('range');
  if (!url) {
    const diagnostic = createProxyFailureDiagnostic({
      route: 'segment',
      source,
      stage: 'request',
      reason: 'missing-url',
      elapsedMs: Date.now() - startedAt,
      proxyMode,
      isLive: isLiveStream,
      userAction,
      userInitiated,
    });
    logProxyFailure(diagnostic);
    return NextResponse.json(toProxyFailurePayload(diagnostic), {
      status: diagnostic.status,
    });
  }

  const authorization = await resolveProxyAuthorization(
    request,
    'segment',
    url,
    auth,
  );
  if (!authorization.authorized) {
    const diagnostic = createProxyFailureDiagnostic({
      route: 'segment',
      source,
      targetUrl: url,
      stage: 'auth',
      reason: 'auth-failed',
      status: authorization.response.status || 403,
      elapsedMs: Date.now() - startedAt,
      proxyMode,
      isLive: isLiveStream,
      range,
      userAction,
      userInitiated,
    });
    logProxyFailure(diagnostic);
    return NextResponse.json(toProxyFailurePayload(diagnostic), {
      status: diagnostic.status,
    });
  }

  const upstreamRange = range === null ? null : boundSegmentRange(range);
  if (range !== null && upstreamRange === null) {
    return NextResponse.json(
      { error: '仅支持有效的单段字节范围' },
      { status: 416 },
    );
  }

  const config = await getConfigForRead();
  if (await isServerRelayPaused(config)) return serverRelayPausedResponse();

  const quotaFailure = await requireServerProxyQuota(
    'vod-segment',
    request,
    authorization.via === 'session' ? authorization.username : undefined,
  );
  if (quotaFailure) return quotaFailure;

  const resourceContext = {
    kind: isLiveStream ? ('live' as const) : ('vod' as const),
    identity:
      authorization.via === 'session'
        ? `user:${authorization.username}`
        : `ip:${getClientIp(request)}`,
  };

  if (isLiveStream) {
    if (config.SiteConfig.EnableLiveEntry !== true) {
      return NextResponse.json({ error: '直播未开启' }, { status: 404 });
    }
    const username =
      authorization.via === 'session'
        ? authorization.username
        : config.SiteConfig.LiveAccess === 'groups'
          ? (await getOptionalActiveUser(request))?.username
          : undefined;
    if (!(await canUserWatchLive(username, config))) {
      return NextResponse.json({ error: '没有直播权限' }, { status: 403 });
    }
  }

  const siteConfig = config.SiteConfig;
  const runtimeParams = normalizeRuntimeParams(siteConfig);
  const timeoutMs = resolveVodSegmentProxyTimeoutMs(
    source,
    runtimeParams.ProxyRequestTimeoutSeconds * 1000,
  );
  const abortState = createTimedAbortController(request.signal, timeoutMs);
  const signal = AbortSignal.any([request.signal, abortState.signal]);
  let pendingBody: ReadableStream<Uint8Array> | null = null;
  try {
    const validation = await validateProxyUrlForRequest(url, {
      signal,
      timeoutMs,
    });
    if (!validation.ok) {
      const diagnostic = createProxyFailureDiagnostic({
        route: 'segment',
        source,
        targetUrl: url,
        stage: 'validation',
        reason: 'invalid-url',
        status: 403,
        message: 'Invalid URL',
        // 只进服务端日志，区分 DNS 解析失败与解析到内网等被拦截地址
        error: new UrlValidationError(validation.reason),
        elapsedMs: Date.now() - startedAt,
        proxyMode,
        isLive: isLiveStream,
        range,
        userAction,
        userInitiated,
      });
      logProxyFailure(diagnostic);
      return NextResponse.json(toProxyFailurePayload(diagnostic), {
        status: diagnostic.status,
      });
    }

    const ua = await resolveProxyUserAgent(source, config);
    signal.throwIfAborted();
    const headers: Record<string, string> = {
      'User-Agent': ua,
      'Accept-Encoding': 'identity',
    };
    if (upstreamRange) {
      headers.Range = upstreamRange;
    }

    if (isLiveStream) {
      const proxyUrl = getProxyUrlForTarget(new URL(validation.url));
      if (proxyUrl) {
        try {
          const response = await fetchStreamThroughProxy(
            new URL(validation.url),
            proxyUrl,
            {
              timeoutMs,
              userAgent: ua,
              maxBytes: MAX_SEGMENT_BYTES,
              accept: '*/*',
              headers,
              resourceContext,
              signal,
            },
          );
          abortState.cleanup();
          pendingBody = response.body;
          assertContentLength(response.headers, MAX_SEGMENT_BYTES);
          assertSegmentContentType(response.headers, {
            route: 'segment',
            source,
            targetUrl: validation.url,
            proxyUrl,
            stage: 'response',
            reason: 'content-type',
            upstreamStatus: response.status,
            status: 502,
            elapsedMs: Date.now() - startedAt,
            proxyMode: 'env-proxy',
            isLive: isLiveStream,
            range,
            userAction,
            userInitiated,
          });

          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: buildSegmentResponseHeaders(response.headers, true),
          });
        } catch (error) {
          await pendingBody?.cancel().catch(() => {});
          pendingBody = null;
          signal.throwIfAborted();
          const busy = resourceLimitResponse(error);
          if (busy) return busy;
          logProxyFailure(
            classifyProxyFailure(error, {
              route: 'segment',
              source,
              targetUrl: validation.url,
              proxyUrl,
              stage: 'proxy',
              reason: 'proxy-response',
              status: 502,
              elapsedMs: Date.now() - startedAt,
              proxyMode: 'env-proxy',
              isLive: isLiveStream,
              range,
              userAction,
              userInitiated,
            }),
          );
        }
      }
    }

    const response = await fetchWithUrlGuard(validation.url, {
      headers,
      skipInitialValidation: true,
      timeoutMs,
      proxyPoolStickyKey: isLiveStream
        ? undefined
        : authorization.proxyPoolStickyKey,
      useProxyPool:
        !isLiveStream && siteConfig.UpstreamProxyPoolSegments === true,
      resourceContext,
      signal,
    });
    abortState.cleanup();
    pendingBody = response.body;
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const diagnostic = createProxyFailureDiagnostic({
        route: 'segment',
        source,
        targetUrl: response.url || validation.url,
        stage: 'upstream',
        reason: 'upstream-http',
        upstreamStatus: response.status,
        status: response.status,
        message: `Upstream segment returned HTTP ${response.status}`,
        elapsedMs: Date.now() - startedAt,
        proxyMode,
        isLive: isLiveStream,
        range,
        userAction,
        userInitiated,
      });
      logProxyFailure(diagnostic);
      recordSourceProxyFailure(diagnostic);
      return NextResponse.json(toProxyFailurePayload(diagnostic), {
        status: diagnostic.status,
      });
    }
    assertContentLength(response.headers, MAX_SEGMENT_BYTES);
    assertSegmentContentType(response.headers, {
      route: 'segment',
      source,
      targetUrl: response.url || validation.url,
      stage: 'response',
      reason: 'content-type',
      upstreamStatus: response.status,
      status: 502,
      elapsedMs: Date.now() - startedAt,
      proxyMode,
      isLive: isLiveStream,
      range,
      userAction,
      userInitiated,
    });

    const contentEncoding = response.headers.get('content-encoding');
    // Fetch 解码正文后仍保留原始响应头；环境代理则交付原始字节。
    const decoded = contentEncoding
      ?.toLowerCase()
      .split(',')
      .every((coding) => {
        const value = coding.trim();
        return (
          /^(?:x-gzip|gzip|deflate|br)$/.test(value) ||
          (value === 'zstd' && typeof zlib.createZstdDecompress === 'function')
        );
      });
    const responseHeaders = buildSegmentResponseHeaders(
      response.headers,
      isLiveStream,
      decoded,
    );

    return new Response(
      createLimitedReadableStream(response.body, MAX_SEGMENT_BYTES),
      {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
      },
    );
  } catch (error) {
    await pendingBody?.cancel().catch(() => {});
    if (request.signal.aborted) {
      return NextResponse.json({ error: '请求已取消' }, { status: 499 });
    }
    const busy = resourceLimitResponse(error);
    if (busy) return busy;
    const diagnostic = classifyProxyFailure(error, {
      route: 'segment',
      source,
      targetUrl: url,
      stage: 'upstream',
      reason: 'upstream-fetch',
      status: 500,
      elapsedMs: Date.now() - startedAt,
      proxyMode,
      isLive: isLiveStream,
      range,
      userAction,
      userInitiated,
    });
    logProxyFailure(diagnostic);
    recordSourceProxyFailure(diagnostic);
    return NextResponse.json(toProxyFailurePayload(diagnostic), {
      status: diagnostic.status,
    });
  } finally {
    abortState.cleanup();
  }
}

function assertSegmentContentType(
  headers: Headers,
  context: ConstructorParameters<typeof ProxyRouteError>[0],
): void {
  const contentType = headers.get('content-type')?.toLowerCase() || '';
  if (!contentType) return;
  if (
    !contentType.includes('text/html') &&
    !contentType.includes('application/json')
  ) {
    return;
  }

  throw new ProxyRouteError({
    ...context,
    message: `Unexpected segment content type: ${contentType}`,
  });
}

function buildSegmentResponseHeaders(
  sourceHeaders: Headers,
  isLiveStream: boolean,
  decoded = false,
) {
  const responseHeaders = new Headers();
  responseHeaders.set('Access-Control-Allow-Origin', '*');
  responseHeaders.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  responseHeaders.set(
    'Access-Control-Allow-Headers',
    'Content-Type, Range, Origin, Accept',
  );
  responseHeaders.set(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Range',
  );
  responseHeaders.set(
    'Cache-Control',
    isLiveStream
      ? 'no-cache'
      : 'private, max-age=3600, stale-while-revalidate=300',
  );

  const contentType = sourceHeaders.get('content-type');
  if (contentType) {
    responseHeaders.set('Content-Type', contentType);
  }

  if (!decoded) {
    const contentLength = sourceHeaders.get('content-length');
    if (contentLength) responseHeaders.set('Content-Length', contentLength);
    const contentEncoding = sourceHeaders.get('content-encoding');
    if (contentEncoding)
      responseHeaders.set('Content-Encoding', contentEncoding);
  }

  const acceptRanges = sourceHeaders.get('accept-ranges');
  if (acceptRanges) {
    responseHeaders.set('Accept-Ranges', acceptRanges);
  }

  const contentRange = sourceHeaders.get('content-range');
  if (contentRange) {
    responseHeaders.set('Content-Range', contentRange);
  }

  return responseHeaders;
}
