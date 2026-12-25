/**
 * @jest-environment node
 */
import {
  downloadAndResizeCoverImage,
  MAX_COVER_IMAGE_BYTES,
  resizeCoverImage,
} from '@/lib/cover-image-resize';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import { upstreamResourcePolicy } from '@/lib/upstream-resource-policy';

jest.mock('server-only', () => ({}));

const pendingTranscodes: Array<() => void> = [];
const options = { width: 300, quality: 75 };

jest.mock('sharp', () => ({
  __esModule: true,
  default: (_source: Buffer, options: { limitInputPixels: number }) => {
    expect(options.limitInputPixels).toBe(25_000_000);
    const pipeline = {
      rotate: () => pipeline,
      resize: () => pipeline,
      webp: () => pipeline,
      toBuffer: () =>
        new Promise<Buffer>((resolve) => {
          pendingTranscodes.push(() => resolve(Buffer.from([1])));
        }),
    };
    return pipeline;
  },
}));

async function flushMicrotasks() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

it('转码并发与排队均有上限，超出时报繁忙', async () => {
  const accepted = Array.from({ length: 4 + 16 }, () =>
    resizeCoverImage(new ArrayBuffer(8), options),
  );
  await flushMicrotasks();
  expect(pendingTranscodes).toHaveLength(4);

  await expect(
    resizeCoverImage(new ArrayBuffer(8), options),
  ).rejects.toBeInstanceOf(ResourceLimitError);

  while (pendingTranscodes.length > 0) {
    pendingTranscodes.shift()?.();
    await flushMicrotasks();
  }
  await expect(Promise.all(accepted)).resolves.toHaveLength(20);
});

function bodyOf(bytes: number, cancel = jest.fn(async () => {})): Response {
  const read = jest
    .fn()
    .mockResolvedValueOnce({ done: false, value: new Uint8Array(bytes) })
    .mockResolvedValue({ done: true });
  return {
    headers: { get: () => null },
    body: { getReader: () => ({ read, cancel }) },
  } as unknown as Response;
}

async function drainTranscodes(until: Promise<unknown>) {
  let settled = false;
  void until.finally(() => (settled = true)).catch(() => {});
  while (!settled) {
    pendingTranscodes.shift()?.();
    await flushMicrotasks();
  }
}

it('整页封面排队下载而不是直接报繁忙，同时下载数低于单主机回源并发', async () => {
  let active = 0;
  let peak = 0;
  const tasks = Promise.all(
    Array.from({ length: 50 }, () =>
      downloadAndResizeCoverImage(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await flushMicrotasks();
        active -= 1;
        return bodyOf(8);
      }, options),
    ),
  );
  const overflow = jest.fn();
  await expect(
    downloadAndResizeCoverImage(overflow, options),
  ).rejects.toMatchObject({ status: 503 });
  expect(overflow).not.toHaveBeenCalled();
  await drainTranscodes(tasks);
  await expect(tasks).resolves.toHaveLength(50);
  expect(peak).toBeLessThan(upstreamResourcePolicy('metadata').hostConcurrency);
});

it('排队超时报繁忙，下载失败后释放名额', async () => {
  jest.useFakeTimers();
  try {
    const rejectors: Array<(error: Error) => void> = [];
    const stalled = Array.from({ length: 10 }, () =>
      downloadAndResizeCoverImage(
        () => new Promise((_resolve, reject) => rejectors.push(reject)),
        options,
      ).catch(() => null),
    );
    const queued = jest.fn();
    const waiting = expect(
      downloadAndResizeCoverImage(queued, options),
    ).rejects.toMatchObject({ status: 503 });
    await flushMicrotasks();
    jest.advanceTimersByTime(8_000);
    await waiting;
    expect(queued).not.toHaveBeenCalled();
    rejectors.forEach((reject) => reject(new Error('download failed')));
    await Promise.all(stalled);
  } finally {
    jest.useRealTimers();
  }
  const retry = downloadAndResizeCoverImage(async () => bodyOf(8), options);
  await drainTranscodes(retry);
  await expect(retry).resolves.toBeInstanceOf(ArrayBuffer);
});

it('原图字节预算覆盖到转码结束，超出时报繁忙并取消正文', async () => {
  const held = Promise.all(
    Array.from({ length: 6 }, () =>
      downloadAndResizeCoverImage(
        async () => bodyOf(MAX_COVER_IMAGE_BYTES),
        options,
      ),
    ),
  );
  await flushMicrotasks();
  await flushMicrotasks();
  const cancel = jest.fn(async () => {});
  await expect(
    downloadAndResizeCoverImage(
      async () => bodyOf(MAX_COVER_IMAGE_BYTES, cancel),
      options,
    ),
  ).rejects.toBeInstanceOf(ResourceLimitError);
  expect(cancel).toHaveBeenCalledTimes(1);
  await drainTranscodes(held);
  await expect(held).resolves.toHaveLength(6);
  const retry = downloadAndResizeCoverImage(
    async () => bodyOf(MAX_COVER_IMAGE_BYTES),
    options,
  );
  await drainTranscodes(retry);
  await expect(retry).resolves.toBeInstanceOf(ArrayBuffer);
});
