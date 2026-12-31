'use client';

import type Artplayer from 'artplayer';
import {
  MutableRefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';

import { formatTimeSimple } from '@/features/play/lib/formatTime';
import { createPlayerPrompt } from '@/features/play/lib/playerPrompt';
import {
  type ResumeMode,
  applyResumeTime,
  isProgrammaticResumeSeek,
} from '@/features/play/lib/resumePlayback';
import {
  type DetachReason,
  matchesPartyTarget,
  selectIsFollower,
  selectIsHost,
  useParty,
  usePartyState,
} from '@/features/watch-party/hooks/party-context';
import { PartyError } from '@/features/watch-party/lib/party-session';
import {
  decideFollowAdjustment,
  projectPartyPosition,
} from '@/features/watch-party/lib/party-sync';
import type {
  PartyEpisode,
  PartyPlayback,
  PartyPlaybackInput,
} from '@/features/watch-party/types';
import {
  getDisplayEpisodeCount,
  resolveEpisodeGroupPosition,
  resolvePlayRecordEpisode,
} from '@/lib/episode-groups';
import type { SearchResult } from '@/lib/types';
import { normalizeWorkTitle, normalizeWorkYear } from '@/lib/work-identity';

const HOST_REPORT_INTERVAL_MS = 5_000;
// 合并同一操作连续触发的事件
const HOST_REPORT_DEBOUNCE_MS = 100;
const HOST_REPORT_RETRY_MS = 2_000;
// 短暂缓冲不打断成员，持续卡住才让全房等待
const HOST_STALL_MS = 1_500;
const FOLLOW_INTERVAL_MS = 1_000;
// 解码器跳帧、恢复跳洞等内部跳转幅度小；更大的跳转才视为成员自己拖动
const USER_SEEK_MIN_SECONDS = 2.5;
const END_WAIT_SECONDS = 5;

function isRetryablePublishError(error: unknown): boolean {
  const status = error instanceof PartyError ? error.status : 0;
  return status === 0 || status === 429 || status >= 500;
}

function toPartyEpisode(detail: SearchResult, index: number): PartyEpisode {
  const position = resolveEpisodeGroupPosition(
    detail.episode_groups,
    index,
    detail.episodes.length,
  );
  if (!position) return { index };
  const label = detail.episode_groups?.[position.groupIndex]?.label;
  return {
    index,
    ...(label ? { groupLabel: label } : {}),
    groupIndex: position.episodeOffset + 1,
    groupTotal: position.groupCount,
  };
}

function fromPartyEpisode(detail: SearchResult, episode: PartyEpisode): number {
  return resolvePlayRecordEpisode(
    {
      index: episode.index + 1,
      group_label: episode.groupLabel,
      group_index: episode.groupIndex,
      group_total: episode.groupTotal,
    },
    detail.episode_groups,
    detail.episodes.length,
  ).episodeIndex;
}

function isSameWork(
  a: { title: string; year?: string },
  b: { title: string; year?: string },
): boolean {
  return (
    normalizeWorkTitle(a.title) === normalizeWorkTitle(b.title) &&
    normalizeWorkYear(a.year) === normalizeWorkYear(b.year)
  );
}

export type PartyOwnPosition = { episode: PartyEpisode; time: number };

export function usePartyPlayback({
  artPlayerRef,
  artPlayer,
  detailRef,
  detail,
  currentSource,
  currentId,
  currentEpisodeIndex,
  currentEpisodeIndexRef,
  videoTitleRef,
  videoYearRef,
  resumeTimeRef,
  resumeModeRef,
  clearTargetEpisodeProgressRef,
  lastPlaybackRateRef,
  blockAdEnabled,
  loading,
  isVideoLoading,
  onLeave,
}: {
  artPlayerRef: MutableRefObject<Artplayer | null>;
  artPlayer: Artplayer | null;
  detailRef: MutableRefObject<SearchResult | null>;
  detail: SearchResult | null;
  currentSource: string;
  currentId: string;
  currentEpisodeIndex: number;
  currentEpisodeIndexRef: MutableRefObject<number>;
  videoTitleRef: MutableRefObject<string>;
  videoYearRef: MutableRefObject<string>;
  resumeTimeRef: MutableRefObject<number | null>;
  resumeModeRef: MutableRefObject<ResumeMode>;
  clearTargetEpisodeProgressRef: MutableRefObject<boolean>;
  lastPlaybackRateRef: MutableRefObject<number>;
  blockAdEnabled: boolean;
  loading: boolean;
  isVideoLoading: boolean;
  // 不再身处房间时调用，用于恢复成员本机设置
  onLeave?: () => void;
}) {
  const { session, progressGuard, detachedRef, pageTargetRef, remount } =
    useParty();
  const isHost = usePartyState(selectIsHost);
  const isFollower = usePartyState(selectIsFollower);
  const joined = usePartyState((state) => state.status === 'joined');
  const roomId = usePartyState((state) => state.roomId);

  // 起播决策、播放器监听在事件回调里读取角色，不能等下一次渲染
  const followerRef = useRef(isFollower);
  followerRef.current = isFollower;
  pageTargetRef.current = {
    source: currentSource,
    id: currentId,
    blockAd: blockAdEnabled,
  };
  const loadingRef = useRef(true);
  loadingRef.current = loading || isVideoLoading;
  const decidingRef = useRef(true);
  decidingRef.current = loading;
  // 挂载时已是房主说明在刷新或换设备接管，起播须回到房间进度
  const hostReentryRef = useRef(isHost);
  const stalledAtRef = useRef(0);
  const pendingStopRef = useRef(false);
  const needsGestureRef = useRef(false);
  const lastSeekAtRef = useRef(0);
  const lastPositionRef = useRef(0);
  const programmaticPauseRef = useRef(false);
  // play() 返回后才可能派发 play 事件，标记由对应事件或失败回调清除。
  const programmaticPlayRef = useRef(false);
  // 挂载后才成为成员说明是播放中途进房，此刻的位置就是个人进度
  const watchedAloneRef = useRef(!isFollower);

  const matchesPage = useCallback(
    (playback: PartyPlayback) =>
      playback.source === detailRef.current?.source &&
      playback.videoId === detailRef.current?.id,
    [detailRef],
  );

  const getSettledVideo = useCallback((): HTMLVideoElement | null => {
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    if (
      !video ||
      loadingRef.current ||
      clearTargetEpisodeProgressRef.current ||
      video.readyState < HTMLMediaElement.HAVE_METADATA
    )
      return null;
    // 切换去广告会重建播放器，恢复点落地前读到的是片头
    const pendingResume = resumeTimeRef.current ?? 0;
    return pendingResume > 1 && video.currentTime < 1 ? null : video;
  }, [artPlayerRef, clearTargetEpisodeProgressRef, resumeTimeRef]);

  const samplePlayback = useCallback((): Omit<
    PartyPlaybackInput,
    'seq'
  > | null => {
    const current = detailRef.current;
    // 起播决策完成前集与位置都还是初始值，上报会把全房带回第 1 集
    if (!current?.episodes.length || decidingRef.current) return null;
    const video = getSettledVideo();
    const episode = toPartyEpisode(current, currentEpisodeIndexRef.current);
    const room = session.getState().playback;
    // 房主刷新后续播点还没读到时沿用房间进度，否则会把全房带回片头
    const pendingPosition =
      resumeTimeRef.current ??
      (room && matchesPage(room) && room.episode.index === episode.index
        ? projectPartyPosition(room, session.clock.now())
        : 0);
    const active = !!video && !video.paused && !video.ended;
    const stalled =
      active &&
      stalledAtRef.current > 0 &&
      Date.now() - stalledAtRef.current >= HOST_STALL_MS;
    return {
      source: current.source,
      videoId: current.id,
      title: videoTitleRef.current || current.title,
      year: videoYearRef.current || current.year || '',
      cover: current.poster || undefined,
      episode,
      position: Math.max(0, video ? video.currentTime : pendingPosition),
      playing: active && !stalled,
      stalled,
      rate: video?.playbackRate || lastPlaybackRateRef.current || 1,
      blockAd: pageTargetRef.current?.blockAd ?? false,
      sampledAt: session.clock.now(),
    };
  }, [
    currentEpisodeIndexRef,
    detailRef,
    getSettledVideo,
    lastPlaybackRateRef,
    matchesPage,
    pageTargetRef,
    resumeTimeRef,
    session,
    videoTitleRef,
    videoYearRef,
  ]);

  // 本人当前看到的位置，供收到邀请时与房间进度对照
  const sampleOwnPosition = useCallback((): PartyOwnPosition | null => {
    const current = detailRef.current;
    const video = getSettledVideo();
    return current && video
      ? {
          episode: toPartyEpisode(current, currentEpisodeIndexRef.current),
          time: video.currentTime,
        }
      : null;
  }, [currentEpisodeIndexRef, detailRef, getSettledVideo]);

  // 房主：操作即时上报，另定时校准；失败时短暂重试最新状态，避免暂停后成员一直播下去
  const reportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPublishRef = useRef<Promise<unknown> | null>(null);
  const scheduleReport = useCallback(
    (delay = HOST_REPORT_DEBOUNCE_MS) => {
      if (!session.isHost()) return;
      if (reportTimerRef.current) clearTimeout(reportTimerRef.current);
      reportTimerRef.current = setTimeout(() => {
        reportTimerRef.current = null;
        const playback = session.isHost() ? samplePlayback() : null;
        if (!playback) return;
        const request = session.publish(playback);
        latestPublishRef.current = request;
        void request.catch((error: unknown) => {
          if (
            latestPublishRef.current !== request ||
            reportTimerRef.current !== null ||
            !session.isHost() ||
            !isRetryablePublishError(error)
          )
            return;
          scheduleReport(HOST_REPORT_RETRY_MS);
        });
      }, delay);
    },
    [samplePlayback, session],
  );

  useEffect(() => {
    if (!isHost) return;
    scheduleReport();
    const timer = setInterval(() => {
      const video = getSettledVideo();
      // 不覆盖已排期的上报，否则缓冲卡住的判定会被一再推迟
      if (video && !video.paused && !video.ended && !reportTimerRef.current)
        scheduleReport(0);
    }, HOST_REPORT_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      if (reportTimerRef.current) clearTimeout(reportTimerRef.current);
      reportTimerRef.current = null;
      latestPublishRef.current = null;
    };
  }, [isHost, getSettledVideo, scheduleReport]);

  useEffect(() => {
    scheduleReport();
  }, [
    blockAdEnabled,
    currentEpisodeIndex,
    detail,
    isVideoLoading,
    loading,
    scheduleReport,
  ]);

  const work = usePartyState((state) => state.playback?.title);
  const workYear = usePartyState((state) => state.playback?.year);
  useLayoutEffect(() => {
    if (!joined) watchedAloneRef.current = true;
    if (!isFollower || work === undefined) return;
    const current = detailRef.current;
    const video = watchedAloneRef.current ? getSettledVideo() : null;
    watchedAloneRef.current = false;
    const sameWork =
      !!current &&
      isSameWork(
        { title: videoTitleRef.current || current.title, year: current.year },
        { title: work, year: workYear },
      );
    progressGuard.enter(
      { title: work, year: workYear ?? '' },
      sameWork && video && video.currentTime > 1
        ? {
            episode: toPartyEpisode(current, currentEpisodeIndexRef.current),
            time: video.currentTime,
            duration: video.duration || 0,
          }
        : null,
    );
  }, [
    currentEpisodeIndexRef,
    detailRef,
    getSettledVideo,
    isFollower,
    joined,
    roomId,
    progressGuard,
    videoTitleRef,
    work,
    workYear,
  ]);

  const changeEpisodeRef = useRef<(index: number) => void>(() => undefined);
  const promptRef = useRef<ReturnType<typeof createPlayerPrompt> | null>(null);
  const promptKindRef = useRef('');

  const refreshPrompt = useCallback(() => {
    const prompt = promptRef.current;
    if (!prompt) return;
    const playback = session.getState().playback;
    let kind = '';
    if (followerRef.current && playback) {
      if (detachedRef.current) kind = 'detached';
      else if (!matchesPage(playback)) kind = 'unavailable';
      else if (needsGestureRef.current) kind = 'gesture';
    }
    const own =
      session.getState().status === 'idle'
        ? progressGuard.pendingReturn()
        : null;
    if (own) kind = 'progress';
    // 短提示由暂停状态变化或成员点播放触发，每秒跟随不重置其消失时间。
    if (
      !kind &&
      promptKindRef.current === 'hostStopped' &&
      playback &&
      !playback.playing &&
      followerRef.current &&
      getSettledVideo()
    )
      return;
    if (kind === promptKindRef.current && prompt.visible === (kind !== ''))
      return;
    promptKindRef.current = kind;
    if (!kind) {
      prompt.hide();
      return;
    }
    if (own) {
      const { index, groupIndex } = own.episode;
      const displayEpisodeCount = detailRef.current
        ? getDisplayEpisodeCount(detailRef.current)
        : 0;
      const label =
        displayEpisodeCount > 1 ? `第${groupIndex ?? index + 1}集 ` : '';
      prompt.show(`你原来看到${label}${formatTimeSimple(own.time)}`, [
        {
          label: '回到原进度',
          primary: true,
          onClick: () => returnToOwnRef.current(),
        },
        {
          label: '从这里继续',
          onClick: () => {
            progressGuard.release();
            refreshPromptRef.current();
          },
        },
      ]);
      return;
    }
    if (kind === 'unavailable') {
      prompt.show('无法播放房主的播放源', [
        { label: '重试', primary: true, onClick: remount },
      ]);
      return;
    }
    prompt.show(kind === 'gesture' ? '房主正在播放' : '已脱离同步', [
      {
        label: kind === 'gesture' ? '同步播放' : '回到同步',
        primary: true,
        onClick: () => rejoinRef.current(),
      },
    ]);
  }, [
    detachedRef,
    detailRef,
    getSettledVideo,
    matchesPage,
    progressGuard,
    remount,
    session,
  ]);
  const refreshPromptRef = useRef(refreshPrompt);
  refreshPromptRef.current = refreshPrompt;

  const returnToOwnRef = useRef<() => void>(() => undefined);
  returnToOwnRef.current = () => {
    const own = progressGuard.pendingReturn();
    const current = detailRef.current;
    const player = artPlayerRef.current;
    if (!own || !current || !player) return;
    const episodeIndex = fromPartyEpisode(current, own.episode);
    if (episodeIndex !== currentEpisodeIndexRef.current) {
      // 切集会保存离开的那一集，须在解除保护之前完成
      changeEpisodeRef.current(episodeIndex);
      resumeTimeRef.current = own.time;
      resumeModeRef.current = 'forced';
    } else if (!applyResumeTime(player, own.time)) {
      player.currentTime = own.time;
    }
    progressGuard.release();
    refreshPrompt();
  };

  const follow = useCallback(
    (stopPrompt?: 'notice' | 'offer') => {
      refreshPrompt();
      const playback = session.getState().playback;
      const current = detailRef.current;
      if (!playback || playback.playing || detachedRef.current)
        pendingStopRef.current = false;
      else if (stopPrompt === 'notice') pendingStopRef.current = true;
      if (
        !followerRef.current ||
        !playback ||
        !current ||
        detachedRef.current ||
        loading ||
        !matchesPage(playback)
      )
        return;

      const now = session.clock.now();
      const episodeIndex = fromPartyEpisode(current, playback.episode);
      if (episodeIndex !== currentEpisodeIndexRef.current) {
        changeEpisodeRef.current(episodeIndex);
        resumeTimeRef.current = projectPartyPosition(playback, now);
        resumeModeRef.current = 'forced';
        return;
      }

      const player = artPlayerRef.current;
      const video = getSettledVideo();
      if (!player || !video) return;
      // 等同步跳转完成；尚未跳转过说明正停在成员自己拖到的位置，不必等它缓冲
      const syncingSeek = video.seeking && lastSeekAtRef.current > 0;
      if (syncingSeek && playback.playing) return;
      const expected = projectPartyPosition(playback, now, video.duration);
      // 已自然播完，等房主换集；此时再播放会从头开始
      if (video.ended && video.duration - expected < END_WAIT_SECONDS) return;
      if (!playback.playing) {
        if (needsGestureRef.current) {
          needsGestureRef.current = false;
          refreshPrompt();
        }
        if (!video.paused) {
          programmaticPauseRef.current = true;
          video.pause();
        }
        if ((stopPrompt || pendingStopRef.current) && promptRef.current) {
          pendingStopRef.current = false;
          promptKindRef.current = 'hostStopped';
          promptRef.current.show(
            playback.stalled ? '房主缓冲中' : '房主已暂停',
            stopPrompt === 'offer'
              ? [
                  {
                    label: '自己继续看',
                    primary: true,
                    onClick: () => {
                      detachedRef.current = 'independent';
                      video.playbackRate = playback.rate;
                      refreshPrompt();
                      void player.play().catch(() => {
                        if (
                          detachedRef.current !== 'independent' ||
                          !video.paused
                        )
                          return;
                        rejoinRef.current(true);
                      });
                    },
                  },
                ]
              : [],
            4_000,
          );
        }
      } else if (
        video.paused &&
        !needsGestureRef.current &&
        !programmaticPlayRef.current
      ) {
        programmaticPlayRef.current = true;
        void Promise.resolve(player.play()).catch((error: unknown) => {
          programmaticPlayRef.current = false;
          if (
            error instanceof DOMException &&
            error.name === 'NotAllowedError' &&
            session.getState().playback?.playing &&
            !detachedRef.current &&
            followerRef.current
          ) {
            needsGestureRef.current = true;
            refreshPrompt();
          }
        });
        player.notice.show = '';
      }
      if (syncingSeek || needsGestureRef.current) return;

      const adjustment = decideFollowAdjustment({
        position: video.currentTime,
        expected,
        target: playback,
        currentRate: video.playbackRate,
        now: Date.now(),
        lastSeekAt: lastSeekAtRef.current,
      });
      if (adjustment.kind === 'seek') {
        lastSeekAtRef.current = Date.now();
        lastPositionRef.current = adjustment.position;
        if (!applyResumeTime(player, adjustment.position))
          video.currentTime = adjustment.position;
      } else if (Math.abs(video.playbackRate - adjustment.rate) > 0.001) {
        video.playbackRate = adjustment.rate;
      }
    },
    [
      artPlayerRef,
      currentEpisodeIndexRef,
      detachedRef,
      detailRef,
      getSettledVideo,
      loading,
      matchesPage,
      refreshPrompt,
      resumeModeRef,
      resumeTimeRef,
      session,
    ],
  );

  const followLatestRef = useRef(follow);
  followLatestRef.current = follow;
  const rejoinRef = useRef<(fromPlay?: boolean) => void>(() => undefined);
  rejoinRef.current = (fromPlay) => {
    detachedRef.current = null;
    needsGestureRef.current = false;
    lastSeekAtRef.current = 0;
    const { playback } = session.getState();
    if (playback && !matchesPartyTarget(pageTargetRef.current, playback)) {
      remount();
      return;
    }
    follow(fromPlay ? 'offer' : undefined);
  };

  // 不再跟随后恢复成员自己的倍速，并撤下同步提示；接任房主则延续全房倍速
  const stopFollowing = useCallback(() => {
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    const { playback } = session.getState();
    if (session.isHost() && playback)
      lastPlaybackRateRef.current = playback.rate;
    if (video) video.playbackRate = lastPlaybackRateRef.current;
    detachedRef.current = null;
    pendingStopRef.current = false;
    needsGestureRef.current = false;
    programmaticPlayRef.current = false;
    promptKindRef.current = '';
    promptRef.current?.hide();
  }, [artPlayerRef, detachedRef, lastPlaybackRateRef, session]);

  useEffect(() => {
    if (!isFollower) return;
    lastSeekAtRef.current = 0;
    let previous = session.getState().playback;
    const unsubscribe = session.subscribe(() => {
      const state = session.getState();
      const { playback } = state;
      if (
        state.roomId !== roomId ||
        !selectIsFollower(state) ||
        playback === previous
      )
        return;
      const stopped =
        playback &&
        !playback.playing &&
        previous &&
        (previous.playing || !!previous.stalled !== !!playback.stalled);
      previous = playback;
      followLatestRef.current(stopped ? 'notice' : undefined);
    });
    const timer = setInterval(
      () => followLatestRef.current(),
      FOLLOW_INTERVAL_MS,
    );
    return () => {
      unsubscribe();
      clearInterval(timer);
      stopFollowing();
    };
  }, [isFollower, roomId, session, stopFollowing]);

  // 退出房间后继续判断：刚被移出就离开页面，同样不应改写个人进度
  useEffect(() => {
    const timer = setInterval(() => {
      const current = detailRef.current;
      const video = getSettledVideo();
      if (!current || !video) return;
      const { playback } = session.getState();
      const following = followerRef.current && !detachedRef.current;
      // 跟随期间以房间位置为准，本机画面可能还停在进房前的位置
      if (!following || (playback && matchesPage(playback))) {
        progressGuard.locate(
          following && playback
            ? fromPartyEpisode(current, playback.episode)
            : currentEpisodeIndexRef.current,
          following && playback
            ? projectPartyPosition(
                playback,
                session.clock.now(),
                video.duration,
              )
            : video.currentTime,
          (episode) => fromPartyEpisode(current, episode),
        );
      }
      if (
        !video.paused &&
        !video.seeking &&
        video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
      )
        progressGuard.addWatchedSecond();
      if (session.getState().status === 'idle') refreshPrompt();
    }, 1_000);
    return () => clearInterval(timer);
  }, [
    currentEpisodeIndexRef,
    detachedRef,
    detailRef,
    getSettledVideo,
    matchesPage,
    progressGuard,
    refreshPrompt,
    session,
  ]);

  // 退出后自己选集或换源，即已决定从新的位置看
  const pageKey = `${currentSource}\n${currentId}\n${currentEpisodeIndex}`;
  const idle = usePartyState((state) => state.status === 'idle');
  const idlePageRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = idlePageRef.current;
    idlePageRef.current = idle ? pageKey : null;
    // 房主换集后随即关房时两者同次提交，那次换集不是本人的选择
    if (!idle || previous === null || previous === pageKey) return;
    progressGuard.release();
    refreshPrompt();
  }, [idle, pageKey, progressGuard, refreshPrompt]);

  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;
  const wasJoinedRef = useRef(joined);
  useEffect(() => {
    if (wasJoinedRef.current && !joined) {
      onLeaveRef.current?.();
      refreshPromptRef.current();
    }
    wasJoinedRef.current = joined;
  }, [joined]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') session.resync();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [session]);

  // 播放器实例级监听：房主据此上报，成员据此识别自己的操作
  useEffect(() => {
    if (!artPlayer?.video) return;
    const video = artPlayer.video as HTMLVideoElement;
    promptRef.current = createPlayerPrompt(artPlayer, 'start');
    promptKindRef.current = '';
    const detach = (reason: DetachReason) => {
      const playback = session.getState().playback;
      if (
        !followerRef.current ||
        detachedRef.current ||
        // 已落到备用源的成员本就没有跟随，再次播放不能把页面重挂回失效的源
        !playback ||
        !matchesPage(playback) ||
        document.visibilityState === 'hidden' ||
        !getSettledVideo()
      )
        return;
      pendingStopRef.current = false;
      detachedRef.current = reason;
      video.playbackRate = playback.rate;
      refreshPrompt();
    };
    const listeners: Partial<
      Record<keyof HTMLVideoElementEventMap, () => void>
    > = {
      play: () => {
        const programmatic = programmaticPlayRef.current;
        programmaticPlayRef.current = false;
        const playback = session.getState().playback;
        // 自己暂停后再点播放即视为回到房间进度
        if (
          !programmatic &&
          followerRef.current &&
          detachedRef.current === 'paused'
        )
          rejoinRef.current(true);
        else if (
          followerRef.current &&
          !detachedRef.current &&
          playback &&
          !playback.playing
        ) {
          followLatestRef.current(programmatic ? undefined : 'offer');
        } else if (needsGestureRef.current) {
          needsGestureRef.current = false;
          refreshPrompt();
        }
        scheduleReport();
      },
      playing: () => {
        stalledAtRef.current = 0;
        scheduleReport();
      },
      pause: () => {
        const programmatic = programmaticPauseRef.current;
        programmaticPauseRef.current = false;
        if (
          !programmatic &&
          !video.ended &&
          session.getState().playback?.playing
        )
          detach('paused');
        scheduleReport();
      },
      waiting: () => {
        stalledAtRef.current ||= Date.now();
        scheduleReport(HOST_STALL_MS + HOST_REPORT_DEBOUNCE_MS);
      },
      seeking: () => {
        stalledAtRef.current ||= Date.now();
        if (
          !isProgrammaticResumeSeek(artPlayer, false) &&
          Math.abs(video.currentTime - lastPositionRef.current) >
            USER_SEEK_MIN_SECONDS
        )
          detach('seeked');
        scheduleReport(HOST_STALL_MS + HOST_REPORT_DEBOUNCE_MS);
      },
      seeked: () => {
        stalledAtRef.current = 0;
        lastPositionRef.current = video.currentTime;
        scheduleReport();
      },
      timeupdate: () => {
        stalledAtRef.current = 0;
        if (!video.seeking) lastPositionRef.current = video.currentTime;
      },
      ratechange: () => scheduleReport(),
      ended: () => scheduleReport(),
    };
    const entries = Object.entries(listeners);
    entries.forEach(([name, listener]) =>
      video.addEventListener(name, listener),
    );
    return () => {
      entries.forEach(([name, listener]) =>
        video.removeEventListener(name, listener),
      );
      programmaticPlayRef.current = false;
      programmaticPauseRef.current = false;
      promptRef.current?.hide();
      promptRef.current = null;
    };
  }, [
    artPlayer,
    detachedRef,
    getSettledVideo,
    matchesPage,
    refreshPrompt,
    scheduleReport,
    session,
  ]);

  useEffect(() => {
    if (isFollower) follow();
  }, [isFollower, roomId, follow, isVideoLoading, detail, artPlayer]);

  // 起播前由播放页调用：跟随者与重新进入的房主由房间决定集与位置，不读个人历史
  const resolveStart = useCallback(
    (current: SearchResult) => {
      const playback = session.getState().playback;
      const reentry = hostReentryRef.current && session.isHost();
      hostReentryRef.current = false;
      if (
        !(followerRef.current || reentry) ||
        !playback ||
        !matchesPage(playback)
      )
        return null;
      return {
        episodeIndex: fromPartyEpisode(current, playback.episode),
        resumeTime: projectPartyPosition(playback, session.clock.now()),
      };
    },
    [matchesPage, session],
  );

  const isProgressHeld = useCallback(
    () => progressGuard.isHeld(),
    [progressGuard],
  );

  return {
    followerRef,
    changeEpisodeRef,
    resolveStart,
    isProgressHeld,
    samplePlayback,
    sampleOwnPosition,
  };
}
