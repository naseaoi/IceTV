import Hls from 'hls.js';

import {
  VOD_RATE_LIMIT_BUDGET_MS,
  VOD_RATE_LIMIT_MAX_RETRIES,
} from '@/features/play/lib/vodAutoRoutePolicy';
import type { HlsLoaderConstructor } from '@/features/play/lib/vodFragmentCacheRecovery';
import { createVodHlsRateLimitLoader } from '@/features/play/lib/vodHlsRateLimitLoader';

type Reply = {
  status: number;
  headers?: Record<string, string>;
  hang?: boolean;
};

function setup(reply: (attempt: number) => Reply, sourceKey = 'other') {
  const requests: number[] = [];
  class Xhr {
    readyState = 0;
    status = 0;
    statusText = '';
    response = new ArrayBuffer(32);
    responseURL = 'https://cdn.example/segment.ts';
    onreadystatechange: (() => void) | null = null;
    onprogress = null;
    headers: Record<string, string> = {};
    timer: ReturnType<typeof setTimeout> | null = null;
    open() {
      this.readyState = 1;
    }
    setRequestHeader() {}
    getAllResponseHeaders() {
      return Object.entries(this.headers)
        .map(([key, value]) => `${key}: ${value}`)
        .join('\r\n');
    }
    getResponseHeader(name: string) {
      return this.headers[name.toLowerCase()] ?? null;
    }
    abort() {
      if (this.timer !== null) clearTimeout(this.timer);
    }
    send() {
      requests.push(Date.now());
      const result = reply(requests.length);
      if (result.hang) return;
      this.timer = setTimeout(() => {
        this.status = result.status;
        this.headers = result.headers ?? {};
        this.readyState = 4;
        this.onreadystatechange?.();
      }, 1);
    }
  }
  jest
    .spyOn(globalThis, 'XMLHttpRequest')
    .mockImplementation(() => new Xhr() as unknown as XMLHttpRequest);
  const onWaitingChange = jest.fn();
  const wrapper = createVodHlsRateLimitLoader(
    Hls.DefaultConfig.loader as unknown as HlsLoaderConstructor,
    { sourceKey, onWaitingChange },
  );
  const callbacks = {
    onSuccess: jest.fn(),
    onError: jest.fn(),
    onTimeout: jest.fn(),
    onAbort: jest.fn(),
  };
  const load = (type: string) => {
    const loader = new wrapper.Loader({});
    loader.load(
      {
        type,
        url:
          sourceKey === 'xigua'
            ? 'https://xgct-video.bzcdn.net/segment.ts'
            : 'https://cdn.example/segment.ts',
        responseType: 'arraybuffer',
      },
      {
        loadPolicy: {
          maxTimeToFirstByteMs: 120_000,
          maxLoadTimeMs: 120_000,
          errorRetry: null,
          timeoutRetry: null,
        },
        timeout: 120_000,
      },
      callbacks,
    );
    return loader;
  };
  return { ...wrapper, callbacks, requests, onWaitingChange, load };
}

