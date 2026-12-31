import { ReadableStream } from 'node:stream/web';
import { TextDecoder, TextEncoder } from 'node:util';

import { readDetailSnapshot } from '@/features/play/lib/detailSnapshot';
import { subscribePlaybackSearch } from '@/lib/search-stream.client';
import {
  clearPlaybackWarmups,
  fetchSharedPlaybackDetail,
  getSharedPlaybackDetail,
  PlaybackDetailResourceLimitedError,
  transferWarmedSearchToAggregateGroup,
  warmupForPlayback,
  warmupSearchForTitle,
} from '@/lib/video-prefetch';

if (typeof globalThis.TextDecoder === 'undefined') {
  Object.assign(globalThis, { TextDecoder, TextEncoder });
}

const encoder = new TextEncoder();

function createSseStream(events: Record<string, unknown>[], closeAfter = true) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      for (const event of events) {
        ctrl.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      if (closeAfter) ctrl.close();
    },
  });
  return {
    response: { ok: true, status: 200, body } as unknown as Response,
    push: (event: Record<string, unknown>) =>
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
    close: () => controller.close(),
  };
}

const detail = {
  source: 'a',
  id: '1',
  title: '测试',
  episodes: ['https://a/1.m3u8'],
};
beforeEach(() => {
  jest.useFakeTimers();
  clearPlaybackWarmups();
  sessionStorage.clear();
  localStorage.clear();
  document.cookie = `auth_meta=${encodeURIComponent(JSON.stringify({ username: 'warmup' }))}`;
});
afterEach(() => {
  jest.useRealTimers();
});

it('在途与完成详情共享一次请求，成功写快照，过期重新请求', async () => {
  let finish!: (value: unknown) => void;
  global.fetch = jest.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  ) as unknown as typeof fetch;
  warmupForPlayback('a', '1');
  const task = fetchSharedPlaybackDetail('a', '1');
  expect(global.fetch).toHaveBeenCalledTimes(1);
  finish({ ok: true, json: async () => detail });
  await expect(task).resolves.toEqual(detail);
  expect(readDetailSnapshot('a', '1')).toEqual(detail);
  expect(getSharedPlaybackDetail('a', '1')).toBe(task);
  jest.advanceTimersByTime(30_001);
  expect(getSharedPlaybackDetail('a', '1')).toBeNull();
});

it('HTTP 失败不缓存，后续请求可以重试', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true, json: async () => detail });
  await expect(fetchSharedPlaybackDetail('a', '1')).rejects.toThrow();
  expect(getSharedPlaybackDetail('a', '1')).toBeNull();
  await expect(fetchSharedPlaybackDetail('a', '1')).resolves.toEqual(detail);
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

it.each([429, 503])(
  '详情返回资源限流 %s 时抛出资源受限错误且不缓存',
  async (status) => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status,
      headers: {
        get: (name: string) =>
          name === 'x-icetv-resource-limited' ? '1' : null,
      },
    });
    await expect(fetchSharedPlaybackDetail('a', '1')).rejects.toBeInstanceOf(
      PlaybackDetailResourceLimitedError,
    );
    expect(getSharedPlaybackDetail('a', '1')).toBeNull();
  },
);

it('标题预热与完整搜索共用流式任务，完整结束后按源序写入会话缓存且遵守条数上限', async () => {
  jest.useRealTimers();
  let stream!: ReturnType<typeof createSseStream>;
  global.fetch = jest.fn(() => {
    stream = createSseStream(
      [
        { type: 'start', totalSources: 2, sources: ['a', 'b'] },
        {
          type: 'source_result',
          source: 'b',
          results: Array.from({ length: 35 }, (_, index) => ({
            ...detail,
            source: 'b',
            id: `b-${index}`,
          })),
        },
      ],
      false,
    );
    return Promise.resolve(stream.response);
  }) as unknown as typeof fetch;

  warmupSearchForTitle('测试');
  await Promise.resolve();

  const received: string[] = [];
  const consumer = subscribePlaybackSearch('测试', {
    onSourceResult: ({ source }) => received.push(source),
  });
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(String((global.fetch as jest.Mock).mock.calls[0][0])).toContain(
    '/api/search/ws?q=',
  );

  stream.push({
    type: 'source_result',
    source: 'a',
    results: [detail],
  });
  stream.push({ type: 'complete', totalResults: 36, completedSources: 2 });
  stream.close();

  const completion = await consumer;
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(received).toEqual(['b', 'a']);
  expect(completion.truncated).toBe(false);
  expect(transferWarmedSearchToAggregateGroup('测试')).toBe(true);
  const stored = JSON.parse(sessionStorage.getItem('aggregate_group') || '[]');
  expect(stored).toHaveLength(30);
  expect(stored[0]).toMatchObject({ source: 'a', id: '1' });
});

it('预热流未收到 complete 就断开时不写入会话缓存', async () => {
  jest.useRealTimers();
  global.fetch = jest.fn(() =>
    Promise.resolve(
      createSseStream([
        { type: 'start', totalSources: 2, sources: ['a', 'b'] },
        { type: 'source_result', source: 'a', results: [detail] },
      ]).response,
    ),
  ) as unknown as typeof fetch;

  warmupSearchForTitle('断流测试');
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(transferWarmedSearchToAggregateGroup('断流测试')).toBe(false);
});

it('切换账号后丢弃旧账号队列，避免用新账号搜索旧关键词', async () => {
  const stream = createSseStream([], false);
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(stream.response)
    .mockResolvedValueOnce(createSseStream([], false).response);
  warmupSearchForTitle('first');
  warmupSearchForTitle('second');
  warmupSearchForTitle('queued');
  document.cookie = `auth_meta=${encodeURIComponent(JSON.stringify({ username: 'other' }))}`;
  stream.push({ type: 'complete' });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(global.fetch).toHaveBeenCalledTimes(2);
  clearPlaybackWarmups();
});
