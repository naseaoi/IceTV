import { getVideoResolutionFromM3u8 } from '@/features/play/lib/hls-utils';
import { resolveLazyEpisodeUrl } from '@/features/play/lib/lazyEpisode';
import { throwIfPlaybackCancelled } from '@/features/play/lib/sharedPlaybackTask';
import { fetchSourceProbe } from '@/features/play/lib/sourceProbeRequest';
import {
  isSourceProbeNetworkError,
  readSourceProbeBody,
  SourceProbeDeferredError,
  SourceProbeNetworkError,
} from '@/features/play/lib/sourceProbeRequestPolicy';
import {
  computeProbeLoadSpeed,
  isInvalidMediaContentType,
  mapDimensionsToQuality,
} from '@/features/play/lib/vodProbeMetrics';
import {
  buildVodSegmentProxyUrl,
  isVodM3u8Url,
  isVodMp4Url,
} from '@/features/play/lib/vodProxyUrl';
import { createTimedAbortController } from '@/lib/downstream-sources/shared';
import { isLazyEpisodeUrl } from '@/lib/lazy-episodes';
import {
  type SourcePlaybackRoute,
  clearSourceProxyOverride,
  getSourcePlaybackRoute,
  rememberSourceServerProxy,
} from '@/lib/proxy-modes';
import { reportSourceRouteStat } from '@/lib/source-route-stats.client';

export type VodProbeResult = {
  quality: string;
  loadSpeed: string;
  pingTime: number;
};

const MP4_PROBE_TIMEOUT_MS = 8_000;
const MP4_PROBE_MAX_BYTES = 256 * 1024;
const MP4_PROBE_MIN_SPEED_BYTES = 32 * 1024;

function buildMp4ProbeUrl(
  rawUrl: string,
  useProxy: boolean,
  sourceKey: string,
) {
  if (!useProxy) {
    return rawUrl;
  }

  return buildVodSegmentProxyUrl({
    rawUrl,
    sourceKey,
    playbackRequestMode: 'initial',
  });
}

async function readProbeBytes(
  response: Response,
  responseAt: number,
): Promise<{
  totalBytes: number;
  measuredBytes: number;
  firstByteAt: number;
  transferEndAt: number;
}> {
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await readSourceProbeBody(() => response.arrayBuffer());
    const transferEndAt = performance.now();
    if (buffer.byteLength === 0) {
      throw new SourceProbeNetworkError('Empty mp4 response');
    }
    return {
      totalBytes: buffer.byteLength,
      measuredBytes: buffer.byteLength,
      firstByteAt: responseAt,
      transferEndAt,
    };
  }

  let totalBytes = 0;
  let firstChunkBytes = 0;
  let firstChunkAt = 0;
  let reachedTarget = false;
  while (totalBytes < MP4_PROBE_MAX_BYTES) {
    const { done, value } = await readSourceProbeBody(() => reader.read());
    if (done) break;
    if (!value || value.byteLength === 0) continue;

    if (firstChunkAt === 0) {
      firstChunkAt = performance.now();
      firstChunkBytes = value.byteLength;
    }
    totalBytes += value.byteLength;
    if (totalBytes >= MP4_PROBE_MAX_BYTES) {
      reachedTarget = true;
      break;
    }
  }

  // 在 reader.cancel() 之前打点，避免取消异步耗时拉低速度
  const transferEndAt = performance.now();
  if (reachedTarget) {
    try {
      await reader.cancel();
    } catch {}
  }

  if (totalBytes === 0) {
    throw new SourceProbeNetworkError('Empty mp4 response');
  }

  return {
    totalBytes,
    measuredBytes: totalBytes - firstChunkBytes,
    firstByteAt: firstChunkAt || responseAt,
    transferEndAt,
  };
}