let clock = 2_100_000_000_000;
describe('HLS native loader rate limit retries', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime((clock += 1_000_000));
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('preserves 429 blocking across runtime rebuilds and excludes queue time from transfer stats', () => {
    const harness = setup(
      () => ({ status: 429, headers: { 'retry-after': '60' } }),
      'xigua',
    );
    harness.load('fragment');
    jest.advanceTimersByTime(1);
    harness.dispose();
    const rebuilt = setup(() => ({ status: 200 }), 'xigua');
    const loader = rebuilt.load('fragment');
    expect(rebuilt.requests).toHaveLength(0);
    expect((loader.stats as any).loading.start).toBe(Infinity);
    expect(rebuilt.onWaitingChange).toHaveBeenLastCalledWith(true);
    jest.advanceTimersByTime(60_000);
    expect(rebuilt.requests).toHaveLength(1);
    expect((loader.stats as any).loading.start).toBe(performance.now());
    jest.advanceTimersByTime(1);
    const stats = loader.stats as any;
    expect(stats.loading.end - stats.loading.start).toBe(1);
    expect(rebuilt.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    rebuilt.dispose();
  });

  it('keeps the native ABR abandon check from treating queued time as a slow download', () => {
    const harness = setup(
      () => ({ status: 429, headers: { 'retry-after': '60' } }),
      'xigua',
    );
    harness.load('fragment');
    jest.advanceTimersByTime(1);
    const queued = harness.load('fragment');
    const hls = new Hls({ enableWorker: false });
    const abr = (hls as any).abrController;
    const originalHls = abr.hls;
    const abortRequests = jest.fn();
    abr.hls = {
      autoLevelEnabled: true,
      media: { paused: false, playbackRate: 1, readyState: 4 },
      minAutoLevel: 0,
      mainForwardBufferInfo: { len: 0 },
    };
    abr.fragCurrent = {
      stats: queued.stats,
      duration: 4,
      level: 2,
      abortRequests,
    };
    const getBwEstimate = jest.spyOn(abr, 'getBwEstimate');
    jest.advanceTimersByTime(40_000);
    abr._abandonRulesCheck();
    expect(getBwEstimate).not.toHaveBeenCalled();
    expect(abortRequests).not.toHaveBeenCalled();
    abr.hls = originalHls;
    hls.destroy();
    harness.dispose();
  });

  it('counts native 429 retries and shares their cooldown with other requests', () => {
    const harness = setup(
      (attempt) => ({
        status: attempt === 1 ? 429 : 200,
        headers: { 'retry-after': '40' },
      }),
      'xigua',
    );
    const first = harness.load('fragment');
    jest.advanceTimersByTime(1);
    const second = harness.load('key');
    expect(harness.requests).toHaveLength(1);
    expect((first.stats as any).loading.start).toBe(Infinity);
    expect((second.stats as any).loading.start).toBe(Infinity);
    jest.advanceTimersByTime(39_999);
    expect(harness.requests).toHaveLength(1);
    jest.advanceTimersByTime(3);
    expect(harness.requests).toHaveLength(3);
    expect(harness.callbacks.onSuccess).toHaveBeenCalledTimes(2);
    harness.dispose();
  });

  it('starts an independent 90-second budget for each fragment after successful retries', () => {
    const harness = setup(
      (attempt) => ({
        status: attempt === 1 || attempt === 3 ? 429 : 200,
        headers: { 'retry-after': attempt === 1 ? '60' : '30' },
      }),
      'xigua',
    );
    harness.load('fragment');
    jest.advanceTimersByTime(60_002);
    expect(harness.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    harness.load('fragment');
    jest.advanceTimersByTime(30_002);
    expect(harness.callbacks.onSuccess).toHaveBeenCalledTimes(2);
    expect(harness.callbacks.onError).not.toHaveBeenCalled();
    harness.dispose();
  });

  it.each(['fragment', 'level', 'key', 'manifest'])(
    '%s retries 429 inside hls.js without delivering switch-level errors',
    async (type) => {
      const harness = setup((attempt) => ({
        status: attempt <= 3 ? 429 : 200,
      }));
      harness.load(type);
      jest.advanceTimersByTime(1);
      expect(harness.onWaitingChange).toHaveBeenCalledWith(true);
      jest.advanceTimersByTime(1799);
      expect(harness.requests).toHaveLength(1);
      expect(harness.callbacks.onError).not.toHaveBeenCalled();
      jest.advanceTimersByTime(15_000);
      expect(harness.requests).toHaveLength(4);
      expect(
        harness.requests
          .slice(1)
          .map((at, index) => at - harness.requests[index]),
      ).toEqual([1801, 3601, 7201]);
      expect(harness.callbacks.onSuccess).toHaveBeenCalledTimes(1);
      expect(harness.callbacks.onError).not.toHaveBeenCalled();
      expect(harness.onWaitingChange.mock.calls).toEqual([[true], [false]]);
      harness.dispose();
    },
  );

  it.each(['2', '40', '45', 'date'])(
    'uses exposed Retry-After %s',
    async (header) => {
      const value =
        header === 'date' ? new Date(Date.now() + 5000).toUTCString() : header;
      const harness = setup((attempt) => ({
        status: attempt === 1 ? 429 : 200,
        headers: { 'retry-after': value },
      }));
      harness.load('fragment');
      jest.advanceTimersByTime(1);
      const expected =
        header === 'date'
          ? Date.parse(value) - Date.now()
          : Number(header) * 1000;
      jest.advanceTimersByTime(expected - 1);
      expect(harness.requests).toHaveLength(1);
      jest.advanceTimersByTime(2);
      expect(harness.callbacks.onSuccess).toHaveBeenCalledTimes(1);
    },
  );

  it('exhausts 12 retries and delivers one terminal error', async () => {
    const harness = setup(() => ({
      status: 429,
      headers: { 'retry-after': '1' },
    }));
    harness.load('fragment');
    jest.advanceTimersByTime(VOD_RATE_LIMIT_BUDGET_MS);
    expect(harness.requests).toHaveLength(VOD_RATE_LIMIT_MAX_RETRIES + 1);
    expect(harness.callbacks.onError).toHaveBeenCalledTimes(1);
    expect(harness.callbacks.onError.mock.calls[0][0]).toMatchObject({
      code: 429,
    });
    expect(harness.onWaitingChange.mock.calls).toEqual([[true], [false]]);
  });

  it('waits a 60-second Retry-After and ends when the next wait exceeds the budget', async () => {
    const harness = setup(() => ({
      status: 429,
      headers: { 'retry-after': '60' },
    }));
    harness.load('level');
    jest.advanceTimersByTime(1);
    jest.advanceTimersByTime(59_999);
    expect(harness.requests).toHaveLength(1);
    jest.advanceTimersByTime(VOD_RATE_LIMIT_BUDGET_MS);
    expect(harness.callbacks.onError).toHaveBeenCalledTimes(1);
    expect(harness.requests).toHaveLength(2);
  });

  it('waits 40 then 28 seconds and rejects a further 45-second wait without an early retry', () => {
    const waits = ['40', '28', '45'];
    const harness = setup((attempt) => ({
      status: 429,
      headers: { 'retry-after': waits[attempt - 1] },
    }));
    harness.load('fragment');
    jest.advanceTimersByTime(VOD_RATE_LIMIT_BUDGET_MS);
    expect(harness.requests).toHaveLength(3);
    expect(
      harness.requests
        .slice(1)
        .map((at, index) => at - harness.requests[index]),
    ).toEqual([40_001, 28_001]);
    expect(harness.callbacks.onError).toHaveBeenCalledTimes(1);
  });

  it('rejects Retry-After beyond the total budget before applying the single-wait cap', () => {
    const harness = setup(() => ({
      status: 429,
      headers: { 'retry-after': '3600' },
    }));
    harness.load('fragment');
    jest.advanceTimersByTime(VOD_RATE_LIMIT_BUDGET_MS);
    expect(harness.requests).toHaveLength(1);
    expect(harness.callbacks.onError).toHaveBeenCalledTimes(1);
    expect(harness.onWaitingChange).not.toHaveBeenCalled();
  });

  it('bounds the entire wait including a hanging retry to 90 seconds', async () => {
    const harness = setup((attempt) => ({ status: 429, hang: attempt > 1 }));
    harness.load('key');
    jest.advanceTimersByTime(VOD_RATE_LIMIT_BUDGET_MS + 1);
    expect(harness.requests).toHaveLength(2);
    expect(harness.callbacks.onError).toHaveBeenCalledTimes(1);
    expect(harness.callbacks.onError.mock.calls[0][0]).toMatchObject({
      code: 429,
    });
    expect(harness.callbacks.onAbort).not.toHaveBeenCalled();
    jest.advanceTimersByTime(120_000);
    expect(harness.callbacks.onError).toHaveBeenCalledTimes(1);
  });

  it.each([429, 503])(
    'passes marked resource limit %s immediately to managed recovery',
    async (status) => {
      const harness = setup(() => ({
        status,
        headers: { 'x-icetv-resource-limited': '1', 'retry-after': '30' },
      }));
      harness.load('level');
      jest.advanceTimersByTime(100_000);
      expect(harness.requests).toHaveLength(1);
      expect(harness.callbacks.onError).toHaveBeenCalledTimes(1);
      expect(harness.onWaitingChange).not.toHaveBeenCalled();
    },
  );

  it('cancels native retry and deadline timers on managed disposal', async () => {
    const harness = setup(() => ({ status: 429 }));
    harness.load('fragment');
    jest.advanceTimersByTime(1);
    harness.dispose();
    jest.advanceTimersByTime(120_000);
    expect(harness.requests).toHaveLength(1);
    expect(harness.callbacks.onError).not.toHaveBeenCalled();
    expect(harness.callbacks.onAbort).toHaveBeenCalledTimes(1);
    expect(harness.onWaitingChange.mock.calls).toEqual([[true], [false]]);
  });
});
