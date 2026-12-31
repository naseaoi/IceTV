import { getAuthInfoFromBrowserCookie } from '@/lib/auth.client';
import type { SearchResult } from '@/lib/types';

export const PLAYBACK_SEARCH_TIMEOUT_MS = 30_000;

export class PlaybackSearchError extends Error {
  readonly status?: number;

  constructor(message = '播放源搜索失败', status?: number) {
    super(message);
    this.name = 'PlaybackSearchError';
    this.status = status;
  }
}

export interface SearchStreamStartEvent {
  totalSources: number;
  sourceOrder: string[];
}

export interface SearchStreamSourceResultEvent {
  source: string;
  results: SearchResult[];
  sourceOrder: readonly string[];
}

export interface SearchStreamSourceErrorEvent {
  source: string;
}

export interface SearchStreamCompletion {
  results: SearchResult[];
  sourceOrder: string[];
  totalSources: number;
  failedSources: string[];
  truncated: boolean;
}

export interface SubscribePlaybackSearchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onStart?: (event: SearchStreamStartEvent) => void;
  onSourceResult?: (event: SearchStreamSourceResultEvent) => void;
  onSourceError?: (event: SearchStreamSourceErrorEvent) => void;
}

type RecordedEvent =
  | { type: 'start'; totalSources: number; sourceOrder: string[] }
  | { type: 'source_result'; source: string; results: SearchResult[] }
  | { type: 'source_error'; source: string };

interface StreamSubscriber {
  detached: boolean;
  onStart?: (event: SearchStreamStartEvent) => void;
  onSourceResult?: (event: SearchStreamSourceResultEvent) => void;
  onSourceError?: (event: SearchStreamSourceErrorEvent) => void;
  resolve: (completion: SearchStreamCompletion) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
}

interface SharedSearchTask {
  key: string;
  query: string;
  abort: AbortController;
  subscribers: Set<StreamSubscriber>;
  totalSources: number;
  sourceOrder: string[];
  results: SearchResult[];
  failedSources: string[];
  failedSourceSet: Set<string>;
  events: RecordedEvent[];
  completed: boolean;
  settled: boolean;
}

const activeTasks = new Map<string, SharedSearchTask>();

function createAbortError(): DOMException {
  return new DOMException('搜索已取消', 'AbortError');
}

export function normalizePlaybackSearchKey(query: string): string {
  return `${getAuthInfoFromBrowserCookie()?.username || ''}:${query.trim().replace(/\s+/g, ' ').toLowerCase()}`;
}

export function sortResultsBySourceOrder<T extends { source: string }>(
  results: readonly T[],
  sourceOrder: readonly string[],
): T[] {
  if (sourceOrder.length === 0 || results.length <= 1) {
    return [...results];
  }
  const orderMap = new Map<string, number>();
  sourceOrder.forEach((key, index) => {
    if (!orderMap.has(key)) orderMap.set(key, index);
  });
  return [...results].sort(
    (a, b) =>
      (orderMap.get(a.source) ?? Number.MAX_SAFE_INTEGER) -
      (orderMap.get(b.source) ?? Number.MAX_SAFE_INTEGER),
  );
}

function parseSseBuffer(
  buffer: string,
  flush: boolean,
): { payloads: Record<string, unknown>[]; rest: string } {
  const payloads: Record<string, unknown>[] = [];
  const blocks = buffer.split(/\r?\n\r?\n/);
  const rest = flush ? '' : (blocks.pop() ?? '');

  for (const block of blocks) {
    if (!block.trim()) continue;
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^ /, ''));
      }
    }
    if (dataLines.length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(dataLines.join('\n'));
      if (parsed && typeof parsed === 'object') {
        payloads.push(parsed as Record<string, unknown>);
      }
    } catch {
      // 忽略单条损坏帧，由结束/断流逻辑收尾
    }
  }

  return { payloads, rest };
}

function buildCompletion(
  task: SharedSearchTask,
  truncated: boolean,
): SearchStreamCompletion {
  return {
    results: [...task.results],
    sourceOrder: [...task.sourceOrder],
    totalSources: task.totalSources,
    failedSources: [...task.failedSources],
    truncated,
  };
}

