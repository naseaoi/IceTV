import {
  createFragmentMemoryCache,
  withFragmentMemoryCache,
} from '@/features/play/lib/fragmentMemoryCache';
import type { PreloadFetcher } from '@/features/play/lib/preloadSegment';
import { createVodForwardPrefetchController } from '@/features/play/lib/vodForwardPrefetch';

const BASE = 'https://ipfs.ppnix.com/video/';
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

type MockFragment = {
  type?: string;
  sn: number | string;
  level: number;
  url: string;
  bitrateTest?: boolean;
  gap?: boolean;
  byteRange?: number[];
  byteRangeStartOffset?: number;
  byteRangeEndOffset?: number;
};

function makeFrag(
  sn: number,
  overrides: Partial<MockFragment> = {},
): MockFragment {
  return {
    type: 'main',
    sn,
    level: 0,
    url: `${BASE}seg-${sn}.ts`,
    ...overrides,
  };
}

function makeLevel(
  fragments: MockFragment[],
  options: { live?: boolean; startSN?: number } = {},
) {
  return {
    details: {
      live: options.live ?? false,
      startSN: options.startSN ?? 0,
      fragments,
    },
  };
}

type StreamHandle = {
  push: (chunk: Uint8Array) => void;
  close: () => void;
  cancelSpy: jest.Mock;
};

function createControllableBody(): {
  body: ReadableStream<Uint8Array>;
  stream: StreamHandle;
} {
  const pendingReads: Array<
    (result: { done: boolean; value?: Uint8Array }) => void
  > = [];
  const queue: Array<{ done: boolean; value?: Uint8Array }> = [];
  const cancelSpy = jest.fn(async () => {
    while (pendingReads.length > 0) {
      pendingReads.shift()?.({ done: true });
    }
  });

  const enqueue = (item: { done: boolean; value?: Uint8Array }) => {
    const waiter = pendingReads.shift();
    if (waiter) waiter(item);
    else queue.push(item);
  };

  const body = {
    getReader: () => ({
      read: () =>
        queue.length > 0
          ? Promise.resolve(queue.shift()!)
          : new Promise<{ done: boolean; value?: Uint8Array }>((resolve) => {
              pendingReads.push(resolve);
            }),
      cancel: cancelSpy,
    }),
    cancel: cancelSpy,
  } as unknown as ReadableStream<Uint8Array>;

  return {
    body,
    stream: {
      push: (chunk) => enqueue({ done: false, value: chunk }),
      close: () => enqueue({ done: true }),
      cancelSpy,
    },
  };
}

type PendingRequest = {
  url: string;
  signal: AbortSignal;
  resolveBytes: (bytes: number, status?: number) => void;
  resolveStream: (headers?: Record<string, string>) => StreamHandle;
  fail: (error?: Error) => void;
};

function createControlledFetcher() {
  const requests: PendingRequest[] = [];
  const requestedUrls: string[] = [];

  const fetcher: PreloadFetcher = (url, init) => {
    requestedUrls.push(url);
    const signal = init.signal as AbortSignal;
    return new Promise((resolve, reject) => {
      const entry: PendingRequest = {
        url,
        signal,
        resolveBytes: (bytes, status = 200) => {
          const data = new Uint8Array(bytes);
          for (let i = 0; i < bytes; i += 1) data[i] = (i * 13 + 7) % 251;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            url,
            headers: {
              get: (name: string) =>
                name.toLowerCase() === 'content-length' ? String(bytes) : null,
            },
            text: async () => '',
            arrayBuffer: async () => data.buffer,
          });
        },
        resolveStream: (extraHeaders = {}) => {
          const { body, stream } = createControllableBody();
          const headers = new Map(
            Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), v]),
          );
          resolve({
            ok: true,
            status: 200,
            url,
            body,
            headers: {
              get: (name: string) => headers.get(name.toLowerCase()) ?? null,
            },
            text: async () => '',
            arrayBuffer: async () => new ArrayBuffer(0),
          });
          return stream;
        },
        fail: (error = new Error('network error')) => reject(error),
      };
      requests.push(entry);
      signal.addEventListener('abort', () => reject(new Error('aborted')), {
        once: true,
      });
    });
  };

  return { fetcher, requests, requestedUrls };
}

