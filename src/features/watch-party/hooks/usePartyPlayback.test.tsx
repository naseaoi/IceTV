import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';

import {
  type PersonalProgress,
  PartyProgressGuard,
} from '@/features/watch-party/lib/party-progress';
import {
  type PartyState,
  PartyError,
  PartySession,
} from '@/features/watch-party/lib/party-session';
import { ServerClock } from '@/features/watch-party/lib/party-sync';
import type { PartyPlayback } from '@/features/watch-party/types';
import type { SearchResult } from '@/lib/types';

import { PartyContext } from './party-context';
import { usePartyPlayback } from './usePartyPlayback';

const playback: PartyPlayback = {
  source: 'a',
  videoId: '1',
  title: '影片',
  year: '',
  episode: { index: 0 },
  position: 100,
  playing: true,
  rate: 1,
  blockAd: false,
  serverAt: 0,
  revision: 1,
};
const detail = {
  id: '1',
  source: 'a',
  title: '影片',
  year: '',
  episodes: ['u1', 'u2', 'u3'],
} as SearchResult;

class FakeVideo extends EventTarget {
  readyState = 4;
  paused = false;
  ended = false;
  seeking = false;
  playbackRate = 1;
  duration = 1_000;
  private time = 0;
  get currentTime() {
    return this.time;
  }
  set currentTime(value: number) {
    this.time = value;
    this.seeking = true;
    this.fire('seeking');
    this.seeking = false;
    this.fire('seeked');
  }
  // 正常播放推进，不产生跳转事件
  advanceTo(value: number) {
    this.time = value;
    this.fire('timeupdate');
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.fire('pause');
  }
  resume() {
    this.paused = false;
    this.fire('play');
    this.fire('playing');
  }
  fire(name: string) {
    this.dispatchEvent(new Event(name));
  }
}

function setup({
  selfId = 'me',
  room = playback,
  resumeTime = null as number | null,
  own = null as PersonalProgress | null,
} = {}) {
  const progressGuard = new PartyProgressGuard();
  const enter = progressGuard.enter.bind(progressGuard);
  // 省去异步读取：没有个人记录时直接放行
  progressGuard.enter = (work, live) => {
    enter(work, live ?? own ?? { episode: { index: 0 }, time: 0, duration: 0 });
  };
  let state: PartyState = {
    status: 'joined',
    connected: true,
    roomId: 'r',
    code: 'K7M2P9QX',
    listed: false,
    hasPassword: false,
    password: null,
    selfId,
    hostId: 'host',
    members: [],
    messages: [],
    closedReason: null,
    playback: { ...room, serverAt: Date.now() },
  };
  const listeners = new Set<() => void>();
  const session = {
    clock: new ServerClock(),
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isHost: () => state.status === 'joined' && state.selfId === state.hostId,
    publish: jest.fn<Promise<unknown>, Parameters<PartySession['publish']>>(
      async () => undefined,
    ),
    resync: jest.fn(),
  };
  const update = (patch: Partial<PartyState>) =>
    act(() => {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener());
    });
  const remount = jest.fn();
  const onLeave = jest.fn();
  const context = {
    session,
    progressGuard,
    detachedRef: { current: null },
    pageTargetRef: { current: null },
    remount,
  } as unknown as React.ContextType<typeof PartyContext>;

  const video = new FakeVideo();
  video.advanceTo(100);
  const $player = document.createElement('div');
  const player = {
    video,
    template: { $player },
    notice: { show: '' },
    on: jest.fn(),
    play: jest.fn(async () => video.resume()),
    get duration() {
      return video.duration;
    },
    get currentTime() {
      return video.currentTime;
    },
    set currentTime(value: number) {
      video.currentTime = value;
    },
  };
  const ref = <T,>(current: T) => ({ current });
  const refs = {
    currentEpisodeIndexRef: ref(0),
    resumeTimeRef: ref(resumeTime),
    resumeModeRef: ref<'history' | 'forced' | null>(null),
    lastPlaybackRateRef: ref(1.25),
    artPlayerRef: ref(player as never),
    detailRef: ref<SearchResult | null>(detail),
    videoTitleRef: ref('影片'),
    videoYearRef: ref(''),
    clearTargetEpisodeProgressRef: ref(false),
  };
  const view = renderHook(
    ({ loading, isVideoLoading }) =>
      usePartyPlayback({
        ...refs,
        artPlayer: player as never,
        detail,
        currentSource: 'a',
        currentId: '1',
        currentEpisodeIndex: refs.currentEpisodeIndexRef.current,
        blockAdEnabled: false,
        loading,
        isVideoLoading,
        onLeave,
      }),
    {
      initialProps: { loading: false, isVideoLoading: false },
      wrapper: ({ children }: { children: ReactNode }) => (
        <PartyContext.Provider value={context}>
          {children}
        </PartyContext.Provider>
      ),
    },
  );
  const tick = (ms = 1_000) => act(() => void jest.advanceTimersByTime(ms));
  const setRoom = (patch: Partial<PartyPlayback>) =>
    update({
      playback: { ...state.playback!, serverAt: Date.now(), ...patch },
    });
  return {
    view,
    video,
    player,
    $player,
    session,
    refs,
    remount,
    onLeave,
    update,
    setRoom,
    tick,
  };
}

