'use client';

import type Artplayer from 'artplayer';
import {
  MutableRefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  type PlaybackSessionReport,
  type PlaybackSessionReportResponse,
  PLAYBACK_BUCKET_MS,
} from '@/features/playback-stats/types';
import type { PartyInviteOffer } from '@/features/watch-party/types';
import { resolveEpisodeGroupPosition } from '@/lib/episode-groups';
import { showToast } from '@/lib/toast';
import type { SearchResult, WatchHistoryWrite } from '@/lib/types';
import {
  type WatchLevel,
  isWatchLevel,
  WATCH_LEVEL_UP_EVENT,
  watchLevelName,
} from '@/lib/watch-level';
import { normalizeWorkTitle, normalizeWorkYear } from '@/lib/work-identity';

export type PlaybackStatsEvent =
  | 'playing'
  | 'timeupdate'
  | 'pause'
  | 'waiting'
  | 'stalled'
  | 'seeking'
  | 'seeked'
  | 'ended'
  | 'error'
  | 'stop';

function announceWatchLevelUp(level: WatchLevel) {
  showToast(`观影等级升到 ${level} 级 · ${watchLevelName(level)}`, 'success', {
    key: 'watch-level-up',
  });
  window.dispatchEvent(new Event(WATCH_LEVEL_UP_EVENT));
}

type Sample = { monotonic: number; wall: number; position: number };
type SessionState = {
  partyRoomId: string;
  session: PlaybackSessionReport['session'];
  history: WatchHistoryWrite;
  buckets: Map<number, { total: number; acknowledged: number }>;
  sample: Sample | null;
  playing: boolean;
  // 短暂停顿仍保留在看状态（由服务端 150 秒过期），播完/出错/停止/离开立即清除
  watching: boolean;
  inFlight: boolean;
  queued: boolean;
};

type UsePlaybackStatsReporterParams = {
  artPlayerRef: MutableRefObject<Artplayer | null>;
  currentSourceRef: MutableRefObject<string>;
  currentIdRef: MutableRefObject<string>;
  videoTitleRef: MutableRefObject<string>;
  detailRef: MutableRefObject<SearchResult | null>;
  currentEpisodeIndexRef: MutableRefObject<number>;
  stableCurrentTimeRef: MutableRefObject<number>;
  // 所在观影室，空串表示不在房内
  partyRoomId?: string;
  // 上报时询问当前是否愿意接收观影室邀请
  acceptsPartyInvite?: () => boolean;
  readMutedPartyHosts?: () => string[];
  onPartyInvite?: (offer: PartyInviteOffer) => void;
};

const REPORT_INTERVAL_MS = 60_000;
const INITIAL_REPORT_WATCH_MS = 5_000;
const MAX_TICK_MS = 5_000;
// 暂停或断线后不再收到新人数，过期即隐藏
const VIEWER_COUNT_TTL_MS = 150_000;

