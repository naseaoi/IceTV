import { lookup } from 'dns/promises';
import net from 'net';

import { waitForSharedLoad } from '@/lib/concurrency';
import { isDevProxyActive } from '@/lib/dev-proxy';
import { createTimedAbortController } from '@/lib/downstream-sources/shared';
import {
  ResourceLimitError,
  UpstreamCooldownError,
} from '@/lib/server-resource-errors';
import {
  type UpstreamRoute,
  fetchViaUpstreamRoute,
  getUpstreamRoutes,
  isProxyRecentlyAlive,
  isUpstreamConnectFailure,
  isUpstreamNetworkFailure,
  isUpstreamSiteFailure,
  pauseDirectCheck,
  reportEgressRejected,
  reportUpstreamRouteFailure,
  reportUpstreamRouteSuccess,
  shouldCheckDirect,
} from '@/lib/upstream-proxy-pool.server';
import { withUpstreamResponse } from '@/lib/upstream-resource-guard.server';
import type { UpstreamResourceContext } from '@/lib/upstream-resource-policy';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
]);

const MAX_REDIRECTS = 5;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_DNS_CACHE_TTL_MS = 30_000;
const DEFAULT_DNS_NEGATIVE_CACHE_TTL_MS = 5_000;
const DNS_CACHE_MAX_ENTRIES = 1024;

type DnsLookup = typeof lookup;

export type GuardedFetchInit = RequestInit & {
  // 仅幂等只读请求可开启；网络失败后只重放可复用正文（字符串、表单参数、字节），沿用原预算。
  retrySafeReadOnlyBody?: boolean;
  skipInitialValidation?: boolean;
  timeoutMs?: number;
  resourceContext?: UpstreamResourceContext;
  useProxyPool?: boolean;
  proxyPoolStickyKey?: string;
};

type DnsCacheEntry = {
  addresses: { address: string }[];
  expiresAt: number;
  failed?: boolean;
};

const dnsCache = new Map<string, DnsCacheEntry>();
const dnsInflight = new Map<
  string,
  {
    task: Promise<DnsCacheEntry['addresses']>;
    expiresAt: number;
  }
>();
let dnsLookup: DnsLookup = lookup;

export type UrlValidationResult =
  | { ok: true; url: string }
  | { ok: false; reason: string };

export class UrlValidationError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = 'UrlValidationError';
  }
}

export function validateProxyUrl(raw: string): UrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'Invalid URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only http/https allowed' };
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (isBlockedHostname(hostname) || isBlockedAddress(hostname)) {
    return { ok: false, reason: 'Blocked destination' };
  }

  return { ok: true, url: raw };
}

export async function validateProxyUrlForRequest(
  raw: string,
  options: { signal?: AbortSignal | null; timeoutMs?: number } = {},
): Promise<UrlValidationResult> {
  const abortState = createTimedAbortController(
    options.signal ?? undefined,
    resolveFetchTimeoutMs(options.timeoutMs),
  );
  try {
    abortState.signal.throwIfAborted();
    const parsed = validateProxyUrl(raw);
    if (!parsed.ok) return parsed;
    await assertSafeNetworkTarget(parsed.url, abortState.signal);
    abortState.signal.throwIfAborted();
    return parsed;
  } catch (error) {
    abortState.signal.throwIfAborted();
    if (error instanceof UrlValidationError) {
      return { ok: false, reason: error.reason };
    }
    return { ok: false, reason: 'Blocked destination' };
  } finally {
    abortState.cleanup();
  }
}

export async function fetchWithUrlGuard(
  raw: string,
  init: GuardedFetchInit = {},
): Promise<Response> {
  const {
    skipInitialValidation = false,
    timeoutMs,
    resourceContext,
    useProxyPool = true,
    proxyPoolStickyKey,
    retrySafeReadOnlyBody = false,
    ...fetchInit
  } = init;
  let currentUrl = raw;
  const requestedRedirect = fetchInit.redirect;
  const fetchTimeoutMs = resolveFetchTimeoutMs(timeoutMs);
  const abortState = createTimedAbortController(
    fetchInit.signal ?? undefined,
    fetchTimeoutMs,
  );
  // cleanup 只结束响应头预算；父级取消仍须传到已交付的响应正文。
  const signal = fetchInit.signal
    ? AbortSignal.any([fetchInit.signal, abortState.signal])
    : abortState.signal;

  try {
    for (
      let redirectCount = 0;
      redirectCount <= MAX_REDIRECTS;
      redirectCount++
    ) {
      const validation =
        skipInitialValidation && redirectCount === 0
          ? { ok: true as const, url: currentUrl }
          : await validateProxyUrlForRequest(currentUrl, {
              signal,
              timeoutMs: fetchTimeoutMs,
            });
      if (!validation.ok) {
        throw new UrlValidationError(validation.reason);
      }
      signal.throwIfAborted();
      const response = await loadUpstream(
        validation.url,
        fetchInit,
        resourceContext,
        signal,
        useProxyPool,
        retrySafeReadOnlyBody,
        proxyPoolStickyKey,
      );

      if (
        !isRedirectResponse(response.status) ||
        requestedRedirect === 'manual'
      ) {
        return response;
      }

      const location = response.headers.get('location');
      if (!location) return response;
      await response.body?.cancel();
      if (requestedRedirect === 'error') {
        throw new UrlValidationError('Redirect not allowed');
      }
      currentUrl = new URL(location, validation.url).toString();
    }
    throw new UrlValidationError('Too many redirects');
  } finally {
    abortState.cleanup();
  }
}

