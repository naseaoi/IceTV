import { formatBytesPerSecond } from '@/lib/player-utils';

/** 有效测速时间窗下限（毫秒）；短于此窗口的样本视为噪声，记为「未知」。 */
export const PROBE_SPEED_MIN_WINDOW_MS = 50;

/**
 * 统一宽高判档：按「宽 >= 阈值 或 高 >= 阈值」映射画质标签，
 * 保证 1920x804 宽银幕与 1440x1080 4:3 同判 1080p；仅传宽度时按宽度判定。
 */
export function mapDimensionsToQuality(width: number, height = 0): string {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 0;

  if (safeWidth >= 3840 || safeHeight >= 2160) return '4K';
  if (safeWidth >= 2560 || safeHeight >= 1440) return '2K';
  if (safeWidth >= 1920 || safeHeight >= 1080) return '1080p';
  if (safeWidth >= 1280 || safeHeight >= 720) return '720p';
  if (safeWidth >= 854 || safeHeight >= 480) return '480p';
  if (safeWidth > 0 || safeHeight > 0) return 'SD';
  return '未知';
}

/**
 * 统一测速带宽计算：基于排除首块后的有效字节与有效时间窗计算速度，
 * 样本字节或时间窗不足时返回「未知」。
 */
export function computeProbeLoadSpeed(params: {
  bytes: number;
  elapsedMs: number;
  minBytes: number;
  minWindowMs?: number;
}): string {
  const {
    bytes,
    elapsedMs,
    minBytes,
    minWindowMs = PROBE_SPEED_MIN_WINDOW_MS,
  } = params;

  if (
    !Number.isFinite(bytes) ||
    !Number.isFinite(elapsedMs) ||
    bytes < minBytes ||
    elapsedMs < minWindowMs
  ) {
    return '未知';
  }

  return formatBytesPerSecond(bytes / (elapsedMs / 1000));
}

/**
 * 拒绝明显非媒体正文（如 WAF 拦截页或 JSON 错误响应）。
 * Content-Type 缺失、application/octet-stream、video/* 等均放行。
 */
export function isInvalidMediaContentType(
  contentType: string | null | undefined,
): boolean {
  if (!contentType) return false;
  const mime = contentType.split(';', 1)[0].trim().toLowerCase();
  return mime === 'text/html' || mime === 'application/json';
}
