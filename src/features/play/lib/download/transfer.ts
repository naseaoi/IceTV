import { DisplayableError } from '@/lib/user-facing-error';

import type { Asset, Segment } from './playlist';

export class DownloadRequestError extends DisplayableError {
  constructor(readonly status = 0) {
    super(
      status
        ? `视频下载失败（HTTP ${status}）`
        : '视频下载失败，请检查网络后重试',
    );
  }
}

async function network<T>(
  read: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  try {
    return await read();
  } catch {
    signal.throwIfAborted();
    throw new DownloadRequestError();
  }
}

async function request(url: string, signal: AbortSignal, range?: string) {
  const response = await network(
    () => fetch(url, { signal, headers: range ? { Range: range } : undefined }),
    signal,
  );
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new DownloadRequestError(response.status);
  }
  return response;
}

export async function loadManifest(url: string, signal: AbortSignal) {
  const response = await request(url, signal);
  return {
    text: await network(() => response.text(), signal),
    url: response.url || url,
  };
}

function delay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', cancel, { once: true });
  });
}

async function loadBytes(url: string, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await request(url, signal);
      return await network(() => response.arrayBuffer(), signal);
    } catch (error) {
      if (
        !(error instanceof DownloadRequestError) ||
        attempt >= 3 ||
        (error.status && error.status !== 429 && error.status < 500)
      )
        throw error;
      await delay(500 * 2 ** attempt, signal);
    }
  }
}

export type Chunk = {
  data: Uint8Array<ArrayBuffer>;
  completed: number;
  totalBytes?: number;
};

export async function* hlsChunks(
  segments: Segment[],
  controller: AbortController,
  probeFirst: boolean,
): AsyncGenerator<Chunk> {
  const { signal } = controller;
  const keys = new Map<string, Promise<CryptoKey>>();
  async function load(asset: Asset) {
    const { key } = asset;
    if (!key) return new Uint8Array(await loadBytes(asset.url, signal));
    if (!globalThis.crypto?.subtle)
      throw new DisplayableError('当前浏览器环境不支持视频解密');
    let pending = keys.get(key.url);
    if (!pending) {
      pending = loadBytes(key.url, signal).then((raw) =>
        crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['decrypt']),
      );
      keys.set(key.url, pending);
    }
    try {
      const secret = await pending;
      const bytes = await loadBytes(asset.url, signal);
      return new Uint8Array(
        await crypto.subtle.decrypt(
          { name: 'AES-CBC', iv: key.iv },
          secret,
          bytes,
        ),
      );
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof DownloadRequestError) throw error;
      throw new DisplayableError('视频解密失败');
    }
  }

  async function loadSegment(segment: Segment, i: number) {
    const init =
      segment.init && segment.init.url !== segments[i - 1]?.init?.url
        ? await load(segment.init)
        : undefined;
    const data = await load(segment);
    return { init, data };
  }

  // 仅 auto 直连先探首片（含初始化段），避免回落时写入两份数据。
  // 滑动窗口随写盘前进，慢片最多阻塞另外两片，不积压整集。
  const queue: Array<
    Promise<Awaited<ReturnType<typeof loadSegment>> | undefined>
  > = [];
  let next = 0;
  for (let i = 0; i < segments.length; i++) {
    signal.throwIfAborted();
    while (
      queue.length < (probeFirst && !i ? 1 : 3) &&
      next < segments.length
    ) {
      queue.push(
        loadSegment(segments[next], next).catch((error) => {
          controller.abort(error);
          return undefined;
        }),
      );
      next++;
    }
    const result = await queue.shift()!;
    signal.throwIfAborted();
    if (result!.init) yield { data: result!.init, completed: i };
    yield { data: result!.data, completed: i + 1 };
  }
}

export async function* mp4Chunks(
  url: string,
  proxy: boolean,
  signal: AbortSignal,
): AsyncGenerator<Chunk> {
  let offset = 0;
  let totalBytes: number | undefined;
  do {
    // 分片代理对开放 Range 自动封顶，按实际 Content-Range 续取。
    const response = await request(
      url,
      signal,
      proxy || offset ? `bytes=${offset}-` : undefined,
    );
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
      response.headers.get('content-range') ?? '',
    );
    const partial = response.status === 206;
    if (
      !response.body ||
      (partial
        ? !range ||
          Number(range[1]) !== offset ||
          Number(range[2]) < offset ||
          Number(range[2]) >= Number(range[3]) ||
          (totalBytes && totalBytes !== Number(range[3]))
        : offset !== 0)
    ) {
      await response.body?.cancel();
      throw new DownloadRequestError();
    }
    totalBytes = partial
      ? Number(range![3])
      : Number(response.headers.get('content-length')) || undefined;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await network(() => reader.read(), signal);
        if (done) break;
        offset += value.byteLength;
        yield { data: value, completed: 0, totalBytes };
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (!offset || (partial && offset !== Number(range![2]) + 1))
      throw new DownloadRequestError();
  } while (totalBytes && offset < totalBytes);
}