// 换出口只发生在响应交付之前；节点网络失败或对该站处于冷却时按请求体安全性顺延。
// 代理出口收到 403 / 5xx 时用直连对照一次：直连正常说明是出口被站点拒绝，记住并改用直连结果。
async function loadUpstream(
  url: string,
  fetchInit: RequestInit,
  resourceContext: UpstreamResourceContext | undefined,
  signal: AbortSignal,
  useProxyPool: boolean,
  retrySafeReadOnlyBody: boolean,
  proxyPoolStickyKey?: string,
): Promise<Response> {
  const hostname = new URL(url).hostname;
  const routes = getUpstreamRoutes(
    hostname,
    proxyPoolStickyKey ?? resourceContext?.identity,
    useProxyPool,
  );
  const requestVia = async (route: UpstreamRoute) => {
    try {
      const response = await withUpstreamResponse(
        url,
        (guardSignal) =>
          fetchViaUpstreamRoute(
            route,
            url,
            {
              ...fetchInit,
              redirect: 'manual',
              signal: guardSignal,
            },
            useProxyPool,
          ),
        {
          ...resourceContext,
          signal,
          cooldownScope: route.proxyUrl ? route.id : undefined,
        },
      );
      if (useProxyPool) reportUpstreamRouteSuccess(route, hostname);
      return response;
    } catch (error) {
      if (useProxyPool && !signal.aborted && isUpstreamNetworkFailure(error))
        reportUpstreamRouteFailure(route, hostname);
      throw error;
    }
  };
  // 本次请求中被怀疑只对该站点失效的出口，换出口后响应正常才落实
  const suspects: UpstreamRoute[] = [];
  const settleSuspects = (response: Response) => {
    if (!isUpstreamSiteFailure(response.status))
      suspects.forEach((route) => reportEgressRejected(route, hostname));
    return response;
  };
  for (let index = 0; ; index++) {
    const route = routes[index];
    try {
      const response = await requestVia(route);
      const direct =
        fetchInit.body == null &&
        shouldCheckDirect(route, hostname, response.status)
          ? routes.slice(index + 1).find(({ proxyUrl }) => !proxyUrl)
          : undefined;
      if (!direct) return settleSuspects(response);
      // 先释放原响应占用的连接租约，再申请直连的
      await response.body?.cancel().catch(() => {});
      try {
        const checked = await requestVia(direct);
        suspects.push(route);
        if (isUpstreamSiteFailure(checked.status)) pauseDirectCheck(hostname);
        return settleSuspects(checked);
      } catch (error) {
        if (signal.aborted) throw error;
        if (
          !(error instanceof ResourceLimitError) ||
          (error instanceof UpstreamCooldownError && error.responseReceived)
        ) {
          pauseDirectCheck(hostname);
        }
        return new Response(null, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      }
    } catch (error) {
      if (signal.aborted) throw error;
      const networkFailed = isUpstreamNetworkFailure(error);
      if (networkFailed && isProxyRecentlyAlive(route)) suspects.push(route);
      const retryable = networkFailed || error instanceof UpstreamCooldownError;
      // 发送前冷却可安全顺延；收到响应后保留单次发送，网络失败只重放未发出或显式只读的可复用正文。
      const bodyBlocksRetry =
        fetchInit.body != null &&
        ((error instanceof UpstreamCooldownError && error.responseReceived) ||
          (networkFailed &&
            !(
              isReusableBody(fetchInit.body) &&
              (retrySafeReadOnlyBody || isUpstreamConnectFailure(error))
            )));
      if (!retryable || bodyBlocksRetry || index + 1 >= routes.length)
        throw error;
    }
  }
}

// fetch 发送字节正文时复制内容，同一实例可再次发送；流只能读一次。
function isReusableBody(body: BodyInit): boolean {
  return (
    typeof body === 'string' ||
    body instanceof URLSearchParams ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body)
  );
}

