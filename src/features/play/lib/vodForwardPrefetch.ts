import {
  type FragmentInFlightRegistration,
  type FragmentMemoryCache,
  fragmentMemoryCache,
  isCacheableFragmentUrl,
} from '@/features/play/lib/fragmentMemoryCache';
import {
  type PreloadFetcher,
  defaultPreloadFetcher,
  isSlowOrSaveDataNetwork,
  loadSegmentEntry,
  SEGMENT_PRELOAD_MAX_BYTES,
} from '@/features/play/lib/preloadSegment';
import { normalizeSegmentCacheKey } from '@/lib/segment-cache-key';

type ForwardPrefetchFragment = {
  type?: string;
  sn?: number | string;
  level?: number;
  url?: string;
  bitrateTest?: boolean;
  gap?: boolean;
  byteRange?: ReadonlyArray<number>;
  byteRangeStartOffset?: number;
  byteRangeEndOffset?: number;
};

type ForwardPrefetchLevelDetails = {
  live?: boolean;
  startSN?: number;
  fragments?: ReadonlyArray<ForwardPrefetchFragment | null | undefined>;
};

type ForwardPrefetchHls = {
  config?: {
    fragLoadPolicy?: {
      default?: {
        maxTimeToFirstByteMs?: number;
        maxLoadTimeMs?: number;
      };
    };
  };
  levels?: ReadonlyArray<{
    details?: ForwardPrefetchLevelDetails | null;
  } | null> | null;
};

export type ForwardPrefetchEventData =
  | {
      frag?: ForwardPrefetchFragment | null;
      part?: unknown;
    }
  | null
  | undefined;

export type VodForwardPrefetchOptions = {
  hls: ForwardPrefetchHls;
  lookahead: number;
  cache?: FragmentMemoryCache;
  fetcher?: PreloadFetcher;
  maxBytes?: number;
};

export type VodForwardPrefetchController = {
  handleFragmentLoading: (data: ForwardPrefetchEventData) => void;
  handleFragmentLoaded: (data: ForwardPrefetchEventData) => void;
  reset: () => void;
  dispose: () => void;
};

type ActivePrefetch = {
  controller: AbortController;
  registration: FragmentInFlightRegistration | null;
  cancelled: boolean;
};

const EMPTY_KEYS: ReadonlySet<string> = new Set();

function hasByteRange(frag: ForwardPrefetchFragment): boolean {
  if (Array.isArray(frag.byteRange) && frag.byteRange.length > 0) {
    return true;
  }
  return (
    typeof frag.byteRangeStartOffset === 'number' ||
    typeof frag.byteRangeEndOffset === 'number'
  );
}

function isProxySegmentUrl(url: string): boolean {
  try {
    return new URL(url).pathname.startsWith('/api/proxy/');
  } catch {
    return true;
  }
}

function isMainMediaFragment(
  frag: ForwardPrefetchFragment | null | undefined,
  part?: unknown,
): frag is ForwardPrefetchFragment & { sn: number } {
  return (
    !!frag &&
    !part &&
    frag.type === 'main' &&
    typeof frag.sn === 'number' &&
    Number.isInteger(frag.sn) &&
    !frag.bitrateTest
  );
}

function resolvePrefetchableUrl(
  frag: ForwardPrefetchFragment | null | undefined,
): string | null {
  if (!isMainMediaFragment(frag) || frag.gap || hasByteRange(frag)) {
    return null;
  }
  if (!isCacheableFragmentUrl(frag.url) || isProxySegmentUrl(frag.url)) {
    return null;
  }
  return frag.url;
}

function findFragmentIndex(
  fragments: ReadonlyArray<ForwardPrefetchFragment | null | undefined>,
  sn: number,
  startSN?: number,
): number {
  if (typeof startSN === 'number') {
    const guessed = sn - startSN;
    if (
      guessed >= 0 &&
      guessed < fragments.length &&
      fragments[guessed]?.sn === sn
    ) {
      return guessed;
    }
  }
  return fragments.findIndex((item) => item?.sn === sn);
}

