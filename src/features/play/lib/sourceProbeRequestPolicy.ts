import type { SourcePlayFailureKind } from '@/lib/types';

export const SOURCE_PROBE_HEADER = 'X-IceTV-Probe';
export const SOURCE_PROBE_CONCURRENCY = 2;
// 小于起播无进展窗口 W 的 5 秒下限（默认 15 秒），给自动换源的同步 peek 留出测速时间。
export const SOURCE_PROBE_STARTUP_HOLD_MS = 3_000;

export class SourceProbeDeferredError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('服务器繁忙，检测已暂缓');
    this.name = 'SourceProbeDeferredError';
  }
}

export class SourceProbeNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceProbeNetworkError';
  }
}

export class SourceProbeRelayCooldownError extends SourceProbeNetworkError {
  constructor(message = 'Server relay is cooling down') {
    super(message);
    this.name = 'SourceProbeRelayCooldownError';
  }
}

export type SourceProbeFailureKind = SourcePlayFailureKind;

const FAILURE_LABELS: Record<SourceProbeFailureKind, string> = {
  timeout: '超时',
  forbidden: '拒绝访问',
  notFound: '资源不存在',
  serverError: '源站出错',
  network: '无法连接',
  decode: '无法解码',
  invalid: '无法解析',
  unknown: '检测失败',
};

export function getSourceProbeFailureLabel(
  kind?: SourceProbeFailureKind,
): string {
  return FAILURE_LABELS[kind ?? 'unknown'];
}

// 仅使用本次请求已有的错误证据；取消与资源暂缓由调用方提前处理。
export function classifySourceProbeFailure(
  error: unknown,
  seen = new Set<unknown>(),
): SourceProbeFailureKind {
  if (seen.has(error)) return 'unknown';
  seen.add(error);
  if (error instanceof SourceProbeDeferredError) return 'unknown';
  const value = error as {
    name?: string;
    message?: string;
    status?: number;
    cause?: unknown;
  } | null;
  if (value?.cause !== undefined) {
    const kind = classifySourceProbeFailure(value.cause, seen);
    if (kind !== 'unknown') return kind;
  }
  const message = typeof error === 'string' ? error : (value?.message ?? '');
  const status =
    value?.status ??
    Number(
      message.match(
        /(?:HTTP(?: status)?|status(?: code)?|returned|Failed to load[^:]*:)\s*(\d{3})\b/i,
      )?.[1],
    );
  if (status === 408 || status === 504) return 'timeout';
  if (status === 401 || status === 403) return 'forbidden';
  if (status === 404 || status === 410) return 'notFound';
  if (value?.name === 'TimeoutError' || /timeout|timed out|超时/i.test(message))
    return 'timeout';
  // HTTP 拒绝和服务端错误不等同连接失败，其余状态保留未知。
  if (status >= 500) return 'serverError';
  if (status >= 400) return 'unknown';
  if (/Unsupported codec/i.test(message)) return 'decode';
  if (
    value?.name === 'SyntaxError' ||
    /Invalid (?:m3u8|segment|mp4|key)|Empty (?:segment|mp4|key) response|Missing media segment|Unsupported vod url|播放地址解析失败|无可播放剧集/i.test(
      message,
    )
  )
    return 'invalid';
  if (
    error instanceof SourceProbeNetworkError ||
    /Failed to fetch|fetch failed|NetworkError|Network request failed|Load failed|Failed to load (?:playlist|first segment|mp4 metadata)|ERR_(?:NETWORK|CONNECTION|NAME_NOT_RESOLVED)|ENOTFOUND|ECONN|DNS|CORS/i.test(
      message,
    )
  )
    return 'network';
  return 'unknown';
}

export function isSourceProbeNetworkError(error: unknown): boolean {
  return (
    (typeof navigator === 'undefined' || navigator.onLine !== false) &&
    error instanceof SourceProbeNetworkError
  );
}

// fetch 收到响应头后，正文流断开仍属于网络加载失败；只包裹正文读取，避免把解析 TypeError 误判成线路问题。
export async function readSourceProbeBody<T>(
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof TypeError)
      throw new SourceProbeNetworkError(error.message);
    throw error;
  }
}