function detachSubscriber(
  task: SharedSearchTask,
  subscriber: StreamSubscriber,
): boolean {
  if (subscriber.detached) return false;
  subscriber.detached = true;
  subscriber.cleanup();
  task.subscribers.delete(subscriber);
  if (task.subscribers.size === 0 && !task.settled) {
    task.settled = true;
    if (activeTasks.get(task.key) === task) {
      activeTasks.delete(task.key);
    }
    task.abort.abort();
  }
  return true;
}

function deliverEvent(
  subscriber: StreamSubscriber,
  event: RecordedEvent,
  sourceOrder: readonly string[],
): void {
  if (subscriber.detached) return;
  if (event.type === 'start') {
    subscriber.onStart?.({
      totalSources: event.totalSources,
      sourceOrder: [...event.sourceOrder],
    });
  } else if (event.type === 'source_result') {
    subscriber.onSourceResult?.({
      source: event.source,
      results: event.results,
      sourceOrder,
    });
  } else {
    subscriber.onSourceError?.({ source: event.source });
  }
}

function broadcastEvent(task: SharedSearchTask, event: RecordedEvent): void {
  task.events.push(event);
  for (const subscriber of Array.from(task.subscribers)) {
    deliverEvent(subscriber, event, task.sourceOrder);
  }
}

function settleTaskSuccess(task: SharedSearchTask, truncated: boolean): void {
  if (task.settled) return;
  task.settled = true;
  if (activeTasks.get(task.key) === task) {
    activeTasks.delete(task.key);
  }
  const subscribers = Array.from(task.subscribers);
  task.subscribers.clear();
  for (const subscriber of subscribers) {
    if (subscriber.detached) continue;
    subscriber.detached = true;
    subscriber.cleanup();
    subscriber.resolve(buildCompletion(task, truncated));
  }
}

function settleTaskFailure(task: SharedSearchTask, error: unknown): void {
  if (task.settled) return;
  task.settled = true;
  if (activeTasks.get(task.key) === task) {
    activeTasks.delete(task.key);
  }
  const subscribers = Array.from(task.subscribers);
  task.subscribers.clear();
  for (const subscriber of subscribers) {
    if (subscriber.detached) continue;
    subscriber.detached = true;
    subscriber.cleanup();
    subscriber.reject(error);
  }
}

function processPayload(
  task: SharedSearchTask,
  payload: Record<string, unknown>,
): boolean {
  const type = payload.type;
  if (type === 'start') {
    const sourceOrder = Array.isArray(payload.sources)
      ? payload.sources.filter(
          (item): item is string => typeof item === 'string' && item.length > 0,
        )
      : [];
    const totalSources =
      typeof payload.totalSources === 'number' &&
      Number.isFinite(payload.totalSources) &&
      payload.totalSources >= 0
        ? payload.totalSources
        : sourceOrder.length;
    task.sourceOrder = sourceOrder;
    task.totalSources = totalSources;
    broadcastEvent(task, { type: 'start', totalSources, sourceOrder });
    return false;
  }

  if (type === 'source_result') {
    const source = typeof payload.source === 'string' ? payload.source : '';
    const results = Array.isArray(payload.results)
      ? (payload.results as SearchResult[])
      : [];
    if (results.length > 0) {
      task.results.push(...results);
    }
    broadcastEvent(task, { type: 'source_result', source, results });
    return false;
  }

  if (type === 'source_error') {
    const source = typeof payload.source === 'string' ? payload.source : '';
    if (source && !task.failedSourceSet.has(source)) {
      task.failedSourceSet.add(source);
      task.failedSources.push(source);
    }
    broadcastEvent(task, { type: 'source_error', source });
    return false;
  }

  if (type === 'complete') {
    task.completed = true;
    return true;
  }

  return false;
}

