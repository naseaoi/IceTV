import { takeProbeSegmentSample } from '@/features/play/lib/hls-utils';
import {
  createSharedPlaybackTask,
  throwIfPlaybackCancelled,
} from '@/features/play/lib/sharedPlaybackTask';
import { fetchSourceProbe } from '@/features/play/lib/sourceProbeRequest';
import {
  type SourceProbeFailureKind,
  classifySourceProbeFailure,
  SOURCE_PROBE_CONCURRENCY,
  SOURCE_PROBE_STARTUP_HOLD_MS,
  SourceProbeDeferredError,
} from '@/features/play/lib/sourceProbeRequestPolicy';
import {
  isEpisodeResolveFailure,
  probeVodEpisodeUrl,
} from '@/features/play/lib/vodProbe';
import { shouldSkipVodSpeculativeMedia } from '@/features/play/lib/vodSourcePlaybackPolicy';
import { isLazyEpisodeUrl } from '@/lib/lazy-episodes';
import { getProxyModes, getSourcePlaybackRoute } from '@/lib/proxy-modes';
import { reportSourcePlayOutcome } from '@/lib/source-route-stats.client';
import { SearchResult } from '@/lib/types';

export interface VideoInfo {
  quality: string;
  loadSpeed: string;
  pingTime: number;
  hasError?: boolean;
  failureKind?: SourceProbeFailureKind;
  missingEpisode?: boolean;
}

export interface ProbeEntry {
  info: VideoInfo;
  ts: number;
  source: 'probe' | 'player' | 'queued' | 'pending' | 'deferred';
  previousInfo?: VideoInfo;
  retryAt?: number;
  probeIdentity?: string;
  episodeIndex?: number | null;
  isLazySource?: boolean;
  manual?: boolean;
}

const PROBE_TTL_MS = 10 * 60_000;
// 源可能很快恢复，且失败结果参与自动换源排后，因此失败冷却比成功短。
const PROBE_FAILURE_TTL_MS = 3 * 60_000;
export const MAX_PROBE_ENTRIES = 200;

function getProbeEntryTtl(entry: ProbeEntry): number {
  return entry.source === 'probe' && entry.info.hasError
    ? PROBE_FAILURE_TTL_MS
    : PROBE_TTL_MS;
}

export function isProbeEntryExpired(
  entry: ProbeEntry,
  now = Date.now(),
): boolean {
  if (entry.source !== 'probe' && entry.source !== 'player') {
    return true;
  }
  return now - entry.ts >= getProbeEntryTtl(entry);
}

interface StoreState {
  entries: Map<string, ProbeEntry>;
}

const state: StoreState = {
  entries: new Map(),
};

const listeners = new Set<() => void>();

let snapshotRef: ReadonlyMap<string, ProbeEntry> = new Map();

function emit() {
  snapshotRef = new Map(state.entries);
  listeners.forEach((fn) => fn());
}

function touchEntry(key: string) {
  const entry = state.entries.get(key);
  if (!entry) return;
  state.entries.delete(key);
  state.entries.set(key, entry);
}

function evictOverflowEntries() {
  if (state.entries.size <= MAX_PROBE_ENTRIES) return;
  for (const [key, entry] of state.entries) {
    if (state.entries.size <= MAX_PROBE_ENTRIES) break;
    if (
      entry.source === 'pending' ||
      entry.source === 'queued' ||
      inflight.has(key)
    ) {
      continue;
    }
    state.entries.delete(key);
  }
}

