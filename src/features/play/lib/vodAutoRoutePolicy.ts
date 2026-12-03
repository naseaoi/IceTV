import type { LoadPolicy, RetryConfig } from 'hls.js';

import { normalizeRuntimeParam } from '@/lib/runtime-params';

export const BROWSER_ROUTE_FAILURE_THRESHOLD = 3;
export const SERVER_ROUTE_FAILURE_THRESHOLD = 2;
export const AUTO_ROUTE_FAILURE_WINDOW_MS = 20_000;

// 运行参数只控制首字节超时；整段下载上限要容纳慢网下的大分片，不能随它缩短
export const VOD_FRAGMENT_MAX_LOAD_TIME_MS = 120_000;
export const VOD_FRAGMENT_TIMEOUT_MAX_RETRY = 2;
export const VOD_FRAGMENT_ERROR_MAX_RETRY = 3;
export const VOD_FRAGMENT_RETRY_DELAY_MS = 1_000;
export const VOD_FRAGMENT_MAX_RETRY_DELAY_MS = 4_000;

// 可读 Retry-After 单次最多等 60 秒，容纳 CDN 的长冷却；缺头仍按 2/4/8/16 秒退避，超过剩余 90 秒预算的要求直接结束。
export const VOD_RATE_LIMIT_MAX_RETRIES = 12;
export const VOD_RATE_LIMIT_BUDGET_MS = 90_000;
export const VOD_RATE_LIMIT_INITIAL_DELAY_MS = 2_000;
export const VOD_RATE_LIMIT_MAX_DELAY_MS = 16_000;
export const VOD_RATE_LIMIT_MAX_RETRY_AFTER_MS = 60_000;

function parseVodRetryAfterDelay(
  retryAfter: string | null,
  now: number,
): number | null {
  const seconds = retryAfter?.trim() ? Number(retryAfter) : NaN;
  const delay = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(retryAfter || '') - now;
  return Number.isFinite(delay) && delay >= 0 ? delay : null;
}

export function resolveVodRateLimitDelay(
  retryCount: number,
  retryAfter: string | null,
  now = Date.now(),
): number {
  const headerDelay = parseVodRetryAfterDelay(retryAfter, now);
  if (headerDelay !== null) {
    return Math.min(
      VOD_RATE_LIMIT_MAX_RETRY_AFTER_MS,
      Math.max(1000, headerDelay),
    );
  }
  const exponential = Math.min(
    VOD_RATE_LIMIT_MAX_DELAY_MS,
    VOD_RATE_LIMIT_INITIAL_DELAY_MS * 2 ** Math.min(retryCount, 4),
  );
  return Math.round(exponential * (0.8 + Math.random() * 0.2));
}

