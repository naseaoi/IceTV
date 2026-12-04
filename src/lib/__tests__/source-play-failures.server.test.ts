/** @jest-environment node */
import { db } from '@/lib/db';
import {
  flushSourcePlayFailures,
  recordSourcePlayFailure,
  resetSourcePlayFailuresForTests,
} from '@/lib/source-play-failures.server';
import { SOURCE_HEALTH_FLUSH_INTERVAL_MS } from '@/lib/source-quality-policy';

jest.mock('@/lib/db', () => ({
  db: { recordSourcePlayFailureBatch: jest.fn() },
}));
jest.mock('@/lib/config', () => ({
  getConfigForRead: jest.fn(async () => ({
    SourceConfig: [
      { key: 'a' },
      { key: 'b' },
      { key: 'fresh' },
      ...Array.from({ length: 4100 }, (_, i) => ({ key: `source-${i}` })),
    ],
  })),
}));

const record = (source = 'a') =>
  recordSourcePlayFailure(
    source,
    { stage: 'detail', kind: 'forbidden' },
    Date.now(),
    false,
  );
const write = db.recordSourcePlayFailureBatch as jest.Mock;

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date('2026-11-01T00:00:00Z'));
  resetSourcePlayFailuresForTests();
  write.mockReset().mockResolvedValue(undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  resetSourcePlayFailuresForTests();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('merges buckets and flushes on a timer without blocking recording', async () => {
  record();
  record();
  record('b');
  expect(write).not.toHaveBeenCalled();
  jest.advanceTimersByTime(SOURCE_HEALTH_FLUSH_INTERVAL_MS);
  await flushSourcePlayFailures();
  expect(write).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith([
    {
      source: 'a',
      bucketDate: '2026-11-01',
      stage: 'detail',
      kind: 'forbidden',
      probe: false,
      failureCount: 2,
    },
    {
      source: 'b',
      bucketDate: '2026-11-01',
      stage: 'detail',
      kind: 'forbidden',
      probe: false,
      failureCount: 1,
    },
  ]);
  await flushSourcePlayFailures();
  expect(write).toHaveBeenCalledTimes(1);
});

it('keeps stages, kinds, probes and event UTC dates separate', async () => {
  record();
  recordSourcePlayFailure(
    'a',
    { stage: 'media', kind: 'forbidden' },
    Date.now(),
    false,
  );
  recordSourcePlayFailure(
    'a',
    { stage: 'detail', kind: 'timeout' },
    Date.now(),
    false,
  );
  recordSourcePlayFailure(
    'a',
    { stage: 'detail', kind: 'forbidden' },
    Date.now(),
    true,
  );
  recordSourcePlayFailure(
    'a',
    { stage: 'detail', kind: 'forbidden' },
    Date.parse('2026-10-31T23:59:00Z'),
    false,
  );
  await flushSourcePlayFailures();
  expect(write.mock.calls[0][0]).toEqual([
    {
      source: 'a',
      bucketDate: '2026-11-01',
      stage: 'detail',
      kind: 'forbidden',
      probe: false,
      failureCount: 1,
    },
    {
      source: 'a',
      bucketDate: '2026-11-01',
      stage: 'media',
      kind: 'forbidden',
      probe: false,
      failureCount: 1,
    },
    {
      source: 'a',
      bucketDate: '2026-11-01',
      stage: 'detail',
      kind: 'timeout',
      probe: false,
      failureCount: 1,
    },
    {
      source: 'a',
      bucketDate: '2026-11-01',
      stage: 'detail',
      kind: 'forbidden',
      probe: true,
      failureCount: 1,
    },
    {
      source: 'a',
      bucketDate: '2026-10-31',
      stage: 'detail',
      kind: 'forbidden',
      probe: false,
      failureCount: 1,
    },
  ]);
});

it('coalesces concurrent flushes and merges failed batches with new events', async () => {
  let reject!: (error: Error) => void;
  write.mockImplementationOnce(
    () =>
      new Promise((_resolve, rejectWrite) => {
        reject = rejectWrite;
      }),
  );
  record();
  const first = flushSourcePlayFailures();
  expect(flushSourcePlayFailures()).toBe(first);
  // 写入前要先读配置过滤源，等到写入真正发起
  for (let i = 0; i < 5 && !write.mock.calls.length; i++)
    await Promise.resolve();
  expect(write).toHaveBeenCalledTimes(1);
  record();
  reject(new Error('database unavailable'));
  await first;
  jest.advanceTimersByTime(SOURCE_HEALTH_FLUSH_INTERVAL_MS);
  await flushSourcePlayFailures();
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls[1][0]).toEqual([
    {
      source: 'a',
      bucketDate: '2026-11-01',
      stage: 'detail',
      kind: 'forbidden',
      probe: false,
      failureCount: 2,
    },
  ]);
});

it('caps pending buckets during failure recovery and drops expired events', async () => {
  write.mockRejectedValueOnce(new Error('database unavailable'));
  for (let i = 0; i < 4100; i++) record(`source-${i}`);
  await flushSourcePlayFailures();
  expect(write.mock.calls[0][0]).toHaveLength(4096);
  jest.setSystemTime(new Date('2026-12-10T00:00:00Z'));
  record('fresh');
  await flushSourcePlayFailures();
  expect(write.mock.calls[1][0]).toEqual([
    {
      source: 'fresh',
      bucketDate: '2026-12-10',
      stage: 'detail',
      kind: 'forbidden',
      probe: false,
      failureCount: 1,
    },
  ]);
});

it('drops sources that are not configured', async () => {
  record('a');
  record('forged-key');
  await flushSourcePlayFailures();
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0][0]).toEqual([
    expect.objectContaining({ source: 'a' }),
  ]);
  record('forged-key');
  await flushSourcePlayFailures();
  expect(write).toHaveBeenCalledTimes(1);
});

it('ignores already expired event dates', async () => {
  recordSourcePlayFailure(
    'a',
    { stage: 'detail', kind: 'unknown' },
    Date.parse('2026-01-01T00:00:00Z'),
    false,
  );
  await flushSourcePlayFailures();
  expect(write).not.toHaveBeenCalled();
});