beforeEach(() => jest.useFakeTimers('modern').setSystemTime(1_000_000));
afterEach(() => jest.useRealTimers());

describe('成员跟随', () => {
  it('误差小则微调倍速，误差大则跳转，且不回传给房主', () => {
    const { video, setRoom, tick, session } = setup();
    setRoom({ position: 101.3 });
    expect(video.playbackRate).toBeCloseTo(1.05);
    setRoom({ position: 300 });
    expect(video.currentTime).toBe(300);
    tick();
    expect(session.publish).not.toHaveBeenCalled();
  });

  it('跟随房主暂停与播放，程序暂停不算成员脱离', async () => {
    const { video, setRoom, $player } = setup();
    setRoom({ playing: false });
    expect(video.paused).toBe(true);
    expect($player).toHaveTextContent('房主已暂停');
    expect($player.querySelector('button')).toBeNull();
    setRoom({ playing: true });
    expect($player).toBeEmptyDOMElement();
    await act(async () => undefined);
    expect(video.paused).toBe(false);
  });

  it('校准立即调整位置，不触发播放页重新渲染', () => {
    const { video, view, setRoom } = setup();
    const initial = view.result.current;
    setRoom({ position: 300, revision: 2 });
    expect(video.currentTime).toBe(300);
    expect(view.result.current).toBe(initial);
  });

  it.each([true, false])(
    '加载时房主停止，画面就绪后只提示一次（缓冲：%s）',
    (stalled) => {
      const { view, setRoom, $player, tick } = setup();
      view.rerender({ loading: false, isVideoLoading: true });
      setRoom({ playing: false, stalled });
      tick();
      expect($player).toBeEmptyDOMElement();
      view.rerender({ loading: false, isVideoLoading: false });
      expect($player).toHaveTextContent(stalled ? '房主缓冲中' : '房主已暂停');
      tick(8000);
      expect($player).toBeEmptyDOMElement();
    },
  );

  it('加载期间换房后不展示旧房间的停止提示', () => {
    const { view, setRoom, update, $player } = setup();
    view.rerender({ loading: true, isVideoLoading: true });
    setRoom({ playing: false });
    update({ roomId: 'next' });
    view.rerender({ loading: false, isVideoLoading: false });
    expect($player).toBeEmptyDOMElement();
  });

  it('脱离后房主换源仍显示回到同步，点击后按最新目标重挂', () => {
    const { video, setRoom, $player, remount } = setup();
    act(() => {
      video.currentTime = 500;
    });
    setRoom({ source: 'b', videoId: '2' });
    expect($player).toHaveTextContent('已脱离同步');
    expect($player).toHaveTextContent('回到同步');
    expect(remount).not.toHaveBeenCalled();
    act(() => $player.querySelector('button')!.click());
    expect(remount).toHaveBeenCalledTimes(1);
  });

  it('成员落到备用源后自己暂停再播放，不重挂回失效的源', () => {
    const { video, setRoom, $player, remount } = setup();
    setRoom({ source: 'b', videoId: '2' });
    act(() => video.pause());
    act(() => video.resume());
    expect(remount).not.toHaveBeenCalled();
    expect($player).toHaveTextContent('无法播放房主的播放源');
  });

  it('暂停脱离期间房主只切换去广告，再播放时重挂', () => {
    const { video, setRoom, remount } = setup();
    act(() => video.pause());
    setRoom({ blockAd: true });
    act(() => video.resume());
    expect(remount).toHaveBeenCalledTimes(1);
  });

  it('暂停与缓冲切换时更新短提示，同状态校准和每秒跟随不重复提示', () => {
    const { setRoom, tick, $player } = setup();
    setRoom({ playing: false, stalled: true });
    expect($player).toHaveTextContent('房主缓冲中');
    expect($player.querySelector('button')).toBeNull();
    setRoom({ stalled: false });
    expect($player).toHaveTextContent('房主已暂停');
    tick(8_000);
    setRoom({ position: 101 });
    expect($player).toBeEmptyDOMElement();
  });

  it('房主缓冲时点播放立即暂停并提供单独播放，主动脱离后仅点回到同步才跟随', () => {
    const { video, setRoom, tick, $player } = setup();
    setRoom({ playing: false, stalled: true });
    act(() => video.resume());
    expect(video.paused).toBe(true);
    expect($player).toHaveTextContent('房主缓冲中');
    expect($player).toHaveTextContent('自己继续看');
    tick(8_000);
    expect($player).toBeEmptyDOMElement();
    act(() => video.resume());
    expect(video.paused).toBe(true);
    act(() => $player.querySelector('button')!.click());
    expect(video.paused).toBe(false);
    expect($player).toHaveTextContent('已脱离同步');
    setRoom({ playing: true, stalled: false, position: 300 });
    act(() => video.pause());
    act(() => video.resume());
    tick(8_000);
    expect(video.currentTime).toBe(100);
    expect($player).toHaveTextContent('回到同步');
    act(() => $player.querySelector('button')!.click());
    expect(video.currentTime).toBe(308);
    expect($player).toBeEmptyDOMElement();
  });

  it('自己暂停后房主也暂停，再点播放提示可自己继续看', () => {
    const { video, setRoom, $player } = setup();
    act(() => video.pause());
    setRoom({ playing: false });
    expect($player).toHaveTextContent('已脱离同步');
    act(() => video.resume());
    expect(video.paused).toBe(true);
    expect($player).toHaveTextContent('房主已暂停');
    expect($player).toHaveTextContent('自己继续看');
  });

  it('异步同步播放事件晚于房主再次暂停时不误判为成员点播放', () => {
    const { video, player, setRoom, $player } = setup();
    setRoom({ playing: false });
    player.play.mockImplementationOnce(async () => undefined);
    setRoom({ playing: true });
    setRoom({ playing: false });
    act(() => video.resume());
    expect(video.paused).toBe(true);
    expect($player.querySelector('button')).toBeNull();
    act(() => video.resume());
    expect($player).toHaveTextContent('自己继续看');
  });

  it.each([{ roomId: 'next' }, { status: 'idle' as const }, { hostId: 'me' }])(
    '换房、退出或成为房主撤下暂停提示 %j',
    (patch) => {
      const { video, setRoom, update, $player } = setup();
      setRoom({ playing: false });
      act(() => video.resume());
      expect($player).toHaveTextContent('自己继续看');
      update(patch);
      expect($player).not.toHaveTextContent('房主已暂停');
      expect($player).not.toHaveTextContent('自己继续看');
    },
  );

  it('画面未就绪或播放源不同时点播放不拦截，不遮住换源提示', () => {
    const { video, view, setRoom, $player } = setup();
    view.rerender({ loading: false, isVideoLoading: true });
    setRoom({ playing: false });
    act(() => video.resume());
    expect(video.paused).toBe(false);
    expect($player).toBeEmptyDOMElement();
    view.rerender({ loading: false, isVideoLoading: false });
    expect(video.paused).toBe(true);
    setRoom({ source: 'other' });
    act(() => video.resume());
    expect(video.paused).toBe(false);
    expect($player).toHaveTextContent('无法播放房主的播放源');
  });

  it('自己拖动后脱离同步，点「回到同步」追上', () => {
    const { video, setRoom, tick, $player } = setup();
    act(() => {
      video.currentTime = 500;
    });
    expect($player).toHaveTextContent('已脱离同步');
    setRoom({ position: 110 });
    tick();
    expect(video.currentTime).toBe(500);
    act(() => $player.querySelector('button')!.click());
    expect(video.currentTime).toBeCloseTo(111, 0);
    expect($player).toBeEmptyDOMElement();
  });

  it('拖到未缓冲的位置后点「回到同步」，不等该处加载完成', () => {
    const { video, $player } = setup();
    act(() => {
      video.currentTime = 500;
    });
    video.seeking = true;
    act(() => $player.querySelector('button')!.click());
    expect(video.currentTime).toBeCloseTo(100, 0);
  });

  it('自己暂停后不被拉回播放，再播放即重新跟上', () => {
    const { video, player, setRoom, tick } = setup();
    act(() => video.pause());
    tick(20_000);
    expect(player.play).not.toHaveBeenCalled();
    setRoom({ position: 200 });
    act(() => video.resume());
    expect(video.currentTime).toBe(200);
  });

  it('自动播放被拒时等成员点击一次', async () => {
    const { video, player, setRoom, tick, $player } = setup();
    setRoom({ playing: false });
    player.play.mockImplementation(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    setRoom({ playing: true });
    await act(async () => undefined);
    expect($player).toHaveTextContent('房主正在播放');
    tick(5_000);
    expect(player.play).toHaveBeenCalledTimes(1);

    player.play.mockImplementation(async () => video.resume());
    await act(async () => $player.querySelector('button')!.click());
    expect(video.paused).toBe(false);
    expect($player).toBeEmptyDOMElement();
  });

  it('房主换集时切到同一集并从房间位置起播', () => {
    const { view, setRoom, refs } = setup();
    const change = jest.fn((index: number) => {
      refs.currentEpisodeIndexRef.current = index;
      refs.resumeTimeRef.current = null;
    });
    view.result.current.changeEpisodeRef.current = change;
    setRoom({ episode: { index: 2 }, position: 40 });
    expect(change).toHaveBeenCalledWith(2);
    expect(refs.resumeTimeRef.current).toBe(40);
    expect(refs.resumeModeRef.current).toBe('forced');
  });

  it('起播位置取自房间；播放源不一致时不接管并可重试', () => {
    const { view, setRoom, remount, $player } = setup();
    jest.advanceTimersByTime(2_000);
    expect(view.result.current.resolveStart(detail)).toEqual({
      episodeIndex: 0,
      resumeTime: 102,
    });
    setRoom({ source: 'b' });
    expect(view.result.current.resolveStart(detail)).toBeNull();
    expect($player).toHaveTextContent('无法播放房主的播放源');
    act(() => $player.querySelector('button')!.click());
    expect(remount).toHaveBeenCalled();
  });

  it('未看满就退出房间时仍不写个人进度，并通知恢复本机设置', () => {
    const { view, update, onLeave, tick } = setup();
    tick(15_000);
    expect(onLeave).not.toHaveBeenCalled();
    update({ status: 'idle', playback: null });
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(view.result.current.isProgressHeld()).toBe(true);
    tick(180_000);
    expect(view.result.current.isProgressHeld()).toBe(false);
  });

  it('缓冲期间不累计观看时长，恢复后看满三分钟才写进度', () => {
    const { view, video, tick } = setup();
    video.readyState = HTMLMediaElement.HAVE_CURRENT_DATA;
    tick(180_000);
    expect(view.result.current.isProgressHeld()).toBe(true);
    video.readyState = HTMLMediaElement.HAVE_FUTURE_DATA;
    tick(180_000);
    expect(view.result.current.isProgressHeld()).toBe(false);
  });

  it('房内看满 3 分钟才写个人进度，退出房间后恢复自己的倍速', () => {
    const { view, video, update, setRoom, tick } = setup();
    expect(view.result.current.isProgressHeld()).toBe(true);
    for (let i = 0; i < 180; i += 1) {
      tick();
      video.advanceTo(100 + i + 1);
    }
    expect(view.result.current.isProgressHeld()).toBe(false);
    setRoom({ rate: 1.5, position: 280 });
    expect(video.playbackRate).toBeCloseTo(1.5);
    update({ status: 'idle', playback: null });
    expect(video.playbackRate).toBe(1.25);
    expect(view.result.current.followerRef.current).toBe(false);
    expect(view.result.current.isProgressHeld()).toBe(false);
  });
});

describe('房主上报', () => {
  it('操作立即上报，播放中每 5 秒校准，暂停后不再校准', () => {
    const { video, session, tick } = setup({ selfId: 'host' });
    tick(200);
    session.publish.mockClear();
    act(() => {
      video.currentTime = 400;
    });
    tick(200);
    expect(session.publish).toHaveBeenCalledTimes(1);
    expect(session.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ position: 400, playing: true }),
    );
    tick(5_100);
    expect(session.publish.mock.calls.length).toBeGreaterThanOrEqual(2);
    act(() => video.pause());
    tick(200);
    expect(session.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ playing: false }),
    );
    session.publish.mockClear();
    tick(20_000);
    expect(session.publish).not.toHaveBeenCalled();
  });

  it('短暂缓冲不打断全房，持续卡住才上报暂停', () => {
    const { video, session, tick } = setup({ selfId: 'host' });
    tick(200);
    session.publish.mockClear();
    act(() => video.fire('waiting'));
    tick(1_000);
    expect(session.publish).not.toHaveBeenCalled();
    tick(700);
    expect(session.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ playing: false, stalled: true }),
    );
    act(() => video.pause());
    tick(200);
    expect(session.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ playing: false, stalled: false }),
    );
    act(() => video.resume());
    tick(200);
    expect(session.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ playing: true }),
    );
  });

  it('刷新后续播点未就绪时沿用房间进度', () => {
    const { view, session, tick } = setup({ selfId: 'host' });
    tick(200);
    session.publish.mockClear();
    view.rerender({ loading: false, isVideoLoading: true });
    tick(200);
    const calls = session.publish.mock.calls as unknown as [
      { position: number },
    ][];
    expect(calls[calls.length - 1][0].position).toBeGreaterThanOrEqual(100);
  });

  it('起播决策完成前不上报，避免把全房带回第 1 集', () => {
    const { view, session, tick } = setup({ selfId: 'host' });
    tick(200);
    session.publish.mockClear();
    view.rerender({ loading: true, isVideoLoading: false });
    tick(6_000);
    expect(session.publish).not.toHaveBeenCalled();
  });

  it('重建播放器后恢复点落地前按恢复点上报', () => {
    const { video, refs, session, tick } = setup({ selfId: 'host' });
    tick(200);
    refs.resumeTimeRef.current = 600;
    video.advanceTo(0);
    act(() => video.fire('ratechange'));
    tick(200);
    expect(session.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ position: 600 }),
    );
  });

  it('重新进入的房主回到房间进度，之后换源不再受房间约束', () => {
    const { view } = setup({ selfId: 'host' });
    expect(view.result.current.resolveStart(detail)).toEqual({
      episodeIndex: 0,
      resumeTime: 100,
    });
    expect(view.result.current.resolveStart(detail)).toBeNull();
  });

  it('接任房主时延续全房倍速', () => {
    const { video, refs, update, session, tick } = setup();
    update({ hostId: 'me' });
    tick(200);
    expect(video.playbackRate).toBe(1);
    expect(refs.lastPlaybackRateRef.current).toBe(1);
    expect(session.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ rate: 1, playing: true }),
    );
  });

  it('播完立即上报，之后不再校准', () => {
    const { video, session, tick } = setup({ selfId: 'host' });
    tick(200);
    session.publish.mockClear();
    video.ended = true;
    act(() => video.fire('ended'));
    tick(20_000);
    expect(session.publish).toHaveBeenCalledTimes(1);
    expect(session.publish).toHaveBeenCalledWith(
      expect.objectContaining({ playing: false }),
    );
  });

  const ahead = {
    own: { episode: { index: 0 }, time: 90, duration: 1_000 },
    room: { ...playback, episode: { index: 2 }, position: 300 },
  };
  const joinAhead = () => {
    const party = setup(ahead);
    const changeEpisode = jest.fn((index: number) => {
      party.refs.currentEpisodeIndexRef.current = index;
    });
    party.view.result.current.changeEpisodeRef.current = changeEpisode;
    party.refs.currentEpisodeIndexRef.current = 2;
    party.tick(200_000);
    return { ...party, changeEpisode };
  };

  it('房间在个人进度之后时不写进度，退出后可回到原来的集与位置', () => {
    const { view, $player, refs, update, changeEpisode } = joinAhead();
    expect(view.result.current.isProgressHeld()).toBe(true);
    expect($player.textContent).not.toContain('你原来看到');
    // 切集会保存离开的那一集，此时仍须处于保护中
    changeEpisode.mockImplementation((index) => {
      expect(view.result.current.isProgressHeld()).toBe(true);
      refs.currentEpisodeIndexRef.current = index;
    });
    update({ status: 'idle', playback: null });
    expect($player.textContent).toContain('你原来看到第1集 01:30');
    act(() => $player.querySelectorAll('button')[0].click());
    expect(changeEpisode).toHaveBeenLastCalledWith(0);
    expect(refs.resumeTimeRef.current).toBe(90);
    expect(refs.resumeModeRef.current).toBe('forced');
    expect(view.result.current.isProgressHeld()).toBe(false);
    expect($player.textContent).not.toContain('你原来看到');
  });

  it('退出后选择从这里继续才开始写个人进度', () => {
    const { view, $player, update, tick, changeEpisode } = joinAhead();
    update({ status: 'idle', playback: null });
    tick(200_000);
    expect(view.result.current.isProgressHeld()).toBe(true);
    changeEpisode.mockClear();
    act(() => $player.querySelectorAll('button')[1].click());
    expect(view.result.current.isProgressHeld()).toBe(false);
    expect(changeEpisode).not.toHaveBeenCalled();
    tick(5_000);
    expect($player.textContent).not.toContain('你原来看到');
  });

  it('暂停上报挂起时超时后自动重试，成功后停止', async () => {
    const { video, session, tick } = setup({ selfId: 'host' });
    tick(200);
    const transport = new PartySession(jest.fn());
    const { fetch, EventSource } = globalThis;
    const send = jest.fn(async () => ({
      ok: true,
      json: async () => ({ serverNow: Date.now() }),
    }));
    Object.assign(globalThis, {
      fetch: send,
      EventSource: class extends EventTarget {
        close() {}
      },
    });
    try {
      send.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          sessionId: 's',
          snapshot: {
            ...session.getState(),
            inviteCode: 'K7M2P9QX',
            serverNow: Date.now(),
          },
          serverNow: Date.now(),
        }),
      });
      await transport.join('K7M2P9QX');
      await act(async () => Promise.resolve());
      session.publish.mockClear();
      session.publish.mockImplementation(transport.publish.bind(transport));
      send.mockImplementationOnce(() => new Promise(() => {}));
      act(() => video.pause());
      tick(200);
      await act(async () => tick(8_000));
      expect(session.publish).toHaveBeenCalledTimes(1);
      await act(async () => tick(2_000));
      expect(session.publish).toHaveBeenCalledTimes(2);
      expect(session.publish).toHaveBeenLastCalledWith(
        expect.objectContaining({ playing: false }),
      );
      tick(5_000);
      expect(session.publish).toHaveBeenCalledTimes(2);
    } finally {
      transport.dispose();
      Object.assign(globalThis, { fetch, EventSource });
    }
  });

  it('房主上报遇网络、429 或 5xx 失败时约 2 秒后重试最新状态，4xx 不重试', async () => {
    const { video, session, update, tick } = setup({ selfId: 'host' });
    tick(200);
    session.publish.mockClear();

    // 暂停上报连续遇网络与 503 失败，第 3 次成功
    session.publish
      .mockRejectedValueOnce(new PartyError('network', 'NETWORK', 0))
      .mockRejectedValueOnce(new PartyError('busy', 'RATE_LIMIT', 429))
      .mockRejectedValueOnce(new PartyError('server', '', 503))
      .mockResolvedValueOnce(undefined);

    act(() => video.pause());
    tick(200);
    await act(async () => Promise.resolve());
    expect(session.publish).toHaveBeenCalledTimes(1);

    // 2 秒前不重发
    tick(1_999);
    expect(session.publish).toHaveBeenCalledTimes(1);

    // 重试期间最新状态变化，重试发送最新位置
    video.advanceTo(250);
    tick(1);
    await act(async () => Promise.resolve());
    expect(session.publish).toHaveBeenCalledTimes(2);
    expect(session.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ playing: false, position: 250 }),
    );

    tick(2_000);
    await act(async () => Promise.resolve());
    expect(session.publish).toHaveBeenCalledTimes(3);

    tick(2_000);
    await act(async () => Promise.resolve());
    expect(session.publish).toHaveBeenCalledTimes(4);

    // 成功后不再重试
    tick(10_000);
    expect(session.publish).toHaveBeenCalledTimes(4);

    // 400 等非可重试错误不重试
    session.publish.mockClear();
    session.publish.mockRejectedValueOnce(
      new PartyError('bad', 'BAD_REQUEST', 400),
    );
    act(() => video.fire('ratechange'));
    tick(200);
    await act(async () => Promise.resolve());
    expect(session.publish).toHaveBeenCalledTimes(1);
    tick(10_000);
    expect(session.publish).toHaveBeenCalledTimes(1);

    // 失去房主身份后停止重试
    session.publish.mockClear();
    session.publish.mockRejectedValue(new PartyError('server', '', 500));
    act(() => video.fire('ratechange'));
    tick(200);
    await act(async () => Promise.resolve());
    expect(session.publish).toHaveBeenCalledTimes(1);
    update({ hostId: 'other' });
    tick(10_000);
    expect(session.publish).toHaveBeenCalledTimes(1);
  });
});