// 分片、子清单和密钥的上层控制器会剥离 loader 重试；只在 loader 层补回 429，其他错误沿用原策略。
export function buildVodRateLimitRetryPolicy(
  original: RetryConfig | null,
  options: {
    readHeader: (name: string) => string | null;
    onRetry: (delayMs: number) => void;
    onRateLimited?: (delayMs: number) => void;
  },
): RetryConfig {
  let startedAt: number | null = null;
  let rateLimitRetries = 0;
  return {
    maxNumRetry: VOD_RATE_LIMIT_MAX_RETRIES,
    retryDelayMs: VOD_RATE_LIMIT_INITIAL_DELAY_MS,
    maxRetryDelayMs: VOD_RATE_LIMIT_MAX_DELAY_MS,
    backoff: 'linear',
    shouldRetry(config, retryCount, isTimeout, response) {
      if (!config) return false;
      if (
        (response?.code === 429 || response?.code === 503) &&
        options.readHeader('x-icetv-resource-limited') === '1'
      )
        return false;
      if (response?.code !== 429 || isTimeout) {
        if (!original) return false;
        Object.assign(config, {
          maxNumRetry: original.maxNumRetry,
          retryDelayMs: original.retryDelayMs,
          maxRetryDelayMs: original.maxRetryDelayMs,
          backoff: original.backoff,
        });
        const retry =
          retryCount < original.maxNumRetry &&
          (isTimeout ||
            (!!response?.code &&
              (response.code < 400 || response.code > 499)) ||
            (response?.code === 0 && navigator.onLine === false));
        return (
          original.shouldRetry?.(
            config,
            retryCount,
            isTimeout,
            response,
            retry,
          ) ?? retry
        );
      }
      const now = Date.now();
      startedAt ??= now;
      const retryAfter = options.readHeader('retry-after');
      const delay = resolveVodRateLimitDelay(rateLimitRetries, retryAfter, now);
      const requiredDelay = Math.max(
        delay,
        parseVodRetryAfterDelay(retryAfter, now) ?? 0,
      );
      options.onRateLimited?.(requiredDelay);
      if (
        rateLimitRetries >= VOD_RATE_LIMIT_MAX_RETRIES ||
        now - startedAt + requiredDelay >= VOD_RATE_LIMIT_BUDGET_MS
      )
        return false;
      rateLimitRetries += 1;
      // hls.js 先调用 shouldRetry 再读取退避值；linear 让可读的 Retry-After 与抖动值原样生效。
      Object.assign(config, {
        maxNumRetry: VOD_RATE_LIMIT_MAX_RETRIES,
        retryDelayMs: delay,
        maxRetryDelayMs: delay,
        backoff: 'linear',
      });
      options.onRetry(delay);
      return true;
    },
  };
}

export function resolveVodFragmentTimeoutMs(
  configuredSeconds: unknown,
): number {
  return (
    normalizeRuntimeParam('VodFragmentTimeoutSeconds', configuredSeconds) * 1000
  );
}

// hls.js 会用传入的 fragLoadPolicy 完全取代默认值，四个字段必须给全
export function buildVodFragLoadPolicy(timeToFirstByteMs: number): LoadPolicy {
  return {
    default: {
      maxTimeToFirstByteMs: timeToFirstByteMs,
      maxLoadTimeMs: Math.max(VOD_FRAGMENT_MAX_LOAD_TIME_MS, timeToFirstByteMs),
      timeoutRetry: {
        maxNumRetry: VOD_FRAGMENT_TIMEOUT_MAX_RETRY,
        retryDelayMs: VOD_FRAGMENT_RETRY_DELAY_MS,
        maxRetryDelayMs: VOD_FRAGMENT_MAX_RETRY_DELAY_MS,
        backoff: 'exponential',
      },
      errorRetry: {
        maxNumRetry: VOD_FRAGMENT_ERROR_MAX_RETRY,
        retryDelayMs: VOD_FRAGMENT_RETRY_DELAY_MS,
        maxRetryDelayMs: VOD_FRAGMENT_MAX_RETRY_DELAY_MS,
        backoff: 'exponential',
      },
    },
  };
}

// 相邻两次分片失败最多相隔一次超时加一次退避；窗口小于这个间隔会让计数永远凑不满阈值
export function resolveAutoRouteFailureWindowMs(
  fragmentTimeoutMs: number,
): number {
  return Math.max(
    AUTO_ROUTE_FAILURE_WINDOW_MS,
    2 * fragmentTimeoutMs + VOD_FRAGMENT_MAX_RETRY_DELAY_MS,
  );
}

export class ConsecutiveRouteFailureTracker {
  private count = 0;
  private lastFailureAt = 0;

  constructor(
    private readonly threshold: number,
    private readonly windowMs: number = AUTO_ROUTE_FAILURE_WINDOW_MS,
  ) {}

  record(now: number = Date.now()): boolean {
    if (this.lastFailureAt === 0 || now - this.lastFailureAt > this.windowMs) {
      this.count = 0;
    }
    this.count += 1;
    this.lastFailureAt = now;
    return this.count >= this.threshold;
  }

  reset(): void {
    this.count = 0;
    this.lastFailureAt = 0;
  }
}