function setEntry(key: string, entry: ProbeEntry) {
  state.entries.delete(key);
  state.entries.set(key, entry);
  evictOverflowEntries();
  emit();
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSnapshot(): ReadonlyMap<string, ProbeEntry> {
  return snapshotRef;
}

export function getFreshProbeInfo(
  key: string,
  now = Date.now(),
): VideoInfo | undefined {
  const entry = snapshotRef.get(key);
  // 排队、暂缓、进行中与缺当前集的条目都不作为可用或失败证据；previousInfo 没有原始时间戳，不能续期使用。
  if (
    !entry ||
    isProbeEntryExpired(entry, now) ||
    entry.info.missingEpisode === true
  )
    return undefined;
  touchEntry(key);
  return entry.info;
}

function deleteEntry(key: string) {
  if (state.entries.delete(key)) emit();
}

export function writePlayerInfo(
  key: string,
  info: Omit<VideoInfo, 'loadSpeed' | 'pingTime'> &
    Partial<Pick<VideoInfo, 'loadSpeed' | 'pingTime'>>,
): VideoInfo {
  const entry = state.entries.get(key);
  const previous =
    entry?.source === 'queued' ||
    entry?.source === 'pending' ||
    entry?.source === 'deferred'
      ? entry.previousInfo
      : entry?.info;
  const usable =
    previous && !previous.hasError && !previous.missingEpisode
      ? previous
      : undefined;
  const merged: VideoInfo = {
    ...info,
    loadSpeed: info.loadSpeed ?? usable?.loadSpeed ?? '未知',
    // 列表与排序通过 Number.isFinite 判定延迟；未知值保持非有限数，避免显示为 0s。
    pingTime: info.pingTime ?? usable?.pingTime ?? Number.NaN,
    ...(info.hasError ? { failureKind: info.failureKind ?? 'unknown' } : {}),
  };
  setEntry(key, {
    info: merged,
    ts: Date.now(),
    source: 'player',
  });
  return merged;
}

// 仅在源级恢复用尽后调用；调用方先排除取消、资源等待和可恢复的线路错误。
export function writeSourcePlaybackFailure(
  source: string,
  id: string,
  failureKind: SourceProbeFailureKind,
): void {
  if (!source || !id || (typeof navigator !== 'undefined' && !navigator.onLine))
    return;
  writePlayerInfo(`${source}-${id}`, {
    quality: '错误',
    loadSpeed: '未知',
    pingTime: 0,
    hasError: true,
    failureKind,
  });
}

export function clearMissingEpisodeEntry(key: string) {
  const entry = state.entries.get(key);
  if (
    entry &&
    ((entry.source === 'probe' && entry.info.missingEpisode) ||
      (entry.source === 'deferred' &&
        (entry.info.missingEpisode || entry.previousInfo?.missingEpisode)))
  ) {
    deleteEntry(key);
  }
}

interface ProbeConsumer {
  shouldSkip?: () => boolean;
}

interface ProbeTask {
  shared: ReturnType<typeof createSharedPlaybackTask<VideoInfo | undefined>>;
  options: ProbeOptions;
  consumers: Set<ProbeConsumer>;
}
const inflight = new Map<string, ProbeTask>();
const probeQueue: Array<{ options: ProbeOptions; grant: () => void }> = [];
let activeProbeCount = 0;
let startupHoldTimer: ReturnType<typeof setTimeout> | undefined;

export function holdBackgroundSourceProbes() {
  if (startupHoldTimer) clearTimeout(startupHoldTimer);
  startupHoldTimer = setTimeout(
    releaseBackgroundSourceProbes,
    SOURCE_PROBE_STARTUP_HOLD_MS,
  );
}

export function releaseBackgroundSourceProbes() {
  if (startupHoldTimer) clearTimeout(startupHoldTimer);
  startupHoldTimer = undefined;
  drainProbeQueue();
}

function drainProbeQueue() {
  while (activeProbeCount < SOURCE_PROBE_CONCURRENCY) {
    const index = probeQueue.findIndex(
      ({ options }) => !startupHoldTimer || options.force || options.foreground,
    );
    if (index < 0) return;
    probeQueue.splice(index, 1)[0].grant();
  }
}

interface ProbeOptions {
  force?: boolean;
  foreground?: boolean;
  onDetailFetched?: (updated: SearchResult) => void;
  episodeIndex?: number | null;
  resolveEpisodeIndex?: (resolved: SearchResult) => number | null;
  // 初始化只复用相同目标集及线路；面板只消费源级指标，可以跟随任意集的在途任务。
  probeIdentity?: string;
  signal?: AbortSignal;
  probe?: (signal: AbortSignal) => Promise<VideoInfo>;
  shouldSkip?: () => boolean;
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function shouldReuseFreshProbeEntry(
  entry: ProbeEntry,
  sourceInput: SearchResult,
  options: ProbeOptions,
): boolean {
  if (options.probeIdentity) {
    return entry.probeIdentity === options.probeIdentity;
  }
  if (entry.isLazySource && !entry.info.missingEpisode) {
    return true;
  }
  const hasEpisodes = (sourceInput.episodes?.length ?? 0) > 0;
  if (
    hasEpisodes &&
    (options.resolveEpisodeIndex || options.episodeIndex !== undefined)
  ) {
    const requestedEpisodeIndex = options.resolveEpisodeIndex
      ? options.resolveEpisodeIndex(sourceInput)
      : options.episodeIndex;
    if (entry.episodeIndex !== undefined) {
      return entry.episodeIndex === requestedEpisodeIndex;
    }
    return requestedEpisodeIndex === 0;
  }
  if (options.episodeIndex !== undefined && entry.episodeIndex !== undefined) {
    return entry.episodeIndex === options.episodeIndex;
  }
  return true;
}

export function resolveRequestedProbeEpisodeUrl(
  source: SearchResult,
  episodeIndex: number | null | undefined,
): string | null {
  if (episodeIndex === null) {
    return null;
  }

  const safeEpisodeIndex =
    typeof episodeIndex === 'number' && Number.isInteger(episodeIndex)
      ? Math.max(0, episodeIndex)
      : 0;

  if (safeEpisodeIndex >= source.episodes.length) {
    return null;
  }

  return source.episodes[safeEpisodeIndex] || null;
}

export async function getOrProbe(
  sourceInput: SearchResult,
  options: ProbeOptions = {},
): Promise<VideoInfo | undefined> {
  if (options.signal?.aborted) return;
  const key = `${sourceInput.source}-${sourceInput.id}`;
  const existing = inflight.get(key);
  if (existing && !existing.shared.signal.aborted) {
    if (options.force || options.foreground) {
      existing.options.foreground = true;
      if (options.force) {
        existing.options.force = true;
        const current = state.entries.get(key);
        if (current?.source === 'queued' && !current.manual) {
          setEntry(key, { ...current, manual: true });
        }
      }
      drainProbeQueue();
    }
    // 面板不把结果当作目标集可播证明；初始化遇到异集任务先等其结束，再测自己的目标集。
    if (
      !options.probeIdentity ||
      existing.options.probeIdentity === options.probeIdentity
    ) {
      return consumeProbe(existing, options.signal, {
        shouldSkip: options.shouldSkip,
      });
    }
    await consumeSharedOnly(existing.shared, options.signal);
    return getOrProbe(sourceInput, options);
  }

  const now = Date.now();
  const entry = state.entries.get(key);
  if (entry?.source === 'deferred' && (entry.retryAt ?? 0) > now) return;
  if (!options.force && entry) {
    if (entry.source === 'player') {
      if (!isProbeEntryExpired(entry, now)) {
        touchEntry(key);
        return;
      }
    } else if (
      entry.source === 'probe' &&
      !isProbeEntryExpired(entry, now) &&
      shouldReuseFreshProbeEntry(entry, sourceInput, options)
    ) {
      touchEntry(key);
      return entry.info;
    }
  }

  if (shouldSkipVodSpeculativeMedia(sourceInput.source)) return;

  const taskOptions: ProbeOptions = { ...options };
  const consumers = new Set<ProbeConsumer>();
  const initialConsumer: ProbeConsumer = { shouldSkip: options.shouldSkip };
  consumers.add(initialConsumer);
  taskOptions.shouldSkip = () =>
    consumers.size > 0 &&
    Array.from(consumers).every((item) => item.shouldSkip?.() === true);
  const shared = createSharedPlaybackTask(async (signal) => {
    try {
      taskOptions.signal = signal;
      return await runProbe(key, sourceInput, taskOptions);
    } finally {
      if (inflight.get(key)?.shared === shared) inflight.delete(key);
    }
  });
  const task: ProbeTask = { shared, options: taskOptions, consumers };
  inflight.set(key, task);
  return consumeProbe(task, options.signal, initialConsumer);
}

async function consumeSharedOnly(
  task: ProbeTask['shared'],
  signal?: AbortSignal,
): Promise<VideoInfo | undefined> {
  try {
    return await task.consume(signal);
  } catch (error) {
    if ((error as Error)?.name !== 'AbortError') throw error;
  }
}

async function consumeProbe(
  task: ProbeTask,
  signal: AbortSignal | undefined,
  consumer: ProbeConsumer,
): Promise<VideoInfo | undefined> {
  task.consumers.add(consumer);
  const removeConsumer = () => {
    task.consumers.delete(consumer);
  };
  signal?.addEventListener('abort', removeConsumer, { once: true });
  try {
    return await task.shared.consume(signal);
  } catch (error) {
    if ((error as Error)?.name !== 'AbortError') throw error;
  } finally {
    signal?.removeEventListener('abort', removeConsumer);
    removeConsumer();
  }
}

function acquireProbeSlot(options: ProbeOptions): Promise<() => void> {
  return new Promise((resolve) => {
    const onAbort = () => {
      const index = probeQueue.findIndex((entry) => entry.grant === grant);
      if (index >= 0) probeQueue.splice(index, 1);
      resolve(() => undefined);
    };
    const grant = () => {
      options.signal?.removeEventListener('abort', onAbort);
      activeProbeCount += 1;
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        activeProbeCount -= 1;
        drainProbeQueue();
      });
    };
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });
    probeQueue.push({ options, grant });
    drainProbeQueue();
  });
}