function createBaseLoader() {
  const baseLoads: string[] = [];
  class BaseLoader {
    stats = {
      aborted: false,
      loaded: 0,
      retry: 0,
      total: 0,
      chunkCount: 0,
      bwEstimate: 0,
      loading: { start: 0, first: 0, end: 0 },
      parsing: { start: 0, end: 0 },
      buffering: { start: 0, first: 0, end: 0 },
    };
    load(context: { url: string }) {
      baseLoads.push(context.url);
    }
  }
  return { BaseLoader, baseLoads };
}

function setConnection(
  value: { saveData?: boolean; effectiveType?: string } | undefined,
) {
  Object.defineProperty(navigator, 'connection', {
    configurable: true,
    value,
  });
}

describe('vodForwardPrefetch', () => {
  afterEach(() => {
    setConnection(undefined);
    jest.useRealTimers();
  });

  it('首片下载成功前不预取，且仅主轨完整分片成功才启用', () => {
    const fragments = Array.from({ length: 6 }, (_, i) => makeFrag(i));
    const hls = { levels: [makeLevel(fragments)] };
    const { fetcher, requestedUrls } = createControlledFetcher();
    const controller = createVodForwardPrefetchController({
      hls,
      lookahead: 2,
      cache: createFragmentMemoryCache(),
      fetcher,
    });

    controller.handleFragmentLoading({ frag: fragments[0] });
    expect(requestedUrls).toEqual([]);

    controller.handleFragmentLoaded({
      frag: {
        type: 'main',
        sn: 'initSegment',
        level: 0,
        url: `${BASE}init.mp4`,
      },
    });
    controller.handleFragmentLoaded({ frag: makeFrag(0, { type: 'audio' }) });
    controller.handleFragmentLoaded({ frag: fragments[0], part: { index: 0 } });
    controller.handleFragmentLoaded({
      frag: makeFrag(0, { bitrateTest: true }),
    });
    controller.handleFragmentLoading({ frag: fragments[0] });
    expect(requestedUrls).toEqual([]);

    controller.handleFragmentLoaded({ frag: fragments[0] });
    controller.handleFragmentLoading({ frag: fragments[1] });
    expect(requestedUrls).toEqual([`${BASE}seg-2.ts`, `${BASE}seg-3.ts`]);
  });

  it('窗口为后两片并行预取，已在缓存或已在途的不重复发起', async () => {
    const fragments = Array.from({ length: 6 }, (_, i) => makeFrag(i));
    const hls = { levels: [makeLevel(fragments)] };
    const cache = createFragmentMemoryCache();
    const { fetcher, requests, requestedUrls } = createControlledFetcher();
    const controller = createVodForwardPrefetchController({
      hls,
      lookahead: 2,
      cache,
      fetcher,
    });

    controller.handleFragmentLoaded({ frag: fragments[0] });
    controller.handleFragmentLoading({ frag: fragments[1] });
    expect(requestedUrls).toEqual([`${BASE}seg-2.ts`, `${BASE}seg-3.ts`]);

    controller.handleFragmentLoading({ frag: fragments[1] });
    expect(requestedUrls).toHaveLength(2);

    requests[0].resolveBytes(64);
    await flush();
    expect(cache.has(`${BASE}seg-2.ts`)).toBe(true);

    controller.handleFragmentLoading({ frag: fragments[2] });
    expect(requestedUrls).toEqual([
      `${BASE}seg-2.ts`,
      `${BASE}seg-3.ts`,
      `${BASE}seg-4.ts`,
    ]);
    expect(requests[1].signal.aborted).toBe(false);
  });

  it('倒数第二片与最后一片边界仅预取可用分片，保留最后一片在途', () => {
    const fragments = Array.from({ length: 4 }, (_, i) => makeFrag(i));
    const hls = { levels: [makeLevel(fragments)] };
    const { fetcher, requests, requestedUrls } = createControlledFetcher();
    const controller = createVodForwardPrefetchController({
      hls,
      lookahead: 2,
      cache: createFragmentMemoryCache(),
      fetcher,
    });

    controller.handleFragmentLoaded({ frag: fragments[0] });
    // 倒数第二片 seg-2：后面只有 seg-3
    controller.handleFragmentLoading({ frag: fragments[2] });
    expect(requestedUrls).toEqual([`${BASE}seg-3.ts`]);

    // 最后一片 seg-3：不新发请求，且保留 seg-3 在途
    controller.handleFragmentLoading({ frag: fragments[3] });
    expect(requestedUrls).toEqual([`${BASE}seg-3.ts`]);
    expect(requests[0].signal.aborted).toBe(false);
  });

  it('跳转与切档后取消窗外在途、移除本控制器残留缓存，且保留当前片与他人写入条目', async () => {
    const level0 = Array.from({ length: 10 }, (_, i) => makeFrag(i));
    const level1 = Array.from({ length: 10 }, (_, i) =>
      makeFrag(i, { level: 1, url: `${BASE}720p/seg-${i}.ts` }),
    );
    const hls = { levels: [makeLevel(level0), makeLevel(level1)] };
    const cache = createFragmentMemoryCache();
    const nextEpisodeUrl = 'https://ipfs.ppnix.com/ep2/seg-0.ts';
    cache.put(nextEpisodeUrl, {
      data: new Uint8Array(64),
      complete: true,
      totalBytes: 64,
      ttfbMs: 50,
      transferMs: 50,
    });

    const { fetcher, requests, requestedUrls } = createControlledFetcher();
    const controller = createVodForwardPrefetchController({
      hls,
      lookahead: 2,
      cache,
      fetcher,
    });

    controller.handleFragmentLoaded({ frag: level0[0] });
    controller.handleFragmentLoading({ frag: level0[1] });
    // seg-2 完成写缓存，seg-3 仍在途
    requests[0].resolveBytes(128);
    await flush();
    expect(cache.has(`${BASE}seg-2.ts`)).toBe(true);

    // 跳到 seg-3：seg-2 离开 [3, 5] 立即从缓存移除；当前片 seg-3 在途保留；下一集缓存不动
    controller.handleFragmentLoading({ frag: level0[3] });
    expect(cache.has(`${BASE}seg-2.ts`)).toBe(false);
    expect(cache.has(nextEpisodeUrl)).toBe(true);
    expect(requests[1].signal.aborted).toBe(false);
    expect(requestedUrls.slice(2)).toEqual([
      `${BASE}seg-4.ts`,
      `${BASE}seg-5.ts`,
    ]);

    // 让 seg-4 完成入缓存，随后跳到 seg-4：当前片 N（seg-4）应保留在缓存中不被驱逐
    requests[2].resolveBytes(128);
    await flush();
    controller.handleFragmentLoading({ frag: level0[4] });
    expect(cache.has(`${BASE}seg-4.ts`)).toBe(true);

    // 切档到 level 1 的 seg-4：旧档 seg-4 缓存被移除，旧档在途全部取消，下一集缓存仍保留
    controller.handleFragmentLoading({ frag: level1[4] });
    expect(cache.has(`${BASE}seg-4.ts`)).toBe(false);
    expect(cache.has(nextEpisodeUrl)).toBe(true);
    expect(requests[1].signal.aborted).toBe(true);
    expect(requests[3].signal.aborted).toBe(true);
    expect(requestedUrls.slice(4)).toEqual([
      `${BASE}seg-6.ts`,
      `${BASE}720p/seg-5.ts`,
      `${BASE}720p/seg-6.ts`,
    ]);
  });

  it('首字节挂死时按 fragLoadPolicy 首字节超时回退，而非等满 20 秒', async () => {
    jest.useFakeTimers();
    const fragments = Array.from({ length: 6 }, (_, i) => makeFrag(i));
    const hls = {
      config: {
        fragLoadPolicy: {
          default: { maxTimeToFirstByteMs: 10_000, maxLoadTimeMs: 120_000 },
        },
      },
      levels: [makeLevel(fragments)],
    };
    const cache = createFragmentMemoryCache();
    const { fetcher, requests } = createControlledFetcher();
    const controller = createVodForwardPrefetchController({
      hls,
      lookahead: 2,
      cache,
      fetcher,
    });
    const { BaseLoader, baseLoads } = createBaseLoader();
    const MemoryLoader = withFragmentMemoryCache(BaseLoader as any, { cache });

    controller.handleFragmentLoaded({ frag: fragments[0] });
    controller.handleFragmentLoading({ frag: fragments[1] });
    expect(requests).toHaveLength(2);

    const callbacks = {
      onSuccess: jest.fn(),
      onError: jest.fn(),
      onTimeout: jest.fn(),
      onAbort: jest.fn(),
    };
    new MemoryLoader({}).load(
      { frag: fragments[2], url: fragments[2].url, headers: {} },
      { timeout: 120_000 },
      callbacks,
    );

    jest.advanceTimersByTime(9_999);
    await flushMicrotasks();
    expect(requests[0].signal.aborted).toBe(false);
    expect(baseLoads).toEqual([]);

    // 到达 10 秒首字节超时即中止、注销在途并回退原 loader
    jest.advanceTimersByTime(1);
    await flushMicrotasks();
    expect(requests[0].signal.aborted).toBe(true);
    expect(cache.hasInFlight(fragments[2].url)).toBe(false);
    expect(baseLoads).toEqual([fragments[2].url]);
    expect(callbacks.onSuccess).not.toHaveBeenCalled();
  });

  it('首字节后慢速流式下载超过 20 秒仍可成功交付，且等待期间同步进度', async () => {
    jest.useFakeTimers();
    const fragments = Array.from({ length: 6 }, (_, i) => makeFrag(i));
    const hls = {
      config: {
        fragLoadPolicy: {
          default: { maxTimeToFirstByteMs: 10_000, maxLoadTimeMs: 120_000 },
        },
      },
      levels: [makeLevel(fragments)],
    };
    const cache = createFragmentMemoryCache();
    const { fetcher, requests } = createControlledFetcher();
    const controller = createVodForwardPrefetchController({
      hls,
      lookahead: 2,
      cache,
      fetcher,
    });
    const { BaseLoader, baseLoads } = createBaseLoader();
    const MemoryLoader = withFragmentMemoryCache(BaseLoader as any, { cache });

    controller.handleFragmentLoaded({ frag: fragments[0] });
    controller.handleFragmentLoading({ frag: fragments[1] });
    const startAt = performance.now();

    const loader = new MemoryLoader({}) as unknown as {
      stats: {
        loaded: number;
        total: number;
        loading: { start: number; first: number; end: number };
      };
      load: (...args: unknown[]) => void;
    };
    const callbacks = {
      onSuccess: jest.fn(),
      onError: jest.fn(),
      onTimeout: jest.fn(),
      onProgress: jest.fn(),
    };
    loader.load(
      { frag: fragments[2], url: fragments[2].url, headers: {} },
      { timeout: 120_000 },
      callbacks,
    );
    expect(loader.stats.loading.start).toBe(startAt);
    expect(loader.stats.loading.first).toBe(0);
    expect(loader.stats.loaded).toBe(0);

    // 2 秒后收到响应头
    jest.advanceTimersByTime(2_000);
    const stream = requests[0].resolveStream();
    await flushMicrotasks();
    expect(loader.stats.loading.first).toBe(startAt + 2_000);
    expect(loader.stats.loading.start).toBeLessThanOrEqual(
      loader.stats.loading.first,
    );

    // 15 秒推送第一块 600B
    jest.advanceTimersByTime(13_000);
    const chunk1 = new Uint8Array(600).fill(1);
    stream.push(chunk1);
    await flushMicrotasks();
    expect(loader.stats.loaded).toBe(600);

    // 28 秒（已超过旧的 20 秒整片超时）推送第二块 400B 并结束流
    jest.advanceTimersByTime(13_000);
    const chunk2 = new Uint8Array(400).fill(2);
    stream.push(chunk2);
    stream.close();
    await flushMicrotasks();

    expect(requests[0].signal.aborted).toBe(false);
    expect(baseLoads).toEqual([]);
    expect(callbacks.onSuccess).toHaveBeenCalledTimes(1);
    const delivered = new Uint8Array(
      callbacks.onSuccess.mock.calls[0][0].data as ArrayBuffer,
    );
    expect(delivered.byteLength).toBe(1_000);
    expect(delivered[0]).toBe(1);
    expect(delivered[600]).toBe(2);
    expect(loader.stats.loading.first - loader.stats.loading.start).toBeCloseTo(
      2_000,
      5,
    );
    expect(loader.stats.loading.end - loader.stats.loading.first).toBeCloseTo(
      26_000,
      5,
    );
  });

  it('流式读取超过单片上限立即取消 reader 且不写入缓存', async () => {
    const fragments = Array.from({ length: 4 }, (_, i) => makeFrag(i));
    const hls = { levels: [makeLevel(fragments)] };
    const cache = createFragmentMemoryCache();
    const { fetcher, requests } = createControlledFetcher();
    const controller = createVodForwardPrefetchController({
      hls,
      lookahead: 2,
      cache,
      fetcher,
      maxBytes: 100,
    });

    controller.handleFragmentLoaded({ frag: fragments[0] });
    controller.handleFragmentLoading({ frag: fragments[1] });
    const stream = requests[0].resolveStream();
    await flush();

    stream.push(new Uint8Array(60));
    stream.push(new Uint8Array(60));
    await flush();

    expect(stream.cancelSpy).toHaveBeenCalled();
    expect(cache.has(`${BASE}seg-2.ts`)).toBe(false);
  });

  it('正式请求等待在途预取结果且全程只下载一次，预取失败后本窗口不重试并回退原 loader', async () => {
    const fragments = Array.from({ length: 6 }, (_, i) => makeFrag(i));
    const hls = { levels: [makeLevel(fragments)] };
    const cache = createFragmentMemoryCache();
    const { fetcher, requests, requestedUrls } = createControlledFetcher();
    const controller = createVodForwardPrefetchController({
      hls,
      lookahead: 2,
      cache,
      fetcher,
    });
    const { BaseLoader, baseLoads } = createBaseLoader();
    const MemoryLoader = withFragmentMemoryCache(BaseLoader as any, { cache });

    controller.handleFragmentLoaded({ frag: fragments[0] });
    controller.handleFragmentLoading({ frag: fragments[1] });
    expect(requestedUrls).toEqual([`${BASE}seg-2.ts`, `${BASE}seg-3.ts`]);

    const callbacks2 = {
      onSuccess: jest.fn(),
      onError: jest.fn(),
      onTimeout: jest.fn(),
      onAbort: jest.fn(),
      onProgress: jest.fn(),
    };
    new MemoryLoader({}).load(
      { frag: fragments[2], url: fragments[2].url, headers: {} },
      { timeout: 30_000 },
      callbacks2,
    );
    controller.handleFragmentLoading({ frag: fragments[2] });
    expect(requests[0].signal.aborted).toBe(false);
    expect(requestedUrls).toEqual([
      `${BASE}seg-2.ts`,
      `${BASE}seg-3.ts`,
      `${BASE}seg-4.ts`,
    ]);

    requests[0].resolveBytes(256);
    await flush();
    expect(callbacks2.onSuccess).toHaveBeenCalledTimes(1);
    expect(baseLoads).toEqual([]);
    expect(cache.has(`${BASE}seg-2.ts`)).toBe(false);

    requests[1].fail(new Error('502'));
    await flush();
    controller.handleFragmentLoading({ frag: fragments[2] });
    expect(requestedUrls).toEqual([
      `${BASE}seg-2.ts`,
      `${BASE}seg-3.ts`,
      `${BASE}seg-4.ts`,
    ]);

    new MemoryLoader({}).load(
      { frag: fragments[3], url: fragments[3].url, headers: {} },
      { timeout: 30_000 },
      { onSuccess: jest.fn(), onError: jest.fn(), onTimeout: jest.fn() },
    );
    expect(baseLoads).toEqual([`${BASE}seg-3.ts`]);
  });

  it('慢网、saveData、代理地址、字节范围、LL-HLS part、初始化段、测速分片、直播均不预取', () => {
    const fragments = Array.from({ length: 6 }, (_, i) => makeFrag(i));
    const liveHls = { levels: [makeLevel(fragments, { live: true })] };
    const { fetcher, requestedUrls } = createControlledFetcher();

    // 1. 直播
    const liveCtrl = createVodForwardPrefetchController({
      hls: liveHls,
      lookahead: 2,
      cache: createFragmentMemoryCache(),
      fetcher,
    });
    liveCtrl.handleFragmentLoaded({ frag: fragments[0] });
    liveCtrl.handleFragmentLoading({ frag: fragments[1] });
    expect(requestedUrls).toEqual([]);

    // 2. saveData 与慢网（slow-2g / 2g / 3g）
    const vodHls = { levels: [makeLevel(fragments)] };
    const vodCtrl = createVodForwardPrefetchController({
      hls: vodHls,
      lookahead: 2,
      cache: createFragmentMemoryCache(),
      fetcher,
    });
    vodCtrl.handleFragmentLoaded({ frag: fragments[0] });
    setConnection({ saveData: true });
    vodCtrl.handleFragmentLoading({ frag: fragments[1] });
    for (const effectiveType of ['slow-2g', '2g', '3g']) {
      setConnection({ saveData: false, effectiveType });
      vodCtrl.handleFragmentLoading({ frag: fragments[1] });
    }
    expect(requestedUrls).toEqual([]);
    setConnection({ saveData: false, effectiveType: '4g' });

    // 3. 混合跳过项：代理地址、字节范围
    const specialFragments = [
      makeFrag(0),
      makeFrag(1),
      makeFrag(2, {
        url: 'http://localhost/api/proxy/segment?url=https%3A%2F%2Fipfs.ppnix.com%2Fseg-2.ts',
      }),
      makeFrag(3, { byteRange: [0, 1024] }),
    ];
    const specialCtrl = createVodForwardPrefetchController({
      hls: { levels: [makeLevel(specialFragments)] },
      lookahead: 2,
      cache: createFragmentMemoryCache(),
      fetcher,
    });
    specialCtrl.handleFragmentLoaded({ frag: specialFragments[0] });
    specialCtrl.handleFragmentLoading({ frag: specialFragments[1] });
    expect(requestedUrls).toEqual([]);

    // 4. 当前分片为代理地址、字节范围、part、initSegment、bitrateTest、非 main
    const proxyHls = {
      levels: [
        makeLevel([
          makeFrag(0),
          makeFrag(1, {
            url: 'https://app.example/api/proxy/segment?url=https%3A%2F%2Fipfs.ppnix.com%2F1.ts',
          }),
          makeFrag(2),
          makeFrag(3),
        ]),
      ],
    };
    const proxyCtrl = createVodForwardPrefetchController({
      hls: proxyHls,
      lookahead: 2,
      cache: createFragmentMemoryCache(),
      fetcher,
    });
    proxyCtrl.handleFragmentLoaded({
      frag: proxyHls.levels[0].details.fragments[0],
    });
    proxyCtrl.handleFragmentLoading({
      frag: proxyHls.levels[0].details.fragments[1],
    });
    expect(requestedUrls).toEqual([]);

    vodCtrl.handleFragmentLoading({
      frag: makeFrag(1, { byteRangeStartOffset: 0, byteRangeEndOffset: 100 }),
    });
    vodCtrl.handleFragmentLoading({ frag: fragments[1], part: { index: 0 } });
    vodCtrl.handleFragmentLoading({
      frag: {
        type: 'main',
        sn: 'initSegment',
        level: 0,
        url: `${BASE}init.mp4`,
      },
    });
    vodCtrl.handleFragmentLoading({ frag: makeFrag(1, { bitrateTest: true }) });
    vodCtrl.handleFragmentLoading({ frag: makeFrag(1, { type: 'audio' }) });
    expect(requestedUrls).toEqual([]);

    // 4g 下合法点播分片正常预取
    vodCtrl.handleFragmentLoading({ frag: fragments[1] });
    expect(requestedUrls).toEqual([`${BASE}seg-2.ts`, `${BASE}seg-3.ts`]);
  });

  it('reset 与 dispose 后取消在途、移除本控制器缓存且释放后不再发请求', async () => {
    const fragments = Array.from({ length: 6 }, (_, i) => makeFrag(i));
    const hls = { levels: [makeLevel(fragments)] };
    const cache = createFragmentMemoryCache();
    const otherUrl = 'https://ipfs.ppnix.com/other/seg-0.ts';
    cache.put(otherUrl, {
      data: new Uint8Array(32),
      complete: true,
      totalBytes: 32,
      ttfbMs: 10,
      transferMs: 10,
    });
    const { fetcher, requests, requestedUrls } = createControlledFetcher();
    const controller = createVodForwardPrefetchController({
      hls,
      lookahead: 2,
      cache,
      fetcher,
    });

    controller.handleFragmentLoaded({ frag: fragments[0] });
    controller.handleFragmentLoading({ frag: fragments[1] });
    requests[0].resolveBytes(64);
    await flush();
    expect(cache.has(`${BASE}seg-2.ts`)).toBe(true);
    expect(cache.hasInFlight(`${BASE}seg-3.ts`)).toBe(true);

    // reset 取消在途、移除自身缓存、保留他人缓存并重置启用态
    controller.reset();
    expect(requests[1].signal.aborted).toBe(true);
    expect(cache.has(`${BASE}seg-2.ts`)).toBe(false);
    expect(cache.hasInFlight(`${BASE}seg-3.ts`)).toBe(false);
    expect(cache.has(otherUrl)).toBe(true);

    controller.handleFragmentLoading({ frag: fragments[2] });
    expect(requestedUrls).toHaveLength(2);

    controller.handleFragmentLoaded({ frag: fragments[2] });
    controller.handleFragmentLoading({ frag: fragments[3] });
    requests[2].resolveBytes(64);
    await flush();
    expect(cache.has(`${BASE}seg-4.ts`)).toBe(true);

    // dispose 永久释放并清理自身缓存与在途
    controller.dispose();
    expect(requests[3].signal.aborted).toBe(true);
    expect(cache.has(`${BASE}seg-4.ts`)).toBe(false);
    expect(cache.hasInFlight(`${BASE}seg-5.ts`)).toBe(false);
    expect(cache.has(otherUrl)).toBe(true);

    controller.handleFragmentLoaded({ frag: fragments[4] });
    controller.handleFragmentLoading({ frag: fragments[4] });
    expect(requestedUrls).toHaveLength(4);
  });
});
