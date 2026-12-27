import { ReadableStream } from 'node:stream/web';
import { TextDecoder, TextEncoder } from 'node:util';

import {
  clearPlaybackSearchStreams,
  PlaybackSearchError,
  sortResultsBySourceOrder,
  subscribePlaybackSearch,
} from '@/lib/search-stream.client';
import type { SearchResult } from '@/lib/types';

if (typeof globalThis.TextDecoder === 'undefined') {
  Object.assign(globalThis, { TextDecoder, TextEncoder });
}

const encoder = new TextEncoder();

function video(source: string, id = `${source}-id`): SearchResult {
  return {
    id,
    title: '测试剧',
    poster: '',
    episodes: [`https://${source}.example/1.m3u8`],
    episodes_titles: ['第1集'],
    source,
    source_name: source.toUpperCase(),
    year: '2026',
  };
}

function encodeEvent(event: Record<string, unknown>): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
}

function createControlledSseResponse(signal?: AbortSignal) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      signal?.addEventListener(
        'abort',
        () => {
          if (closed) return;
          closed = true;
          try {
            ctrl.error(new DOMException('aborted', 'AbortError'));
          } catch {}
        },
        { once: true },
      );
    },
    cancel() {
      closed = true;
    },
  });
  return {
    response: {
      ok: true,
      status: 200,
      body,
    } as unknown as Response,
    push(event: Record<string, unknown>) {
      if (closed) return;
      controller.enqueue(encodeEvent(event));
    },
    close() {
      if (closed) return;
      closed = true;
      controller.close();
    },
    error(err: Error) {
      if (closed) return;
      closed = true;
      controller.error(err);
    },
  };
}

function signIn(username = 'alice') {
  document.cookie = `auth_meta=${encodeURIComponent(
    JSON.stringify({ username }),
  )}`;
}

const originalFetch = global.fetch;

beforeEach(() => {
  clearPlaybackSearchStreams();
  signIn('alice');
});

afterEach(() => {
  clearPlaybackSearchStreams();
  global.fetch = originalFetch;
  jest.useRealTimers();
});