export function createVodForwardPrefetchController({
  hls,
  lookahead,
  cache = fragmentMemoryCache,
  fetcher = defaultPreloadFetcher,
  maxBytes = SEGMENT_PRELOAD_MAX_BYTES,
}: VodForwardPrefetchOptions): VodForwardPrefetchController {
  const windowLookahead = Math.max(0, Math.floor(lookahead));
  const active = new Map<string, ActivePrefetch>();
  const stored = new Map<string, () => boolean>();
  const failedKeys = new Set<string>();
  let enabled = false;
  let disposed = false;

  const cancelEntry = (key: string, entry: ActivePrefetch) => {
    entry.cancelled = true;
    active.delete(key);
    if (
      entry.registration &&
      stored.get(key) === entry.registration.evictStored
    ) {
      stored.delete(key);
    }
    entry.registration?.unregister();
    entry.registration = null;
    entry.controller.abort();
  };

  const pruneWindow = (windowKeys: ReadonlySet<string>) => {
    for (const [key, entry] of [...active.entries()]) {
      if (!windowKeys.has(key)) {
        cancelEntry(key, entry);
      }
    }
    for (const [key, evict] of [...stored.entries()]) {
      if (!windowKeys.has(key)) {
        stored.delete(key);
        evict();
      }
    }
    for (const key of [...failedKeys]) {
      if (!windowKeys.has(key)) {
        failedKeys.delete(key);
      }
    }
  };

  const clearAll = () => {
    pruneWindow(EMPTY_KEYS);
  };

  const startPrefetch = (key: string, url: string) => {
    const startAt = performance.now();
    const controller = new AbortController();
    const entry: ActivePrefetch = {
      controller,
      registration: null,
      cancelled: false,
    };
    active.set(key, entry);

    const policy = hls.config?.fragLoadPolicy?.default;
    const task = loadSegmentEntry(url, fetcher, controller.signal, maxBytes, {
      maxTimeToFirstByteMs: policy?.maxTimeToFirstByteMs,
      maxLoadTimeMs: policy?.maxLoadTimeMs,
      onProgress: ({ firstAt, loaded }) => {
        entry.registration?.updateProgress(firstAt, loaded);
      },
    })
      .then((result) => {
        const valid = !!result && result.complete;
        if (!valid && !entry.cancelled && !disposed) {
          failedKeys.add(key);
        }
        return valid ? result : null;
      })
      .finally(() => {
        if (active.get(key) === entry) {
          active.delete(key);
        }
      });

    const registration = cache.registerInFlight(url, task, startAt);
    if (!registration) {
      cancelEntry(key, entry);
      return;
    }
    entry.registration = registration;
    stored.set(key, registration.evictStored);
  };

  return {
    handleFragmentLoaded(data) {
      if (disposed) return;
      const frag = data?.frag;
      if (!isMainMediaFragment(frag, data?.part) || hasByteRange(frag)) return;
      enabled = true;
    },
    handleFragmentLoading(data) {
      if (disposed || !enabled || windowLookahead <= 0) return;
      const frag = data?.frag;
      // 非主轨、初始化段、LL-HLS part、测速分片不干扰主轨窗口
      if (!isMainMediaFragment(frag, data?.part)) return;

      const levelIndex = Number.isInteger(frag.level) ? Number(frag.level) : -1;
      const details =
        levelIndex >= 0 ? hls.levels?.[levelIndex]?.details : null;
      if (
        !details ||
        details.live !== false ||
        hasByteRange(frag) ||
        !Array.isArray(details.fragments) ||
        (frag.url && isProxySegmentUrl(frag.url))
      ) {
        clearAll();
        return;
      }

      const index = findFragmentIndex(
        details.fragments,
        frag.sn,
        details.startSN,
      );
      if (index < 0) {
        clearAll();
        return;
      }

      const currentKey =
        frag.url && isCacheableFragmentUrl(frag.url)
          ? normalizeSegmentCacheKey(frag.url)
          : null;
      const windowKeys = new Set<string>();
      if (currentKey) windowKeys.add(currentKey);

      const targets: Array<{ key: string; url: string }> = [];
      const end = Math.min(
        details.fragments.length,
        index + 1 + windowLookahead,
      );
      for (let i = index + 1; i < end; i += 1) {
        const candidateUrl = resolvePrefetchableUrl(details.fragments[i]);
        if (!candidateUrl) continue;
        const candidateKey = normalizeSegmentCacheKey(candidateUrl);
        windowKeys.add(candidateKey);
        if (candidateKey === currentKey) continue;
        if (!targets.some((item) => item.key === candidateKey)) {
          targets.push({ key: candidateKey, url: candidateUrl });
        }
      }

      // 仅取消并清理窗外预取与未消费缓存；当前片 N 若已在途或已缓存必须保留
      pruneWindow(windowKeys);

      if (isSlowOrSaveDataNetwork()) return;

      for (const target of targets) {
        if (
          failedKeys.has(target.key) ||
          active.has(target.key) ||
          cache.has(target.url) ||
          cache.hasInFlight(target.url)
        ) {
          continue;
        }
        startPrefetch(target.key, target.url);
      }
    },
    reset() {
      if (disposed) return;
      clearAll();
      enabled = false;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      enabled = false;
      clearAll();
    },
  };
}
