import {
  isSourceServerUnavailable,
  rememberRelayFailure,
} from '@/features/play/lib/relayFailureMemory';
import {
  SOURCE_PROBE_HEADER,
  SourceProbeDeferredError,
  SourceProbeNetworkError,
  SourceProbeRelayCooldownError,
} from '@/features/play/lib/sourceProbeRequestPolicy';

let cooldownUntil = 0;

function getResponseHeader(response: Response, name: string): string | null {
  return (
    response.headers?.get(name) ??
    response.headers?.get(name.toLowerCase()) ??
    null
  );
}

function parseRetryAfterSeconds(rawRetryAfter: string | null): number {
  const parsedSeconds = rawRetryAfter === null ? NaN : Number(rawRetryAfter);
  const parsedDateSeconds =
    !Number.isFinite(parsedSeconds) && rawRetryAfter
      ? (Date.parse(rawRetryAfter) - Date.now()) / 1000
      : NaN;
  const retryAfter = Number.isFinite(parsedSeconds)
    ? parsedSeconds
    : parsedDateSeconds;
  return Number.isFinite(retryAfter) && retryAfter > 0
    ? Math.min(60, Math.ceil(retryAfter))
    : 2;
}

function isLocalRequest(url: string): boolean {
  if (url.startsWith('/api/')) return true;
  if (typeof window === 'undefined') return false;
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

export async function fetchSourceProbe(
  url: string,
  init: Omit<RequestInit, 'headers'> & {
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const request = async (options: RequestInit) => {
    try {
      return await fetch(url, options);
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') throw error;
      throw new SourceProbeNetworkError(
        error instanceof Error ? error.message : 'Network request failed',
      );
    }
  };
  if (!isLocalRequest(url)) return request(init);
  if (Date.now() < cooldownUntil) {
    throw new SourceProbeDeferredError(
      Math.ceil((cooldownUntil - Date.now()) / 1000),
    );
  }
  const target = new URL(
    url,
    typeof window === 'undefined' ? 'http://localhost' : window.location.href,
  );
  const source = target.searchParams.get('icetv-source') || '';
  const rawUrl = target.searchParams.get('url') || '';
  const isRelay =
    target.pathname.startsWith('/api/proxy/') &&
    (target.searchParams.get('forceServer') === 'true' ||
      (target.pathname === '/api/proxy/m3u8' &&
        target.searchParams.get('allowCORS') === 'true'));
  if (isRelay && isSourceServerUnavailable(source, rawUrl)) {
    throw new SourceProbeRelayCooldownError();
  }
  const response = await request({
    ...init,
    headers: { ...init.headers, [SOURCE_PROBE_HEADER]: '1' },
  });
  if (isRelay) {
    rememberRelayFailure(source, rawUrl, (name) =>
      getResponseHeader(response, name),
    );
  }
  if (response.status === 429 || response.status === 503) {
    if (getResponseHeader(response, 'X-IceTV-Resource-Limited') === '1') {
      const seconds = parseRetryAfterSeconds(
        getResponseHeader(response, 'Retry-After'),
      );
      cooldownUntil = Date.now() + seconds * 1000;
      await response.body?.cancel().catch(() => {});
      throw new SourceProbeDeferredError(seconds);
    }
    await response.body?.cancel().catch(() => {});
    if (getResponseHeader(response, 'X-IceTV-Relay-Paused') === '1') {
      throw new SourceProbeNetworkError('Server relay is paused');
    }
    throw new SourceProbeNetworkError(`Upstream returned ${response.status}`);
  }
  if (getResponseHeader(response, 'X-IceTV-Relay-Paused') === '1') {
    await response.body?.cancel().catch(() => {});
    throw new SourceProbeNetworkError('Server relay is paused');
  }
  return response;
}
