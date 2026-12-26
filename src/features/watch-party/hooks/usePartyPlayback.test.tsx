import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';

import {
  type PersonalProgress,
  PartyProgressGuard,
} from '@/features/watch-party/lib/party-progress';
import {
  type PartyState,
  PartyError,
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
    publish: jest.fn(async () => undefined),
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
    expect($player).toBeEmptyDOMElement();
    setRoom({ playing: true });
    await act(async () => undefined);
    expect(video.paused).toBe(false);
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
      expect.objectContaining({ playing: false }),
    );
    act(() => video.fire('playing'));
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
