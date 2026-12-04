import 'server-only';

import { getConfigForRead } from '@/lib/config';
import { db } from '@/lib/db';
import {
  SOURCE_HEALTH_FLUSH_INTERVAL_MS,
  SOURCE_ROUTE_STATS_RETENTION_DAYS,
} from '@/lib/source-quality-policy';
import type { SourcePlayFailure, SourcePlayFailureDelta } from '@/lib/types';

const MAX_PENDING_ENTRIES = 4096;
let pending = new Map<string, SourcePlayFailureDelta>();
let pendingCutoff = '';
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;

function prunePending(): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - SOURCE_ROUTE_STATS_RETENTION_DAYS);
  const cutoff = date.toISOString().slice(0, 10);
  if (cutoff !== pendingCutoff) {
    for (const [key, row] of pending) {
      if (row.bucketDate < cutoff) pending.delete(key);
    }
    pendingCutoff = cutoff;
  }
  return cutoff;
}

function mergeDelta(row: SourcePlayFailureDelta): void {
  if (row.bucketDate < prunePending()) return;
  const key = JSON.stringify([
    row.source,
    row.bucketDate,
    row.stage,
    row.kind,
    row.probe,
  ]);
  const current = pending.get(key);
  if (current) {
    current.failureCount += row.failureCount;
    return;
  }
  if (pending.size >= MAX_PENDING_ENTRIES) {
    let oldestKey: string | undefined;
    let oldestDate = row.bucketDate;
    for (const [candidateKey, candidate] of pending) {
      if (candidate.bucketDate <= oldestDate) {
        oldestKey = candidateKey;
        oldestDate = candidate.bucketDate;
      }
    }
    if (oldestKey === undefined) return;
    pending.delete(oldestKey);
  }
  pending.set(key, { ...row });
}

function scheduleFlush(): void {
  if (timer || inFlight || !pending.size) return;
  timer = setTimeout(() => {
    timer = null;
    void flushSourcePlayFailures();
  }, SOURCE_HEALTH_FLUSH_INTERVAL_MS);
  timer.unref?.();
}

export function recordSourcePlayFailure(
  source: string,
  failure: SourcePlayFailure,
  eventAt: number,
  probe: boolean,
): void {
  mergeDelta({
    source,
    bucketDate: new Date(eventAt).toISOString().slice(0, 10),
    stage: failure.stage,
    kind: failure.kind,
    probe,
    failureCount: 1,
  });
  scheduleFlush();
}

export function flushSourcePlayFailures(): Promise<void> {
  if (inFlight) return inFlight;
  if (timer) clearTimeout(timer);
  timer = null;
  prunePending();
  if (!pending.size) return Promise.resolve();
  const batch = [...pending.values()];
  pending = new Map();
  // 延后执行同步存储驱动，让失败采样保持非阻塞。
  inFlight = Promise.resolve()
    .then(async () => {
      // 缓冲期间配置可能变化，按落库时的源集合过滤。
      const config = await getConfigForRead();
      const known = new Set(config.SourceConfig.map((source) => source.key));
      const rows = batch.filter((row) => known.has(row.source));
      if (rows.length) await db.recordSourcePlayFailureBatch(rows);
    })
    .catch((error) => {
      for (const row of batch) mergeDelta(row);
      console.warn('Failed to flush source play failures', error);
    })
    .finally(() => {
      inFlight = null;
      scheduleFlush();
    });
  return inFlight;
}

export function resetSourcePlayFailuresForTests(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  pending = new Map();
  pendingCutoff = '';
  inFlight = null;
}
