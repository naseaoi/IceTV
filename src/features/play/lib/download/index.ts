import {
  buildVodProxyUrl,
  buildVodSegmentProxyUrl,
  isVodMp4Url,
} from '@/features/play/lib/vodProxyUrl';
import { waitForSharedLoad } from '@/lib/concurrency';
import { resolveSourcePlaybackRoute } from '@/lib/proxy-modes';
import { DisplayableError } from '@/lib/user-facing-error';

import { highestVariant, mediaUrl, parseMedia } from './playlist';
import {
  type DownloadSinkFactory,
  prepareDownloadSink,
  sanitizeFileBaseName,
} from './sink';
import {
  DownloadRequestError,
  hlsChunks,
  loadManifest,
  mp4Chunks,
} from './transfer';

export type { DownloadSink, DownloadSinkFactory } from './sink';
export { prepareDownloadSink, sanitizeFileBaseName } from './sink';

export type DownloadRoute = 'direct' | 'proxy';
export interface DownloadProgress {
  route: DownloadRoute;
  completed: number;
  total: number;
  bytes: number;
  totalBytes?: number;
}
export interface DownloadOptions {
  url: string;
  sourceKey: string;
  fileBaseName: string;
  allowProxy: boolean;
  proxyPaused?: boolean;
  adFilterEnabled: boolean;
  signal: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
  sinkFactory?: DownloadSinkFactory;
}

async function plan(
  options: DownloadOptions,
  route: DownloadRoute,
  relay: boolean,
  signal: AbortSignal,
) {
  const { sourceKey, adFilterEnabled } = options;
  const context = { sourceKey, playbackRequestMode: 'initial' as const };
  const rawUrl = mediaUrl(options.url);
  const proxy = route === 'proxy';
  const base = sanitizeFileBaseName(options.fileBaseName);
  if (isVodMp4Url(rawUrl)) {
    return {
      fileName: `${base}.mp4`,
      url: proxy ? buildVodSegmentProxyUrl({ ...context, rawUrl }) : rawUrl,
    };
  }
  let url = buildVodProxyUrl({
    ...context,
    rawUrl,
    useServerProxy: proxy,
    directManifest: !proxy && !relay,
  });
  for (let depth = 0; depth < 4; depth++) {
    const manifest = await loadManifest(url, signal);
    // 代理清单已按最终上游地址重写，保留子清单、分片和密钥的签名。
    const variant = highestVariant(manifest.text, manifest.url);
    if (variant) {
      url = variant;
      continue;
    }
    const segments = parseMedia(
      manifest.text,
      manifest.url,
      sourceKey,
      adFilterEnabled,
    );
    const ext = segments.some((segment) => segment.init) ? 'mp4' : 'ts';
    return { fileName: `${base}.${ext}`, segments };
  }
  throw new DisplayableError('视频清单嵌套过多');
}

async function start(options: DownloadOptions, inspect: boolean) {
  const { sourceKey, url, signal, allowProxy, proxyPaused } = options;
  const policy = await waitForSharedLoad(
    () => resolveSourcePlaybackRoute(sourceKey, url),
    signal,
  );
  // 下载总是重新探测 auto，不沿用播放时记住的代理线路。
  const auto = policy.allowAutoFallback;
  const relay = !auto && !policy.useServerProxy && !policy.directManifest;
  let route: DownloadRoute =
    !auto && policy.useServerProxy ? 'proxy' : 'direct';
  for (;;) {
    signal.throwIfAborted();
    if (route === 'proxy') {
      if (proxyPaused) throw new DisplayableError('服务器中转流量已暂停');
      if (!allowProxy) throw new DisplayableError('站点未开放代理下载');
    }
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      const result = await plan(options, route, relay, controller.signal);
      const total = result.segments?.length ?? 1;
      if (!inspect)
        options.onProgress?.({ route, total, completed: 0, bytes: 0 });
      const probeFirst = auto && route === 'direct';
      const stream = result.segments
        ? hlsChunks(result.segments, controller, probeFirst)
        : mp4Chunks(result.url, route === 'proxy', controller.signal);
      const first = inspect ? undefined : await stream.next();
      return {
        fileName: result.fileName,
        route,
        total,
        stream,
        first,
        controller,
        abort,
      };
    } catch (error) {
      signal.removeEventListener('abort', abort);
      controller.abort();
      signal.throwIfAborted();
      if (
        !(error instanceof DownloadRequestError) ||
        !auto ||
        route === 'proxy'
      )
        throw error;
      if (proxyPaused)
        throw new DisplayableError('直连下载失败，服务器中转流量已暂停');
      if (!allowProxy)
        throw new DisplayableError('直连下载失败，站点未开放代理下载');
      route = 'proxy';
    }
  }
}

// 可在点击前预查 HLS 的实际扩展名，文件选择器打开后浏览器不允许改名。
export async function resolveDownloadFileName(
  options: DownloadOptions,
): Promise<string> {
  const { fileName, abort } = await start(options, true);
  options.signal.removeEventListener('abort', abort);
  return fileName;
}

export async function downloadVodEpisode(
  options: DownloadOptions,
): Promise<{ fileName: string; bytes: number; route: DownloadRoute }> {
  const { signal, onProgress } = options;
  signal.throwIfAborted();
  const factory =
    options.sinkFactory ??
    (await prepareDownloadSink(
      `${sanitizeFileBaseName(options.fileBaseName)}.${isVodMp4Url(options.url) ? 'mp4' : 'ts'}`,
    ));
  const { fileName, route, total, stream, first, controller, abort } =
    await start(options, false);
  let bytes = 0;
  let totalBytes: number | undefined;
  try {
    controller.signal.throwIfAborted();
    const sink = await factory(fileName);
    try {
      let item = first!;
      while (!item.done) {
        controller.signal.throwIfAborted();
        const { data, completed } = item.value;
        totalBytes = item.value.totalBytes;
        await sink.write(data);
        bytes += data.byteLength;
        controller.signal.throwIfAborted();
        onProgress?.({ route, total, completed, bytes, totalBytes });
        item = await stream.next();
      }
      controller.signal.throwIfAborted();
      await sink.close();
    } catch (error) {
      controller.abort();
      await sink.abort().catch(() => {});
      throw error;
    }
    if (isVodMp4Url(options.url))
      onProgress?.({ route, total, completed: total, bytes, totalBytes });
    return { fileName, route, bytes };
  } finally {
    signal.removeEventListener('abort', abort);
    controller.abort();
    await stream.return(undefined);
  }
}
