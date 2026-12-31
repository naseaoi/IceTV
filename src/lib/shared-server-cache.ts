import 'server-only';

import { createHash, randomUUID } from 'node:crypto';

import { createThrottledMaintenance } from '@/lib/concurrency';
import { db } from '@/lib/db';
import {
  type SwrCacheOptions,
  createSwrCache,
  resolveCacheEntryTtl,
} from '@/lib/server-cache';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import {
  SHARED_CACHE_MAX_ENTRY_BYTES as MAX_ENTRY_BYTES,
  SHARED_CACHE_PRUNE_BATCH_SIZE,
} from '@/lib/shared-cache-maintenance';
import type { SharedCacheRecord } from '@/lib/types';

export interface SharedServerCacheOptions<T> extends SwrCacheOptions<T> {
  serialize?: (value: T) => string;
  deserialize?: (value: string) => T;
  leaseMs?: number;
  maxWaitMs?: number;
  shouldCache?: (value: T) => boolean;
  enabled?: boolean;
}

const schedulePrune = createThrottledMaintenance(60_000);

export function createSharedServerCache<T>(
  options: SharedServerCacheOptions<T>,
) {
  const local = createSwrCache<T>(options);
  const inflight = new Map<string, Promise<T>>();
  const serialize = options.serialize || JSON.stringify;
  const deserialize =
    options.deserialize || ((value: string) => JSON.parse(value) as T);
  const enabled = options.enabled ?? process.env.NODE_ENV !== 'test';
  const leaseMs = Math.max(1000, options.leaseMs ?? 30_000);
  const maxWaitMs = Math.max(100, options.maxWaitMs ?? 45_000);
  let generation = 0;
  const counters = {
    sharedHits: 0,
    sharedMisses: 0,
    leaseWaits: 0,
    unavailable: 0,
  };

  function reusableJsonWeight(value: T, bytes: number | undefined) {
    // 字符串、字节数组与自定义编解码沿用内存缓存自身的估重口径。
    return !options.serialize &&
      !options.deserialize &&
      value !== null &&
      typeof value !== 'string' &&
      !(value instanceof Uint8Array)
      ? bytes
      : undefined;
  }

  function readRecord(
    key: string,
    record: SharedCacheRecord | null,
  ): { value: T; fresh: boolean } | null {
    if (!record?.value || record.staleUntil <= Date.now()) return null;
    try {
      const value = deserialize(record.value);
      if (options.shouldCache && !options.shouldCache(value)) return null;
      local.hydrate(
        key,
        value,
        record.freshUntil,
        record.staleUntil,
        reusableJsonWeight(value, Buffer.byteLength(record.value)),
      );
      return { value, fresh: record.freshUntil > Date.now() };
    } catch {
      return null;
    }
  }

  async function loadOrigin(
    key: string,
    sharedKey: string,
    token: string,
    loader: () => Promise<T>,
    expectedGeneration: number,
  ): Promise<T> {
    let ownsLease = true;
    let persisted = false;
    let renewing = false;
    const heartbeat = setInterval(
      async () => {
        if (renewing || !ownsLease) return;
        renewing = true;
        try {
          const now = Date.now();
          ownsLease = await db.renewSharedCacheLease(
            sharedKey,
            token,
            now,
            now + leaseMs,
          );
        } catch {
          ownsLease = false;
        } finally {
          renewing = false;
        }
      },
      Math.floor(leaseMs / 3),
    );
    heartbeat.unref?.();
    try {
      const value = await loader();
      if (options.shouldCache && !options.shouldCache(value)) return value;
      const serialized = serialize(value);
      const serializedBytes =
        typeof serialized === 'string'
          ? Buffer.byteLength(serialized)
          : undefined;
      if (generation === expectedGeneration)
        local.set(key, value, reusableJsonWeight(value, serializedBytes));
      if (
        !ownsLease ||
        serializedBytes === undefined ||
        serializedBytes >
          Math.min(MAX_ENTRY_BYTES, options.maxWeightBytes ?? MAX_ENTRY_BYTES)
      )
        return value;
      const now = Date.now();
      const ttl = resolveCacheEntryTtl(options, value);
      persisted = await db.setSharedCache(
        sharedKey,
        token,
        serialized,
        now + ttl.freshMs,
        now + ttl.freshMs + ttl.staleMs,
        now,
      );
      schedulePrune(() =>
        db.pruneSharedCache(Date.now(), SHARED_CACHE_PRUNE_BATCH_SIZE),
      );
      return value;
    } finally {
      clearInterval(heartbeat);
      if (!persisted)
        await db.releaseSharedCacheLease(sharedKey, token).catch(() => {});
    }
  }

  function sharedCacheKey(key: string) {
    return `${options.name}:${createHash('sha256').update(key).digest('hex')}`;
  }

  async function load(
    key: string,
    loader: () => Promise<T>,
    expectedGeneration: number,
    returnStale: boolean,
  ): Promise<T> {
    if (!enabled) {
      const value = await loader();
      if (
        generation === expectedGeneration &&
        (!options.shouldCache || options.shouldCache(value))
      )
        local.set(key, value);
      return value;
    }
    const sharedKey = sharedCacheKey(key);
    const deadline = Date.now() + maxWaitMs;
    let delayMs = 50;
    while (true) {
      let lease: string | null = null;
      let stale: { value: T; fresh: boolean } | null = null;
      try {
        const cached = readRecord(key, await db.getSharedCache(sharedKey));
        if (cached?.fresh) {
          counters.sharedHits += 1;
          return cached.value;
        }
        const now = Date.now();
        const token = randomUUID();
        if (
          await db.acquireSharedCacheLease(sharedKey, token, now, now + leaseMs)
        ) {
          lease = token;
          const rechecked = readRecord(key, await db.getSharedCache(sharedKey));
          stale = rechecked || cached;
          if (rechecked?.fresh) {
            await db.releaseSharedCacheLease(sharedKey, token);
            counters.sharedHits += 1;
            return rechecked.value;
          }
        } else if (cached) {
          counters.sharedHits += 1;
          return cached.value;
        }
      } catch {
        if (lease)
          await db.releaseSharedCacheLease(sharedKey, lease).catch(() => {});
        counters.unavailable += 1;
        const stale = local.peek(key);
        if (stale) return stale.value;
        throw new ResourceLimitError();
      }
      if (lease) {
        counters.sharedMisses += 1;
        const origin = loadOrigin(
          key,
          sharedKey,
          lease,
          loader,
          expectedGeneration,
        );
        if (stale && returnStale) {
          const background = origin.finally(() => {
            if (inflight.get(key) === background) inflight.delete(key);
          });
          if (generation === expectedGeneration) inflight.set(key, background);
          void background.catch(() => {});
          counters.sharedHits += 1;
          return stale.value;
        }
        return origin;
      }
      if (Date.now() >= deadline) throw new ResourceLimitError();
      counters.leaseWaits += 1;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(delayMs, deadline - Date.now())),
      );
      delayMs = Math.min(1000, delayMs * 2);
    }
  }

  function startLoad(
    key: string,
    loader: () => Promise<T>,
    returnStale = true,
  ): Promise<T> {
    const existing = inflight.get(key);
    if (existing) return existing;
    const task = load(key, loader, generation, returnStale).finally(() => {
      if (inflight.get(key) === task) inflight.delete(key);
    });
    inflight.set(key, task);
    return task;
  }

  return {
    async getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
      const cached = local.peek(key);
      if (cached) {
        if (!cached.fresh) void startLoad(key, loader).catch(() => {});
        return cached.value;
      }
      return startLoad(key, loader);
    },
    async refresh(key: string, loader: () => Promise<T>): Promise<void> {
      await startLoad(key, loader, false);
      // 冷读取交付旧值时会把在途任务交接给后台回源，显式刷新仍等待它。
      await inflight.get(key);
    },
    set: local.set,
    peek: local.peek,
    // 只读已有结果，不申请回源租约；保留共享记录原有的新鲜期。
    async peekShared(key: string) {
      if (!enabled) return null;
      const record = await db.getSharedCache(sharedCacheKey(key));
      const cached = local.peek(key) ?? readRecord(key, record);
      if (cached) counters.sharedHits += 1;
      else counters.sharedMisses += 1;
      return cached;
    },
    invalidate: local.invalidate,
    clear() {
      generation += 1;
      local.clear();
      inflight.clear();
    },
    stats() {
      return { ...local.stats(), ...counters, inflight: inflight.size };
    },
  };
}