export function clearUrlGuardDnsCacheForTests(): void {
  dnsCache.clear();
  dnsInflight.clear();
}

export function getUrlGuardDnsCacheSizeForTests(): number {
  return dnsCache.size;
}

export function setUrlGuardDnsLookupForTests(nextLookup: DnsLookup): void {
  dnsLookup = nextLookup;
}

export function resetUrlGuardDnsLookupForTests(): void {
  dnsLookup = lookup;
}

function resolveFetchTimeoutMs(timeoutMs?: number): number {
  return Number.isFinite(timeoutMs) && Number(timeoutMs) > 0
    ? Math.floor(Number(timeoutMs))
    : getFetchTimeoutMs();
}

function getFetchTimeoutMs(): number {
  const configured = Number.parseInt(
    process.env.PROXY_FETCH_TIMEOUT_MS || '',
    10,
  );
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_FETCH_TIMEOUT_MS;
}

function getDnsCacheTtlMs(): number {
  const configured = Number.parseInt(
    process.env.PROXY_DNS_CACHE_TTL_MS || '',
    10,
  );
  return Number.isFinite(configured) && configured >= 0
    ? configured
    : DEFAULT_DNS_CACHE_TTL_MS;
}

function getDnsNegativeCacheTtlMs(): number {
  const configured = Number.parseInt(
    process.env.PROXY_DNS_NEGATIVE_CACHE_TTL_MS || '',
    10,
  );
  return Number.isFinite(configured) && configured >= 0
    ? configured
    : DEFAULT_DNS_NEGATIVE_CACHE_TTL_MS;
}

function normalizeHostname(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
}

function isBlockedHostname(hostname: string): boolean {
  return (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local')
  );
}

async function assertSafeNetworkTarget(
  raw: string,
  signal: AbortSignal,
): Promise<void> {
  const parsed = new URL(raw);
  const hostname = normalizeHostname(parsed.hostname);

  if (isBlockedHostname(hostname)) {
    throw new UrlValidationError('Blocked destination');
  }

  if (net.isIP(hostname)) {
    if (isBlockedAddress(hostname)) {
      throw new UrlValidationError('Blocked destination');
    }
    return;
  }

  if (isDevProxyActive()) {
    return;
  }

  let addresses: { address: string }[];
  try {
    addresses = await lookupHostname(hostname, signal);
  } catch {
    signal.throwIfAborted();
    throw new UrlValidationError('DNS lookup failed');
  }

  if (addresses.length === 0) {
    throw new UrlValidationError('DNS lookup failed');
  }

  if (addresses.some((entry) => isBlockedAddress(entry.address))) {
    throw new UrlValidationError('Blocked destination');
  }
}

async function lookupHostname(
  hostname: string,
  signal: AbortSignal,
): Promise<{ address: string }[]> {
  return waitForSharedLoad(() => lookupAndCacheHostname(hostname), signal);
}

async function lookupAndCacheHostname(
  hostname: string,
): Promise<{ address: string }[]> {
  const ttlMs = getDnsCacheTtlMs();
  const now = Date.now();
  const cached = dnsCache.get(hostname);
  if (ttlMs > 0 && cached && cached.expiresAt > now) {
    dnsCache.delete(hostname);
    dnsCache.set(hostname, cached);
    if (cached.failed) {
      throw new Error('DNS lookup failed');
    }
    return cached.addresses;
  }

  const pending = dnsInflight.get(hostname);
  if (pending && pending.expiresAt > now) return pending.task;
  // 底层 lookup 不可取消。限制复用窗口和在途表大小，替换后的迟到结果不再写缓存。
  const task = dnsLookup(hostname, { all: true, verbatim: true });
  dnsInflight.delete(hostname);
  dnsInflight.set(hostname, { task, expiresAt: now + getFetchTimeoutMs() });
  if (dnsInflight.size > DNS_CACHE_MAX_ENTRIES) {
    const oldest = dnsInflight.keys().next().value;
    if (oldest !== undefined) dnsInflight.delete(oldest);
  }
  try {
    const addresses = await task;
    if (ttlMs > 0 && dnsInflight.get(hostname)?.task === task) {
      const completedAt = Date.now();
      setDnsCacheEntry(
        hostname,
        { addresses, expiresAt: completedAt + ttlMs },
        completedAt,
      );
    }
    return addresses;
  } catch (error) {
    const negativeTtlMs = getDnsNegativeCacheTtlMs();
    if (negativeTtlMs > 0 && dnsInflight.get(hostname)?.task === task) {
      const completedAt = Date.now();
      setDnsCacheEntry(
        hostname,
        { addresses: [], expiresAt: completedAt + negativeTtlMs, failed: true },
        completedAt,
      );
    }
    throw error;
  } finally {
    if (dnsInflight.get(hostname)?.task === task) dnsInflight.delete(hostname);
  }
}

