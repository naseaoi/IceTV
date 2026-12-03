import type { LoaderConfiguration } from 'hls.js';

import {
  buildVodRateLimitRetryPolicy,
  VOD_RATE_LIMIT_BUDGET_MS,
} from '@/features/play/lib/vodAutoRoutePolicy';
import type { HlsLoaderConstructor } from '@/features/play/lib/vodFragmentCacheRecovery';
import {
  deferVodMediaRequests,
  queueVodMediaRequest,
} from '@/features/play/lib/vodMediaRequestThrottle';
import { resolveVodMediaRequestPolicy } from '@/features/play/lib/vodSourcePlaybackPolicy';

type Callbacks = Record<string, ((...args: unknown[]) => unknown) | undefined>;
type LoaderStats = {
  loading: { start: number };
  loaded: number;
  aborted: boolean;
};

export function createVodHlsRateLimitLoader(
  BaseLoader: HlsLoaderConstructor,
  options: {
    sourceKey: string;
    onWaitingChange: (waiting: boolean) => void;
  },
) {
  const active = new Set<() => void>();
  const waiting = new Set<object>();
  const setWaiting = (loader: object, value: boolean) => {
    const wasWaiting = waiting.size > 0;
    if (value) waiting.add(loader);
    else waiting.delete(loader);
    if (wasWaiting !== waiting.size > 0)
      options.onWaitingChange(waiting.size > 0);
  };

  class RateLimitLoader extends BaseLoader {
    private deadline: ReturnType<typeof setTimeout> | null = null;
    private settled = false;
    private suppressAbort = false;
    private started = false;
    private readonly controller = new AbortController();
    private release: (() => void) | null = null;
    private readonly cancel = () => this.abort();

    private releaseSlot() {
      const release = this.release;
      this.release = null;
      release?.();
    }

    private finish() {
      if (this.deadline !== null) clearTimeout(this.deadline);
      this.deadline = null;
      this.controller.abort();
      this.releaseSlot();
      active.delete(this.cancel);
      setWaiting(this, false);
    }

    abort() {
      if (this.started) super.abort?.();
      else this.abortQueued?.();
      this.finish();
    }

    private abortQueued: (() => void) | null = null;

    destroy() {
      super.destroy?.();
      this.finish();
    }

    constructor(config: unknown) {
      super(config);
      const load = this.load.bind(this);
      this.load = (context, loadConfig, callbacks) => {
        const request = context as { url: string };
        const originalConfig = loadConfig as LoaderConfiguration;
        const originalCallbacks = callbacks as Callbacks;
        const stats = this.stats as LoaderStats | undefined;
        const controlled = !!resolveVodMediaRequestPolicy(
          options.sourceKey,
          request.url,
        );
        const finishWith = (name: string, args: unknown[]) => {
          if (this.settled) return;
          this.settled = true;
          this.finish();
          return originalCallbacks[name]?.(...args);
        };
        this.abortQueued = () =>
          finishWith('onAbort', [this.stats, context, null]);
        const waitForSlot = (start: () => void, initial: boolean) => {
          queueVodMediaRequest(
            options.sourceKey,
            request.url,
            this.controller.signal,
            (release) => {
              if (this.settled || this.controller.signal.aborted) {
                release();
                return;
              }
              this.release = release;
              if (stats) stats.loading.start = initial ? 0 : performance.now();
              setWaiting(this, false);
              start();
            },
            () => {
              // FRAG_LOADING 早于 loader.load，ABR 已启动 abandon 检查；未来起点令等待期间不满足下载过慢条件。
              // 真正放行时恢复真实起点，带宽与 TTFB 均不包含排队时间。
              if (stats) stats.loading.start = Infinity;
              setWaiting(this, true);
            },
          );
        };
        const readHeader = (name: string) => {
          try {
            const details = this.getNetworkDetails?.() as {
              getResponseHeader?: (name: string) => string | null;
              headers?: { get: (name: string) => string | null };
            } | null;
            return (
              details?.getResponseHeader?.(name) ??
              details?.headers?.get(name) ??
              this.getResponseHeader?.(name) ??
              null
            );
          } catch {
            return null;
          }
        };
        active.add(this.cancel);
        const errorRetry = buildVodRateLimitRetryPolicy(
          originalConfig.loadPolicy.errorRetry,
          {
            readHeader,
            onRateLimited: (delayMs) =>
              deferVodMediaRequests(options.sourceKey, request.url, delayMs),
            onRetry: () => {
              if (controlled && stats) stats.loading.start = Infinity;
              setWaiting(this, true);
              if (this.deadline !== null) return;
              this.deadline = setTimeout(() => {
                this.suppressAbort = true;
                super.abort?.();
                this.suppressAbort = false;
                finishWith('onError', [
                  { code: 429, text: 'Rate limit retry budget exhausted' },
                  context,
                  null,
                  this.stats,
                ]);
              }, VOD_RATE_LIMIT_BUDGET_MS);
            },
          },
        );
        const shouldRetry = errorRetry.shouldRetry!;
        errorRetry.shouldRetry = (...args) => {
          const retry = shouldRetry(...args);
          // 先登记 429 冷却再释放并发位，防止队列在拒绝响应到达时立刻补发。
          this.releaseSlot();
          return retry;
        };
        // hls.js 原生 loader 的 retry 调用 loadInternal；重试的每次真实请求也必须计额。
        const internal = this as unknown as { loadInternal?: () => void };
        const loadInternal = internal.loadInternal?.bind(this);
        if (controlled && loadInternal) {
          let first = true;
          internal.loadInternal = () => {
            if (first) {
              first = false;
              loadInternal();
            } else waitForSlot(loadInternal, false);
          };
        }
        const originalTimeoutRetry = originalConfig.loadPolicy.timeoutRetry;
        const timeoutRetry = originalTimeoutRetry
          ? {
              ...originalTimeoutRetry,
              shouldRetry: (
                ...args: Parameters<
                  NonNullable<typeof originalTimeoutRetry.shouldRetry>
                >
              ) => {
                const retry =
                  originalTimeoutRetry.shouldRetry?.(...args) ?? args[4];
                this.releaseSlot();
                return retry;
              },
            }
          : null;
        waitForSlot(() => {
          this.started = true;
          load(
            context,
            {
              ...originalConfig,
              loadPolicy: {
                ...originalConfig.loadPolicy,
                errorRetry,
                timeoutRetry,
              },
            },
            {
              ...originalCallbacks,
              onSuccess: (...args: unknown[]) => finishWith('onSuccess', args),
              onError: (...args: unknown[]) => finishWith('onError', args),
              onTimeout: (...args: unknown[]) => finishWith('onTimeout', args),
              onAbort: (...args: unknown[]) => {
                if (!this.suppressAbort) return finishWith('onAbort', args);
              },
            },
          );
        }, true);
      };
    }
  }

  return {
    Loader: RateLimitLoader,
    dispose: () => {
      for (const cancel of [...active]) cancel();
    },
  };
}
