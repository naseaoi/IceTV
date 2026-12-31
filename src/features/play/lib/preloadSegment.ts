import {
  type FragmentMemoryEntry,
  createFragmentEntryFromResponse,
} from '@/features/play/lib/fragmentMemoryCache';
import { isConstrainedNetwork } from '@/lib/hls-buffer-policy';

export const SEGMENT_PRELOAD_MAX_BYTES = 12 * 1024 * 1024;
const DEFAULT_SEGMENT_TIMEOUT_MS = 20_000;

export type PreloadResponse = {
  ok: boolean;
  status: number;
  url?: string;
  headers?: { get: (name: string) => string | null } | null;
  body?: ReadableStream<Uint8Array> | null;
  text: () => Promise<string>;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

export type PreloadFetcher = (
  url: string,
  init: RequestInit,
) => Promise<PreloadResponse>;

export type LoadSegmentEntryOptions = {
  maxTimeToFirstByteMs?: number;
  maxLoadTimeMs?: number;
  onProgress?: (progress: { firstAt: number; loaded: number }) => void;
};

export const defaultPreloadFetcher: PreloadFetcher = (url, init) =>
  fetch(url, init);

type NetworkConnectionLike = {
  saveData?: boolean;
  effectiveType?: string;
};

function getBrowserConnection(): NetworkConnectionLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return (navigator as Navigator & { connection?: NetworkConnectionLike })
    .connection;
}

export function isSaveDataEnabled(): boolean {
  return getBrowserConnection()?.saveData === true;
}

export function isSlowOrSaveDataNetwork(): boolean {
  const connection = getBrowserConnection();
  return connection ? isConstrainedNetwork(connection) : false;
}

export async function discardBody(response: PreloadResponse): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // 丢弃响应体失败不影响后续逻辑
  }
}

export async function readBodyWithLimit(
  response: PreloadResponse,
  maxBytes: number,
  signal?: AbortSignal,
  onLoaded?: (loaded: number) => void,
): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    if (signal?.aborted || buffer.byteLength > maxBytes) return null;
    onLoaded?.(buffer.byteLength);
    return new Uint8Array(buffer);
  }

  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  if (signal?.aborted) {
    onAbort();
    return null;
  }
  signal?.addEventListener('abort', onAbort, { once: true });

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal?.aborted) return null;
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
      onLoaded?.(total);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }

  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data;
}

function positiveMs(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

export async function loadSegmentEntry(
  url: string,
  fetcher: PreloadFetcher,
  signal: AbortSignal,
  maxBytes: number,
  options: LoadSegmentEntryOptions = {},
): Promise<FragmentMemoryEntry | null> {
  if (maxBytes <= 0 || signal.aborted) return null;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const setDeadline = (ms: number) => {
    clearTimeout(timer);
    if (ms <= 0) {
      controller.abort(new Error('timeout'));
      return;
    }
    timer = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort(new Error('timeout'));
      }
    }, ms);
  };
  const abortFromParent = () => {
    clearTimeout(timer);
    controller.abort(signal.reason);
  };
  signal.addEventListener('abort', abortFromParent, { once: true });

  const totalTimeoutMs =
    positiveMs(options.maxLoadTimeMs) ?? DEFAULT_SEGMENT_TIMEOUT_MS;
  const ttfbTimeoutMs = positiveMs(options.maxTimeToFirstByteMs);
  setDeadline(
    ttfbTimeoutMs !== undefined
      ? Math.min(ttfbTimeoutMs, totalTimeoutMs)
      : totalTimeoutMs,
  );

  try {
    const startedAt = performance.now();
    const response = await fetcher(url, {
      mode: 'cors',
      credentials: 'same-origin',
      signal: controller.signal,
    });
    const respondedAt = performance.now();
    if (controller.signal.aborted) {
      await discardBody(response);
      return null;
    }

    // 收到首字节后切到剩余整片超时，避免慢网大分片在首字节或 20 秒处被腰斩
    if (ttfbTimeoutMs !== undefined) {
      const remaining = totalTimeoutMs - (respondedAt - startedAt);
      if (remaining <= 0) {
        await discardBody(response);
        return null;
      }
      setDeadline(remaining);
    }

    const declaredBytes = Number(response.headers?.get('content-length'));
    if (!response.ok || declaredBytes > maxBytes) {
      await discardBody(response);
      return null;
    }

    options.onProgress?.({ firstAt: respondedAt, loaded: 0 });
    const data = await readBodyWithLimit(
      response,
      maxBytes,
      controller.signal,
      (loaded) => options.onProgress?.({ firstAt: respondedAt, loaded }),
    );
    if (!data || controller.signal.aborted) return null;
    return createFragmentEntryFromResponse(response, data, {
      streamEnded: true,
      requestedBytes: null,
      ttfbMs: respondedAt - startedAt,
      transferMs: performance.now() - respondedAt,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abortFromParent);
  }
}