describe('search-stream.client', () => {
  it('同账号同关键词共享在途任务，后来订阅者先收已到达回放再收后续', async () => {
    const controls: ReturnType<typeof createControlledSseResponse>[] = [];
    global.fetch = jest.fn((_input, init) => {
      const ctrl = createControlledSseResponse(init?.signal ?? undefined);
      controls.push(ctrl);
      return Promise.resolve(ctrl.response);
    }) as unknown as typeof fetch;

    const firstReceived: string[] = [];
    const firstStarts: string[][] = [];
    const firstTask = subscribePlaybackSearch('三体', {
      onStart: ({ sourceOrder }) => firstStarts.push(sourceOrder),
      onSourceResult: ({ source }) => firstReceived.push(source),
    });

    await Promise.resolve();
    expect(global.fetch).toHaveBeenCalledTimes(1);

    controls[0].push({
      type: 'start',
      query: '三体',
      totalSources: 2,
      sources: ['slow', 'fast'],
    });
    controls[0].push({
      type: 'source_result',
      source: 'fast',
      results: [video('fast')],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(firstStarts).toEqual([['slow', 'fast']]);
    expect(firstReceived).toEqual(['fast']);

    // 第二个订阅者加入：只发一次请求，先收到 start + fast 回放，再收到后续 slow
    const secondEvents: string[] = [];
    const secondTask = subscribePlaybackSearch('  三体 ', {
      onStart: ({ sourceOrder }) =>
        secondEvents.push(`start:${sourceOrder.join(',')}`),
      onSourceResult: ({ source }) => secondEvents.push(`result:${source}`),
    });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(secondEvents).toEqual(['start:slow,fast', 'result:fast']);

    controls[0].push({
      type: 'source_result',
      source: 'slow',
      results: [video('slow')],
    });
    controls[0].push({
      type: 'complete',
      totalResults: 2,
      completedSources: 2,
    });
    controls[0].close();

    const [firstResult, secondResult] = await Promise.all([
      firstTask,
      secondTask,
    ]);
    expect(secondEvents).toEqual([
      'start:slow,fast',
      'result:fast',
      'result:slow',
    ]);
    expect(firstResult.truncated).toBe(false);
    expect(secondResult.sourceOrder).toEqual(['slow', 'fast']);
    expect(
      sortResultsBySourceOrder(
        secondResult.results,
        secondResult.sourceOrder,
      ).map((item) => item.source),
    ).toEqual(['slow', 'fast']);
  });

  it('不同账号同关键词互不共享请求', async () => {
    const controls: ReturnType<typeof createControlledSseResponse>[] = [];
    global.fetch = jest.fn((_input, init) => {
      const ctrl = createControlledSseResponse(init?.signal ?? undefined);
      controls.push(ctrl);
      return Promise.resolve(ctrl.response);
    }) as unknown as typeof fetch;

    const taskA = subscribePlaybackSearch('三体');
    signIn('bob');
    const taskB = subscribePlaybackSearch('三体');

    expect(global.fetch).toHaveBeenCalledTimes(2);
    controls.forEach((ctrl) => {
      ctrl.push({ type: 'start', totalSources: 0, sources: [] });
      ctrl.push({ type: 'complete', totalResults: 0, completedSources: 0 });
      ctrl.close();
    });
    await Promise.all([taskA, taskB]);
  });

  it('取消只退出自身等待，最后一个订阅者离开才断开底层连接', async () => {
    let fetchSignal: AbortSignal | undefined;
    let ctrl!: ReturnType<typeof createControlledSseResponse>;
    global.fetch = jest.fn((_input, init) => {
      fetchSignal = init?.signal ?? undefined;
      ctrl = createControlledSseResponse(fetchSignal);
      return Promise.resolve(ctrl.response);
    }) as unknown as typeof fetch;

    const abortFirst = new AbortController();
    const abortSecond = new AbortController();
    const first = subscribePlaybackSearch('三体', {
      signal: abortFirst.signal,
    });
    const second = subscribePlaybackSearch('三体', {
      signal: abortSecond.signal,
    });

    abortFirst.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchSignal?.aborted).toBe(false);

    abortSecond.abort();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchSignal?.aborted).toBe(true);
  });

  it('未收到 complete 断流时，已有结果保留并按结束处理，无结果按失败处理且不重连', async () => {
    const streams: ReturnType<typeof createControlledSseResponse>[] = [];
    global.fetch = jest.fn((_input, init) => {
      const ctrl = createControlledSseResponse(init?.signal ?? undefined);
      streams.push(ctrl);
      return Promise.resolve(ctrl.response);
    }) as unknown as typeof fetch;

    // 有结果时断流（EOF）
    const withResults = subscribePlaybackSearch('有结果');
    await Promise.resolve();
    streams[0].push({
      type: 'start',
      totalSources: 2,
      sources: ['a', 'b'],
    });
    streams[0].push({
      type: 'source_result',
      source: 'a',
      results: [video('a')],
    });
    streams[0].close();

    await expect(withResults).resolves.toMatchObject({
      truncated: true,
      results: [video('a')],
      sourceOrder: ['a', 'b'],
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);

    // 无结果时断流（网络异常）
    const withoutResults = subscribePlaybackSearch('无结果');
    await Promise.resolve();
    streams[1].push({
      type: 'start',
      totalSources: 2,
      sources: ['a', 'b'],
    });
    streams[1].error(new TypeError('network error'));

    await expect(withoutResults).rejects.toThrow('播放源搜索失败');
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 429, 503])(
    'HTTP %s 鉴权或限流失败直接报错且不重连',
    async (status) => {
      const cancel = jest.fn().mockResolvedValue(undefined);
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status,
        body: { cancel },
      }) as unknown as typeof fetch;

      await expect(subscribePlaybackSearch('三体')).rejects.toThrow(
        PlaybackSearchError,
      );
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(1);
    },
  );

  it('全部源报错且无结果按失败处理，部分源失败无结果按正常空结束', async () => {
    const streams: ReturnType<typeof createControlledSseResponse>[] = [];
    global.fetch = jest.fn((_input, init) => {
      const ctrl = createControlledSseResponse(init?.signal ?? undefined);
      streams.push(ctrl);
      return Promise.resolve(ctrl.response);
    }) as unknown as typeof fetch;

    const allFailed = subscribePlaybackSearch('全失败');
    await Promise.resolve();
    streams[0].push({ type: 'start', totalSources: 2, sources: ['a', 'b'] });
    streams[0].push({ type: 'source_error', source: 'a' });
    streams[0].push({ type: 'source_error', source: 'b' });
    streams[0].push({ type: 'complete', totalResults: 0, completedSources: 2 });
    streams[0].close();
    await expect(allFailed).rejects.toThrow('播放源搜索失败');

    const partialFailed = subscribePlaybackSearch('部分失败');
    await Promise.resolve();
    streams[1].push({ type: 'start', totalSources: 2, sources: ['a', 'b'] });
    streams[1].push({ type: 'source_result', source: 'a', results: [] });
    streams[1].push({ type: 'source_error', source: 'b' });
    streams[1].push({ type: 'complete', totalResults: 0, completedSources: 2 });
    streams[1].close();
    await expect(partialFailed).resolves.toMatchObject({
      results: [],
      failedSources: ['b'],
      truncated: false,
    });
  });

  it('订阅者超时仅退出自身；已有结果保留并结束，无结果报错', async () => {
    jest.useFakeTimers();
    let fetchSignal: AbortSignal | undefined;
    let ctrl!: ReturnType<typeof createControlledSseResponse>;
    global.fetch = jest.fn((_input, init) => {
      fetchSignal = init?.signal ?? undefined;
      ctrl = createControlledSseResponse(fetchSignal);
      return Promise.resolve(ctrl.response);
    }) as unknown as typeof fetch;

    const shortWait = subscribePlaybackSearch('超时测', { timeoutMs: 1_000 });
    const longWait = subscribePlaybackSearch('超时测', { timeoutMs: 5_000 });
    await Promise.resolve();

    jest.advanceTimersByTime(1_000);
    await expect(shortWait).rejects.toThrow('播放源搜索失败');
    expect(fetchSignal?.aborted).toBe(false);

    ctrl.push({ type: 'start', totalSources: 2, sources: ['a', 'b'] });
    ctrl.push({ type: 'source_result', source: 'a', results: [video('a')] });
    for (let i = 0; i < 10; i++) await Promise.resolve();

    jest.advanceTimersByTime(4_000);
    await expect(longWait).resolves.toMatchObject({
      truncated: true,
      results: [video('a')],
    });
    expect(fetchSignal?.aborted).toBe(true);
  });

  it('sortResultsBySourceOrder 按服务端顺序稳定排序，旧服务端省略 sources 时保持原序', () => {
    const items = [
      video('c', '1'),
      video('a', '1'),
      video('a', '2'),
      video('b', '1'),
    ];
    expect(
      sortResultsBySourceOrder(items, ['a', 'b', 'c']).map(
        (item) => `${item.source}-${item.id}`,
      ),
    ).toEqual(['a-1', 'a-2', 'b-1', 'c-1']);

    expect(
      sortResultsBySourceOrder(items, []).map(
        (item) => `${item.source}-${item.id}`,
      ),
    ).toEqual(['c-1', 'a-1', 'a-2', 'b-1']);
  });
});