async function runProbe(
  key: string,
  sourceInput: SearchResult,
  options: ProbeOptions,
) {
  const isCurrentTask = () => inflight.get(key)?.options === options;
  const existingEntry = state.entries.get(key);
  const restorableEntry =
    existingEntry &&
    (existingEntry.source === 'probe' || existingEntry.source === 'player') &&
    !existingEntry.info.missingEpisode
      ? existingEntry
      : undefined;
  const rawPreviousInfo =
    existingEntry?.source === 'pending' ||
    existingEntry?.source === 'queued' ||
    existingEntry?.source === 'deferred'
      ? existingEntry.previousInfo
      : existingEntry?.info;
  const previousInfo = rawPreviousInfo?.missingEpisode
    ? undefined
    : rawPreviousInfo;

  const restoreOrDelete = () => {
    if (!isCurrentTask()) return;
    const current = state.entries.get(key);
    if (current?.source !== 'queued' && current?.source !== 'pending') return;
    if (restorableEntry && !isProbeEntryExpired(restorableEntry)) {
      setEntry(key, restorableEntry);
    } else {
      deleteEntry(key);
    }
  };

  setEntry(key, {
    info: { quality: '未知', loadSpeed: '测量中...', pingTime: 0 },
    ts: Date.now(),
    source: 'queued',
    previousInfo,
    manual: options.force ? true : undefined,
  });

  let releaseProbeSlot = await acquireProbeSlot(options);
  // 失败回调可能先放行、同一调用栈又自动换源；真正发请求前再次确认闸门。
  while (
    !options.signal?.aborted &&
    startupHoldTimer &&
    !options.force &&
    !options.foreground
  ) {
    releaseProbeSlot();
    releaseProbeSlot = await acquireProbeSlot(options);
  }
  if (
    !isCurrentTask() ||
    options.signal?.aborted ||
    options.shouldSkip?.() ||
    (!options.force && state.entries.get(key)?.source === 'player')
  ) {
    restoreOrDelete();
    releaseProbeSlot();
    return;
  }
  setEntry(key, {
    info: { quality: '未知', loadSpeed: '测量中...', pingTime: 0 },
    ts: Date.now(),
    source: 'pending',
    previousInfo,
  });

  const writeProbeEntry = (
    info: VideoInfo,
    meta?: { episodeIndex?: number | null; isLazySource?: boolean },
  ) => {
    // 真实播放的信息优先于更早发起、迟到完成的测速。
    if (isCurrentTask() && state.entries.get(key)?.source !== 'player')
      setEntry(key, {
        info,
        ts: Date.now(),
        source: 'probe',
        probeIdentity: options.probeIdentity,
        ...meta,
      });
    return info;
  };

  try {
    throwIfPlaybackCancelled(options.signal);
    if (options.probe) {
      try {
        const info = await options.probe(options.signal!);
        throwIfPlaybackCancelled(options.signal);
        writeProbeEntry(info, { episodeIndex: options.episodeIndex });
        return info;
      } catch (error) {
        if (
          options.signal?.aborted ||
          isOffline() ||
          options.shouldSkip?.() ||
          (error as Error)?.name === 'AbortError'
        ) {
          restoreOrDelete();
          return;
        }
        if (error instanceof SourceProbeDeferredError) throw error;
        const info = {
          quality: '错误',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
          failureKind: classifySourceProbeFailure(error),
        };
        writeProbeEntry(info, { episodeIndex: options.episodeIndex });
        return info;
      }
    }
    let resolved = sourceInput;
    let detailFailure: SourceProbeFailureKind = 'invalid';
    if (!resolved.episodes || resolved.episodes.length === 0) {
      try {
        const res = await fetchSourceProbe(
          `/api/detail?source=${resolved.source}&id=${resolved.id}`,
          { signal: options.signal },
        );
        if (res.ok) {
          const full = (await res.json()) as SearchResult;
          throwIfPlaybackCancelled(options.signal);
          if (full.episodes && full.episodes.length > 0) {
            resolved = full;
            options.onDetailFetched?.(full);
          }
        } else {
          detailFailure = classifySourceProbeFailure({ status: res.status });
          await res.body?.cancel();
        }
      } catch (error) {
        if (
          error instanceof SourceProbeDeferredError ||
          (error as Error)?.name === 'AbortError'
        )
          throw error;
        detailFailure = classifySourceProbeFailure(error);
      }
    }

    const proxyModes = await getProxyModes();
    throwIfPlaybackCancelled(options.signal);
    let route = getSourcePlaybackRoute(resolved.source, undefined, proxyModes);
    if (!resolved.episodes || resolved.episodes.length === 0) {
      reportSourcePlayOutcome(resolved.source, false, {
        probe: true,
        failure: { stage: 'detail', kind: detailFailure },
      });
      return writeProbeEntry(
        {
          quality: '未知',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
          failureKind: detailFailure,
        },
        { episodeIndex: null },
      );
    }

    const requestedEpisodeIndex = options.resolveEpisodeIndex
      ? options.resolveEpisodeIndex(resolved)
      : options.episodeIndex;
    let probeEpisodeUrl = resolveRequestedProbeEpisodeUrl(
      resolved,
      requestedEpisodeIndex,
    );
    if (!probeEpisodeUrl) {
      return writeProbeEntry(
        {
          quality: '未知',
          loadSpeed: '未知',
          pingTime: 0,
          missingEpisode: true,
        },
        { episodeIndex: null },
      );
    }

    const isLazySource = isLazyEpisodeUrl(probeEpisodeUrl);
    // 懒地址源只解析第 1 集用于测速
    if (isLazySource) {
      probeEpisodeUrl = resolved.episodes[0] || probeEpisodeUrl;
    }
    const probedEpisodeIndex = isLazySource
      ? 0
      : typeof requestedEpisodeIndex === 'number' &&
          Number.isInteger(requestedEpisodeIndex)
        ? Math.max(0, requestedEpisodeIndex)
        : 0;

    try {
      route = getSourcePlaybackRoute(
        resolved.source,
        probeEpisodeUrl,
        proxyModes,
      );
      const info = await probeVodEpisodeUrl(
        probeEpisodeUrl,
        route,
        resolved.source,
        options.signal,
      );
      throwIfPlaybackCancelled(options.signal);
      // 换源面板的测速不用于起播，首分片样本立即释放
      takeProbeSegmentSample(info);
      reportSourcePlayOutcome(resolved.source, true, { probe: true });
      writeProbeEntry(info, { episodeIndex: probedEpisodeIndex, isLazySource });
      return info;
    } catch (error) {
      if (error instanceof SourceProbeDeferredError) throw error;
      throwIfPlaybackCancelled(options.signal);
      if ((error as Error)?.name === 'AbortError') throw error;
      const failureKind = classifySourceProbeFailure(error);
      reportSourcePlayOutcome(resolved.source, false, {
        probe: true,
        failure: {
          stage: isEpisodeResolveFailure(error) ? 'detail' : 'media',
          kind: failureKind,
        },
      });
      return writeProbeEntry(
        {
          quality: '错误',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
          failureKind,
        },
        { episodeIndex: probedEpisodeIndex, isLazySource },
      );
    }
  } catch (error) {
    if (
      options.signal?.aborted ||
      isOffline() ||
      options.shouldSkip?.() ||
      (error as Error)?.name === 'AbortError'
    ) {
      restoreOrDelete();
      return;
    }
    if (!(error instanceof SourceProbeDeferredError)) throw error;
    if (!isCurrentTask() || state.entries.get(key)?.source === 'player') return;
    const retainedInfo =
      previousInfo?.hasError || previousInfo?.missingEpisode
        ? undefined
        : previousInfo;
    setEntry(key, {
      info: retainedInfo ?? { quality: '未知', loadSpeed: '未知', pingTime: 0 },
      ts: Date.now(),
      source: 'deferred',
      previousInfo: retainedInfo,
      retryAt: Date.now() + error.retryAfterSeconds * 1000,
    });
  } finally {
    releaseProbeSlot();
  }
}

export function resetProbes(preservePlayerKeys: Iterable<string> = []) {
  const preserve = new Set(preservePlayerKeys);
  for (const [key, entry] of Array.from(state.entries.entries())) {
    if (entry.source === 'player' && preserve.has(key)) continue;
    state.entries.delete(key);
  }
  emit();
}

export function seedProbeResults(
  results: Iterable<readonly [string, VideoInfo]>,
  now = Date.now(),
) {
  let mutated = false;
  const iter = results[Symbol.iterator]();
  while (true) {
    const { done, value } = iter.next();
    if (done) break;
    const [key, info] = value;
    // 预计算结果没有测量时间，只补空位，避免覆盖面板新结果或给旧结果续期。
    if (state.entries.has(key)) continue;
    state.entries.set(key, { info, ts: now, source: 'probe' });
    mutated = true;
  }
  if (mutated) {
    evictOverflowEntries();
    emit();
  }
}

emit();