function createSessionId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`.replace(
    /[^a-zA-Z0-9_-]/g,
    '',
  );
}

function workKey(session: PlaybackSessionReport['session']): string {
  return JSON.stringify([session.source, session.video_id]);
}

// 与服务端在看人数的合计口径一致
function viewerWorkKey(session: PlaybackSessionReport['session']): string {
  return JSON.stringify([
    normalizeWorkTitle(session.title),
    normalizeWorkYear(session.year),
  ]);
}

export function usePlaybackStatsReporter({
  artPlayerRef,
  currentSourceRef,
  currentIdRef,
  videoTitleRef,
  detailRef,
  currentEpisodeIndexRef,
  stableCurrentTimeRef,
  partyRoomId = '',
  acceptsPartyInvite,
  readMutedPartyHosts,
  onPartyInvite,
}: UsePlaybackStatsReporterParams) {
  const partyInvite = {
    acceptsPartyInvite,
    readMutedPartyHosts,
    onPartyInvite,
  };
  const partyInviteRef = useRef(partyInvite);
  partyInviteRef.current = partyInvite;
  const activeRef = useRef<SessionState | null>(null);
  const partyRoomIdRef = useRef(partyRoomId);
  const sessionsRef = useRef(new Map<string, SessionState>());
  const lastReportAtRef = useRef(0);
  // null 是本页删除墓碑，迟到的成功响应不能覆盖它。
  const historyIdsRef = useRef(new Map<string, string | null>());
  // 在看登记按页面而非统计会话，切集与进出观影室不会留下旧登记
  const [presenceId] = useState(createSessionId);
  // 服务端当前登记本页在看的作品，空串表示未登记
  const presenceWorkRef = useRef('');
  const initialReportedWorksRef = useRef(new Set<string>());
  const initialWatchMsRef = useRef(new Map<string, number>());
  const [viewerCount, setViewerCount] = useState(0);
  const viewerCountAtRef = useRef(0);

  const updateViewerCount = useCallback((count: number) => {
    viewerCountAtRef.current = performance.now();
    setViewerCount(Number.isFinite(count) && count > 0 ? Math.floor(count) : 0);
  }, []);

  const getActiveSession = useCallback(() => {
    const state = activeRef.current;
    return state &&
      state.session.source === currentSourceRef.current &&
      state.session.video_id === currentIdRef.current &&
      state.session.episode_index === currentEpisodeIndexRef.current + 1
      ? state
      : null;
  }, [currentSourceRef, currentIdRef, currentEpisodeIndexRef]);

  const readSample = useCallback((): Sample => {
    const position =
      artPlayerRef.current?.currentTime ?? stableCurrentTimeRef.current;
    return {
      monotonic: Math.floor(performance.now()),
      wall: Date.now(),
      position: Number.isFinite(position) ? Math.max(0, position) : 0,
    };
  }, [artPlayerRef, stableCurrentTimeRef]);

  const refreshMetadata = useCallback(
    (state: SessionState) => {
      const detail = detailRef.current;
      const group = resolveEpisodeGroupPosition(
        detail?.episode_groups,
        currentEpisodeIndexRef.current,
        detail?.episodes.length || 0,
      );
      const label = group
        ? detail?.episode_groups?.[group.groupIndex]?.label
        : undefined;
      state.history = {
        total_episodes: detail?.episodes.length || 1,
        ...(group
          ? {
              group_index: group.episodeOffset + 1,
              group_total: group.groupCount,
              ...(label ? { group_label: label } : {}),
            }
          : {}),
      };
      const duration = artPlayerRef.current?.duration || 0;
      Object.assign(state.session, {
        title: videoTitleRef.current,
        source_name: detail?.source_name || '',
        cover: detail?.poster || '',
        year: detail?.year || '',
        last_position: Math.floor(readSample().position),
        total_time:
          Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : 0,
        ended_at: Date.now(),
      });
    },
    [
      detailRef,
      currentEpisodeIndexRef,
      artPlayerRef,
      videoTitleRef,
      readSample,
    ],
  );

  const flushSession = useCallback(
    async function flush(state: SessionState) {
      if (state.inFlight) {
        state.queued = true;
        return;
      }
      // 进出观影室会换新会话，补报旧会话时本人仍在看
      const isWatching = ({ session }: SessionState) => {
        const active = activeRef.current;
        return (
          !!active?.watching &&
          viewerWorkKey(active.session) === viewerWorkKey(session)
        );
      };
      const buckets = Array.from(state.buckets, ([start, value]) => ({
        start,
        watch_ms: value.total,
        acknowledged: value.acknowledged,
      }))
        .filter((bucket) => bucket.watch_ms > bucket.acknowledged)
        .map(({ start, watch_ms }) => ({ start, watch_ms }));
      const reportedWork = viewerWorkKey(state.session);
      if (!buckets.length) {
        // 暂停时已报完时长，离开只撤下在看登记；带上历史会覆盖其他页面的新进度
        if (presenceWorkRef.current === reportedWork && !isWatching(state)) {
          presenceWorkRef.current = '';
          initialReportedWorksRef.current.delete(reportedWork);
          const report: PlaybackSessionReport = {
            session: { ...state.session },
            presenceId,
            watching: false,
          };
          // 失败由服务端过期兜底
          void fetch('/api/playback-stats/session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(report),
            keepalive: true,
          }).catch(() => undefined);
        }
        if (activeRef.current !== state)
          sessionsRef.current.delete(state.session.id);
        return;
      }

      state.inFlight = true;
      state.queued = false;
      let succeeded = false;
      try {
        // 长时间离线后的积压按接口上限拆批，每批仍发送累计值。
        for (let offset = 0; offset < buckets.length; offset += 100) {
          const key = workKey(state.session);
          const historyId = historyIdsRef.current.get(key);
          const watching = isWatching(state);
          const canAcceptPartyInvite =
            watching &&
            document.visibilityState === 'visible' &&
            partyInviteRef.current.acceptsPartyInvite?.();
          const mutedPartyHosts =
            partyInviteRef.current.readMutedPartyHosts?.() ?? [];
          const reportBuckets = buckets.slice(offset, offset + 100);
          const report: PlaybackSessionReport = {
            session: { ...state.session },
            presenceId,
            buckets: reportBuckets,
            watching,
            ...(canAcceptPartyInvite
              ? {
                  acceptPartyInvite: true,
                  ...(mutedPartyHosts.length ? { mutedPartyHosts } : {}),
                }
              : {}),
            ...(state.partyRoomId ? { partyRoomId: state.partyRoomId } : {}),
            ...(historyId === null
              ? {}
              : {
                  history: {
                    ...state.history,
                    ...(historyId ? { id: historyId } : {}),
                  },
                }),
          };
          const viewerCountAt = viewerCountAtRef.current;
          const response = await fetch('/api/playback-stats/session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(report),
            keepalive: true,
          });
          if (!response.ok) {
            throw new Error(
              `Playback stats request failed: ${response.status}`,
            );
          }
          const result: PlaybackSessionReportResponse = await response.json();
          if (watching) {
            presenceWorkRef.current = reportedWork;
            initialReportedWorksRef.current.add(reportedWork);
            initialWatchMsRef.current.delete(reportedWork);
          } else {
            if (presenceWorkRef.current === reportedWork)
              presenceWorkRef.current = '';
            // 播完会撤下登记，续播后须尽快重新登记
            initialReportedWorksRef.current.delete(reportedWork);
          }
          if (
            report.watching &&
            activeRef.current &&
            viewerWorkKey(activeRef.current.session) ===
              viewerWorkKey(report.session)
          ) {
            // 等待期间已收到实时推送的人数更新，不用旧响应覆盖
            if (viewerCountAtRef.current === viewerCountAt)
              updateViewerCount(result.viewerCount ?? 0);
            if (result.partyInvite)
              partyInviteRef.current.onPartyInvite?.(result.partyInvite);
          }
          if (isWatchLevel(result.levelUp?.level)) {
            announceWatchLevelUp(result.levelUp.level);
          }
          if (report.history?.id && result.historyId === null) {
            historyIdsRef.current.set(key, null);
          } else if (
            report.history &&
            typeof result.historyId === 'string' &&
            historyIdsRef.current.get(key) !== null
          ) {
            historyIdsRef.current.set(key, result.historyId);
          }
          for (const bucket of reportBuckets) {
            const value = state.buckets.get(bucket.start);
            if (value) value.acknowledged = bucket.watch_ms;
          }
        }
        succeeded = true;
      } catch (error) {
        console.warn('播放统计上报失败:', error);
      } finally {
        state.inFlight = false;
        // 失败等待下一次定时或强制上报，避免离线时立即重试形成循环。
        if (succeeded && state.queued) {
          void flush(state);
        } else if (
          succeeded &&
          activeRef.current !== state &&
          Array.from(state.buckets.values()).every(
            (bucket) => bucket.total === bucket.acknowledged,
          )
        ) {
          sessionsRef.current.delete(state.session.id);
        }
      }
    },
    [presenceId, updateViewerCount],
  );

  const reportPlaybackStats = useCallback(
    (force = false) => {
      const active = getActiveSession();
      if (active) refreshMetadata(active);
      const now = performance.now();
      if (force || now - lastReportAtRef.current >= REPORT_INTERVAL_MS) {
        lastReportAtRef.current = now;
        for (const state of sessionsRef.current.values())
          void flushSession(state);
      }
    },
    [getActiveSession, refreshMetadata, flushSession],
  );

  const openSession = useCallback(() => {
    const now = Date.now();
    const state: SessionState = {
      session: {
        id: createSessionId(),
        source: currentSourceRef.current,
        video_id: currentIdRef.current,
        episode_index: currentEpisodeIndexRef.current + 1,
        title: videoTitleRef.current,
        source_name: '',
        cover: '',
        year: '',
        started_at: now,
        ended_at: now,
        created_at: now,
        last_position: 0,
        total_time: 0,
      },
      partyRoomId: partyRoomIdRef.current,
      history: { total_episodes: 1 },
      buckets: new Map(),
      sample: null,
      playing: false,
      watching: false,
      inFlight: false,
      queued: false,
    };
    refreshMetadata(state);
    activeRef.current = state;
    sessionsRef.current.set(state.session.id, state);
    return state;
  }, [
    currentSourceRef,
    currentIdRef,
    videoTitleRef,
    currentEpisodeIndexRef,
    refreshMetadata,
  ]);

  // 时长按会话归属房间：在途或失败的上报会延后重发，沿用旧会话会算到另一侧
  useEffect(() => {
    if (partyRoomIdRef.current === partyRoomId) return;
    const previous = getActiveSession();
    if (previous) refreshMetadata(previous);
    partyRoomIdRef.current = partyRoomId;
    if (!previous) return;
    const next = openSession();
    next.playing = previous.playing;
    next.watching = previous.watching;
    next.sample = previous.sample;
    void flushSession(previous);
  }, [
    partyRoomId,
    getActiveSession,
    refreshMetadata,
    openSession,
    flushSession,
  ]);

  const startPlaybackStatsSession = useCallback(() => {
    const existing = getActiveSession();
    if (existing) return;
    const previous = activeRef.current;
    const wasWatching = previous?.watching ?? false;
    if (previous) {
      previous.playing = false;
      previous.watching = false;
      previous.sample = null;
    }
    activeRef.current = null;
    if (
      currentSourceRef.current &&
      currentIdRef.current &&
      videoTitleRef.current
    ) {
      const state = openSession();
      if (
        previous &&
        viewerWorkKey(previous.session) === viewerWorkKey(state.session)
      ) {
        // 同作品切集仍算在看
        state.watching = wasWatching;
      } else if (previous) {
        setViewerCount(0);
      }
    }
    if (previous) {
      void flushSession(previous);
      if (!previous.buckets.size)
        sessionsRef.current.delete(previous.session.id);
    }
  }, [
    getActiveSession,
    flushSession,
    currentSourceRef,
    currentIdRef,
    videoTitleRef,
    openSession,
  ]);

  const handlePlaybackStatsEvent = useCallback(
    (event: PlaybackStatsEvent) => {
      if (event === 'stop') {
        if (activeRef.current) {
          activeRef.current.playing = false;
          activeRef.current.watching = false;
          activeRef.current.sample = null;
        }
        reportPlaybackStats(true);
        return;
      }
      if (event === 'playing') startPlaybackStatsSession();
      const state = getActiveSession();
      if (!state) return;
      const video = artPlayerRef.current?.video;
      if (event === 'playing' || event === 'seeked') {
        state.playing =
          !!video &&
          !video.paused &&
          !video.seeking &&
          !video.ended &&
          !video.error &&
          video.readyState >= 3;
        if (state.playing) state.watching = true;
        else if (!video || video.ended || video.error) state.watching = false;
        state.sample = state.playing ? readSample() : null;
        return;
      }
      if (event !== 'timeupdate') {
        state.playing = false;
        state.sample = null;
        if (event === 'ended' || event === 'error') {
          state.watching = false;
        }
        if (event === 'pause' || event === 'ended' || event === 'error') {
          reportPlaybackStats(true);
        }
        return;
      }
      if (
        !video ||
        video.paused ||
        video.seeking ||
        video.ended ||
        video.error ||
        video.readyState < 3
      ) {
        state.playing = false;
        state.sample = null;
        if (!video || video.ended || video.error) state.watching = false;
        return;
      }
      // playing 事件触发时数据可能尚未就绪，由后续 timeupdate 补上计时起点
      if (!state.playing) {
        state.playing = true;
        state.watching = true;
        state.sample = readSample();
        return;
      }
      const next = readSample();
      const previous = state.sample;
      state.sample = next;
      refreshMetadata(state);
      if (!previous || next.position <= previous.position) return;
      const elapsed = next.monotonic - previous.monotonic;
      const wallElapsed = next.wall - previous.wall;
      // 休眠、后台节流与系统时钟跳变的间隔直接丢弃，不把拖欠时间补进统计。
      if (
        elapsed <= 0 ||
        elapsed > MAX_TICK_MS ||
        wallElapsed <= 0 ||
        wallElapsed > MAX_TICK_MS
      )
        return;
      let remaining = elapsed;
      let cursor = previous.wall;
      while (cursor < next.wall) {
        const start =
          Math.floor(cursor / PLAYBACK_BUCKET_MS) * PLAYBACK_BUCKET_MS;
        const end = Math.min(start + PLAYBACK_BUCKET_MS, next.wall);
        const milliseconds =
          end === next.wall
            ? remaining
            : Math.floor((elapsed * (end - cursor)) / wallElapsed);
        remaining -= milliseconds;
        if (milliseconds > 0) {
          const bucket = state.buckets.get(start) || {
            total: 0,
            acknowledged: 0,
          };
          bucket.total = Math.min(
            PLAYBACK_BUCKET_MS,
            bucket.total + milliseconds,
          );
          state.buckets.set(start, bucket);
        }
        cursor = end;
      }
      const currentViewerWorkKey = viewerWorkKey(state.session);
      if (!initialReportedWorksRef.current.has(currentViewerWorkKey)) {
        const watched =
          (initialWatchMsRef.current.get(currentViewerWorkKey) ?? 0) + elapsed;
        if (watched >= INITIAL_REPORT_WATCH_MS) {
          initialReportedWorksRef.current.add(currentViewerWorkKey);
          initialWatchMsRef.current.delete(currentViewerWorkKey);
          reportPlaybackStats(true);
        } else {
          initialWatchMsRef.current.set(currentViewerWorkKey, watched);
        }
      }
    },
    [
      startPlaybackStatsSession,
      getActiveSession,
      artPlayerRef,
      readSample,
      refreshMetadata,
      reportPlaybackStats,
    ],
  );

  useEffect(() => {
    const flush = () => reportPlaybackStats(true);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
      // 恢复可见性后从新采样点计时，避免跨页面冻结周期补算。
      if (activeRef.current) activeRef.current.sample = null;
    };
    // 先停止计时再上报，服务端据此立即移除在看记录
    const flushOnLeave = () => {
      if (activeRef.current) {
        activeRef.current.playing = false;
        activeRef.current.watching = false;
        activeRef.current.sample = null;
      }
      flush();
    };
    const timer = window.setInterval(() => {
      if (performance.now() - viewerCountAtRef.current >= VIEWER_COUNT_TTL_MS)
        setViewerCount(0);
      flush();
    }, REPORT_INTERVAL_MS);
    window.addEventListener('beforeunload', flushOnLeave);
    window.addEventListener('pagehide', flushOnLeave);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('beforeunload', flushOnLeave);
      window.removeEventListener('pagehide', flushOnLeave);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      flushOnLeave();
    };
  }, [reportPlaybackStats]);

  return {
    viewerCount,
    updateViewerCount,
    startPlaybackStatsSession,
    reportPlaybackStats,
    handlePlaybackStatsEvent,
  };
}