// hostname 来自外部 URL，基数不可控；Map 按插入顺序充当 LRU，命中时移到队尾
function setDnsCacheEntry(
  hostname: string,
  entry: DnsCacheEntry,
  now: number,
): void {
  dnsCache.delete(hostname);
  dnsCache.set(hostname, entry);
  if (dnsCache.size <= DNS_CACHE_MAX_ENTRIES) return;

  dnsCache.forEach((value, key) => {
    if (value.expiresAt <= now) dnsCache.delete(key);
  });
  for (const key of dnsCache.keys()) {
    if (dnsCache.size <= DNS_CACHE_MAX_ENTRIES) break;
    dnsCache.delete(key);
  }
}

function isRedirectResponse(status: number): boolean {
  return status >= 300 && status < 400;
}

function isBlockedAddress(address: string): boolean {
  const normalized = normalizeHostname(address);
  const ipVersion = net.isIP(normalized);

  if (ipVersion === 4) {
    return isBlockedIpv4(normalized);
  }

  if (ipVersion === 6) {
    return isBlockedIpv6(normalized);
  }

  return false;
}

function isBlockedIpv4(address: string): boolean {
  const parts = address.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return false;
  }

  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isBlockedIpv6(address: string): boolean {
  const bytes = ipv6ToBytes(address);
  if (bytes) {
    const embeddedIpv4 = extractEmbeddedIpv4(bytes);
    if (embeddedIpv4 && isBlockedIpv4(embeddedIpv4)) {
      return true;
    }
    if (isBlockedIpv6Bytes(bytes)) {
      return true;
    }
  }
  return isBlockedIpv6ByPrefix(address);
}

function isBlockedIpv6Bytes(bytes: number[]): boolean {
  const isUnspecified = bytes.every((byte) => byte === 0);
  const isLoopback =
    bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1;
  const isUniqueLocal = (bytes[0] & 0xfe) === 0xfc;
  const isLinkLocal = bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80;
  const isSiteLocal = bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0xc0;
  const isMulticast = bytes[0] === 0xff;

  return (
    isUnspecified ||
    isLoopback ||
    isUniqueLocal ||
    isLinkLocal ||
    isSiteLocal ||
    isMulticast
  );
}

function extractEmbeddedIpv4(bytes: number[]): string | null {
  const firstTenZero = bytes.slice(0, 10).every((byte) => byte === 0);
  const isMapped = firstTenZero && bytes[10] === 0xff && bytes[11] === 0xff;
  const isCompatible = bytes.slice(0, 12).every((byte) => byte === 0);
  const isNat64 =
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b;
  const is6to4 = bytes[0] === 0x20 && bytes[1] === 0x02;

  if (isMapped || isCompatible || isNat64) {
    return bytes.slice(12, 16).join('.');
  }

  if (is6to4) {
    return bytes.slice(2, 6).join('.');
  }

  return null;
}

function ipv6ToBytes(address: string): number[] | null {
  let head = address;
  const lastColon = head.lastIndexOf(':');
  const tail = head.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = tail.split('.').map((part) => Number.parseInt(part, 10));
    if (
      octets.length !== 4 ||
      octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
    ) {
      return null;
    }
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    head = `${head.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = head.split('::');
  if (halves.length > 2) {
    return null;
  }

  const headGroups = halves[0] ? halves[0].split(':') : [];
  const tailGroups =
    halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : [];

  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - headGroups.length - tailGroups.length;
    if (missing < 0) {
      return null;
    }
    groups = [...headGroups, ...new Array(missing).fill('0'), ...tailGroups];
  } else {
    groups = headGroups;
  }

  if (groups.length !== 8) {
    return null;
  }

  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) {
      return null;
    }
    const value = Number.parseInt(group, 16);
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }

  return bytes;
}

function isBlockedIpv6ByPrefix(address: string): boolean {
  const lower = address.toLowerCase();
  return (
    lower === '::' ||
    lower === '::1' ||
    lower.startsWith('64:ff9b:') ||
    lower.startsWith('100:') ||
    lower.startsWith('2001:2:') ||
    lower.startsWith('2001:db8:') ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe8') ||
    lower.startsWith('fe9') ||
    lower.startsWith('fea') ||
    lower.startsWith('feb') ||
    lower.startsWith('ff')
  );
}