async function runSearchStreamTask(task: SharedSearchTask): Promise<void> {
  try {
    const response = await fetch(
      `/api/search/ws?q=${encodeURIComponent(task.query)}`,
      {
        credentials: 'same-origin',
        signal: task.abort.signal,
      },
    );

    if (task.settled || task.abort.signal.aborted) {
      void response.body?.cancel?.().catch(() => undefined);
      return;
    }

    if (!response.ok) {
      void response.body?.cancel?.().catch(() => undefined);
      throw new PlaybackSearchError('播放源搜索失败', response.status);
    }

    let buffer = '';
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (!task.settled && !task.abort.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSseBuffer(buffer, false);
          buffer = parsed.rest;
          let completed = false;
          for (const payload of parsed.payloads) {
            if (processPayload(task, payload)) {
              completed = true;
              break;
            }
          }
          if (completed) {
            void reader.cancel().catch(() => undefined);
            break;
          }
        }
      } finally {
        reader.releaseLock();
      }
    } else if (typeof response.text === 'function') {
      buffer = await response.text();
    }

    if (task.settled || task.abort.signal.aborted) return;

    if (!task.completed && buffer.trim()) {
      const { payloads } = parseSseBuffer(buffer, true);
      for (const payload of payloads) {
        if (processPayload(task, payload)) {
          break;
        }
      }
    }

    if (task.settled || task.abort.signal.aborted) return;

    if (task.completed) {
      if (
        task.totalSources > 0 &&
        task.failedSources.length >= task.totalSources &&
        task.results.length === 0
      ) {
        settleTaskFailure(task, new PlaybackSearchError('播放源搜索失败'));
      } else {
        settleTaskSuccess(task, false);
      }
      return;
    }

    // 连接未收到 complete 就断开：有结果保留并按结束处理，无结果按失败处理
    if (task.results.length > 0) {
      settleTaskSuccess(task, true);
    } else {
      settleTaskFailure(task, new PlaybackSearchError('播放源搜索失败'));
    }
  } catch (error) {
    if (task.settled || task.abort.signal.aborted) return;
    if (error instanceof PlaybackSearchError) {
      settleTaskFailure(task, error);
      return;
    }
    if (task.results.length > 0) {
      settleTaskSuccess(task, true);
    } else {
      settleTaskFailure(task, new PlaybackSearchError('播放源搜索失败'));
    }
  }
}

export function subscribePlaybackSearch(
  query: string,
  options: SubscribePlaybackSearchOptions = {},
): Promise<SearchStreamCompletion> {
  const { signal, timeoutMs, onStart, onSourceResult, onSourceError } = options;
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  const trimmed = query.trim();
  const key = normalizePlaybackSearchKey(trimmed);
  let task = activeTasks.get(key);
  const isNew = !task;

  if (!task) {
    task = {
      key,
      query: trimmed,
      abort: new AbortController(),
      subscribers: new Set(),
      totalSources: 0,
      sourceOrder: [],
      results: [],
      failedSources: [],
      failedSourceSet: new Set(),
      events: [],
      completed: false,
      settled: false,
    };
    activeTasks.set(key, task);
  }

  const shared = task;

  return new Promise<SearchStreamCompletion>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = () => {
      if (detachSubscriber(shared, subscriber)) {
        reject(createAbortError());
      }
    };

    const subscriber: StreamSubscriber = {
      detached: false,
      onStart,
      onSourceResult,
      onSourceError,
      resolve,
      reject,
      cleanup: () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        signal?.removeEventListener('abort', onAbort);
      },
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    if (
      typeof timeoutMs === 'number' &&
      Number.isFinite(timeoutMs) &&
      timeoutMs > 0
    ) {
      timer = setTimeout(() => {
        timer = null;
        if (!detachSubscriber(shared, subscriber)) return;
        if (shared.results.length > 0) {
          resolve(buildCompletion(shared, true));
        } else {
          reject(new PlaybackSearchError('播放源搜索失败'));
        }
      }, timeoutMs);
    }

    if (!isNew) {
      for (const event of shared.events) {
        deliverEvent(subscriber, event, shared.sourceOrder);
        if (subscriber.detached) return;
      }
    }

    shared.subscribers.add(subscriber);

    if (isNew) {
      void runSearchStreamTask(shared);
    }
  });
}

export function clearPlaybackSearchStreams(): void {
  const pending = Array.from(activeTasks.values());
  activeTasks.clear();
  for (const task of pending) {
    if (task.settled) continue;
    task.settled = true;
    const subscribers = Array.from(task.subscribers);
    task.subscribers.clear();
    task.abort.abort();
    for (const subscriber of subscribers) {
      if (subscriber.detached) continue;
      subscriber.detached = true;
      subscriber.cleanup();
      subscriber.reject(createAbortError());
    }
  }
}