async function probeMp4WithOffscreenVideo(
  rawUrl: string,
  signal?: AbortSignal,
): Promise<VodProbeResult> {
  throwIfPlaybackCancelled(signal);
  return new Promise<VodProbeResult>((resolve, reject) => {
    const video = document.createElement('video');
    // 与原生 MP4 播放一致：不设 crossOrigin，以 no-cors 验证媒体可达性
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    const startedAt = performance.now();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener('abort', onAbort);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('error', onError);
      try {
        video.pause();
      } catch {}
      video.removeAttribute('src');
      try {
        video.load();
      } catch {}
    };

    const finishResolve = (result: VodProbeResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onLoadedMetadata = () => {
      if (video.videoWidth <= 0 && video.videoHeight <= 0) {
        finishReject(new Error('Unsupported codec: mp4 video track'));
        return;
      }
      const quality = mapDimensionsToQuality(
        video.videoWidth,
        video.videoHeight,
      );
      // no-cors 离屏 video 无法读取精确首字节时间，以 loadedmetadata 耗时作为延迟近似
      const pingTime = Math.max(0, Math.round(performance.now() - startedAt));
      finishResolve({
        quality,
        loadSpeed: '未知',
        pingTime,
      });
    };

    const onError = () => {
      finishReject(new SourceProbeNetworkError('Failed to load mp4 metadata'));
    };

    const onAbort = () => {
      const abortError = new Error('Playback task aborted');
      abortError.name = 'AbortError';
      finishReject(abortError);
    };

    timer = setTimeout(() => {
      finishReject(new SourceProbeNetworkError('Timeout loading mp4 metadata'));
    }, MP4_PROBE_TIMEOUT_MS);

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    video.addEventListener('loadedmetadata', onLoadedMetadata, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.src = rawUrl;
  });
}

async function probeMp4WithMode(
  rawUrl: string,
  useProxy: boolean,
  sourceKey: string,
  signal?: AbortSignal,
): Promise<VodProbeResult> {
  throwIfPlaybackCancelled(signal);
  const url = buildMp4ProbeUrl(rawUrl, useProxy, sourceKey);
  const abortState = createTimedAbortController(signal, MP4_PROBE_TIMEOUT_MS);
  const startedAt = performance.now();

  try {
    let response: Response;
    try {
      response = await fetchSourceProbe(url, {
        cache: 'no-store',
        headers: { Range: `bytes=0-${MP4_PROBE_MAX_BYTES - 1}` },
        signal: abortState.signal,
      });
    } catch (error) {
      throwIfPlaybackCancelled(signal);
      // 直连 MP4 遇到 fetch 网络错（可能是上游缺 CORS 头）时，改用无 crossorigin 的离屏 video 验证
      if (
        !useProxy &&
        !abortState.signal.aborted &&
        isSourceProbeNetworkError(error) &&
        typeof document !== 'undefined'
      ) {
        abortState.cleanup();
        return await probeMp4WithOffscreenVideo(rawUrl, signal);
      }
      throw error;
    }

    const responseAt = performance.now();
    if (!response.ok && response.status !== 206) {
      await response.body?.cancel().catch(() => {});
      throw new SourceProbeNetworkError(
        `Failed to load mp4 sample: ${response.status}`,
      );
    }
    if (isInvalidMediaContentType(response.headers?.get('content-type'))) {
      await response.body?.cancel().catch(() => {});
      throw new SourceProbeNetworkError('Invalid mp4 content type');
    }

    const { measuredBytes, firstByteAt, transferEndAt } = await readProbeBytes(
      response,
      responseAt,
    );
    const pingTime = Math.max(0, Math.round(firstByteAt - startedAt));
    const loadSpeed = computeProbeLoadSpeed({
      bytes: measuredBytes,
      elapsedMs: transferEndAt - firstByteAt,
      minBytes: MP4_PROBE_MIN_SPEED_BYTES,
    });

    return {
      quality: 'MP4',
      loadSpeed,
      pingTime,
    };
  } catch (error) {
    throwIfPlaybackCancelled(signal);
    if ((error as Error)?.name === 'AbortError') {
      throw new SourceProbeNetworkError('Timeout loading mp4 sample');
    }
    throw error instanceof Error
      ? error
      : new Error('Failed to probe mp4 sample');
  } finally {
    abortState.cleanup();
  }
}

async function probeMp4(
  rawUrl: string,
  route: SourcePlaybackRoute,
  sourceKey: string,
  signal?: AbortSignal,
): Promise<VodProbeResult> {
  const useProxy = route.useServerProxy;
  try {
    const result = await probeMp4WithMode(rawUrl, useProxy, sourceKey, signal);
    throwIfPlaybackCancelled(signal);
    reportSourceRouteStat(
      sourceKey,
      useProxy ? 'server' : 'browser',
      true,
      'primary',
    );
    if (!useProxy && sourceKey) {
      clearSourceProxyOverride(sourceKey, rawUrl);
    }
    return result;
  } catch (error) {
    throwIfPlaybackCancelled(signal);
    if (isSourceProbeNetworkError(error))
      reportSourceRouteStat(
        sourceKey,
        useProxy ? 'server' : 'browser',
        false,
        'primary',
      );
    if (
      error instanceof SourceProbeDeferredError ||
      !isSourceProbeNetworkError(error) ||
      !sourceKey ||
      !route.allowAutoFallback
    ) {
      throw error;
    }

    try {
      const result = await probeMp4WithMode(
        rawUrl,
        !useProxy,
        sourceKey,
        signal,
      );
      throwIfPlaybackCancelled(signal);
      reportSourceRouteStat(
        sourceKey,
        useProxy ? 'browser' : 'server',
        true,
        'fallback',
      );
      if (useProxy) clearSourceProxyOverride(sourceKey, rawUrl);
      else rememberSourceServerProxy(sourceKey, rawUrl);
      return result;
    } catch (fallbackError) {
      throwIfPlaybackCancelled(signal);
      if (isSourceProbeNetworkError(fallbackError))
        reportSourceRouteStat(
          sourceKey,
          useProxy ? 'browser' : 'server',
          false,
          'fallback',
        );
      throw fallbackError;
    }
  }
}

const episodeResolveFailures = new WeakSet<object>();

// 逐集取址失败属于详情阶段，统计时与清单、分片的加载失败区分。
export function isEpisodeResolveFailure(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    episodeResolveFailures.has(error)
  );
}

export async function probeVodEpisodeUrl(
  rawUrl: string,
  route: SourcePlaybackRoute,
  sourceKey: string,
  signal?: AbortSignal,
): Promise<VodProbeResult> {
  throwIfPlaybackCancelled(signal);
  let targetUrl = rawUrl;
  if (isLazyEpisodeUrl(rawUrl)) {
    try {
      targetUrl = await resolveLazyEpisodeUrl(sourceKey, rawUrl, {
        probe: true,
        signal,
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null)
        episodeResolveFailures.add(error);
      throw error;
    }
  }

  throwIfPlaybackCancelled(signal);
  if (targetUrl !== rawUrl)
    route = getSourcePlaybackRoute(sourceKey, targetUrl);

  if (isVodM3u8Url(targetUrl)) {
    return getVideoResolutionFromM3u8(targetUrl, route, sourceKey, signal);
  }

  if (isVodMp4Url(targetUrl)) {
    return probeMp4(targetUrl, route, sourceKey, signal);
  }

  throw new Error('Unsupported vod url for probe');
}
