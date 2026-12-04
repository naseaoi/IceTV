import {
  type SourceProbeFailureKind,
  classifySourceProbeFailure,
} from '@/features/play/lib/sourceProbeRequestPolicy';

export function getHlsErrorStatus(data: any): number | undefined {
  const candidates = [
    data?.response?.code,
    data?.response?.status,
    data?.networkDetails?.status,
  ];
  for (const item of candidates) {
    const status = Number(item);
    if (Number.isFinite(status) && status > 0) {
      return status;
    }
  }
  return undefined;
}

export function getHlsResourceRetryDelay(data: any): number | null {
  const status = getHlsErrorStatus(data);
  if (status !== 429 && status !== 503) return null;
  const details = data?.networkDetails;
  const header = (name: string): string | null => {
    try {
      return (
        details?.getResponseHeader?.(name) ??
        details?.headers?.get?.(name) ??
        null
      );
    } catch {
      return null;
    }
  };
  if (header('x-icetv-resource-limited') !== '1') return null;
  const raw = header('retry-after');
  const seconds = raw === null ? NaN : Number(raw);
  const delay = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(raw || '') - Date.now();
  return Math.min(
    300_000,
    Math.max(1000, Number.isFinite(delay) ? delay : 1000),
  );
}

export function getHlsPlaybackFailureKind(data: any): SourceProbeFailureKind {
  const status = getHlsErrorStatus(data);
  if (status && status >= 400) return classifySourceProbeFailure({ status });
  // hls.js 的结构化 details/type，不从面向用户的包装文案猜测。
  if (typeof data?.details === 'string' && data.details.endsWith('TimeOut'))
    return 'timeout';
  // 浏览器不支持清单或分片声明的编码，或解码器拒收已解封装的媒体数据。
  if (
    [
      'manifestIncompatibleCodecsError',
      'bufferAddCodecError',
      'bufferIncompatibleCodecsError',
      'bufferAppendError',
      'bufferAppendingError',
    ].includes(data?.details)
  )
    return 'decode';
  if (
    [
      'manifestParsingError',
      'levelParsingError',
      'fragParsingError',
      'fragDecryptError',
    ].includes(data?.details)
  )
    return 'invalid';
  if (data?.type === 'networkError') return 'network';
  return classifySourceProbeFailure(data?.error);
}

export function getHlsErrorText(data: any): string {
  return [
    data?.type,
    data?.details,
    data?.error?.message,
    data?.response?.text,
    data?.networkDetails?.statusText,
  ]
    .filter(Boolean)
    .join(' ');
}
