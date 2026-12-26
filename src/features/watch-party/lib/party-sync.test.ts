import type { PartyPlayback } from '@/features/watch-party/types';

import {
  decideFollowAdjustment,
  projectPartyPosition,
  ServerClock,
} from './party-sync';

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
  serverAt: 10_000,
  revision: 1,
};

describe('ServerClock', () => {
  beforeEach(() => jest.useFakeTimers('modern').setSystemTime(1_000));
  afterEach(() => jest.useRealTimers());

  it('取往返最短的样本', () => {
    const clock = new ServerClock();
    clock.sample(0, 800, 9_000);
    clock.sample(1_000, 1_020, 6_010);
    expect(clock.now()).toBe(6_000);
  });

  it('失效后沿用旧偏移，直到新样本到达', () => {
    const clock = new ServerClock();
    clock.sample(1_000, 1_000, 6_000);
    clock.invalidate();
    expect(clock.now()).toBe(6_000);
    clock.sample(1_000, 1_400, 8_200);
    expect(clock.now()).toBe(8_000);
  });
});

describe('projectPartyPosition', () => {
  it('播放中按倍速推算，暂停时不动', () => {
    expect(projectPartyPosition({ ...playback, rate: 1.5 }, 14_000)).toBe(106);
    expect(projectPartyPosition({ ...playback, playing: false }, 14_000)).toBe(
      100,
    );
  });

  it('服务端时间落后时不倒退，且不越过片尾', () => {
    expect(projectPartyPosition(playback, 9_000)).toBe(100);
    expect(projectPartyPosition(playback, 60_000, 120)).toBe(119);
    expect(projectPartyPosition(playback, 14_000, NaN)).toBe(104);
  });
});

describe('decideFollowAdjustment', () => {
  const decide = (
    position: number,
    overrides: Partial<Parameters<typeof decideFollowAdjustment>[0]> = {},
  ) =>
    decideFollowAdjustment({
      position,
      expected: 100,
      target: playback,
      currentRate: 1,
      now: 100_000,
      lastSeekAt: 0,
      ...overrides,
    });

  it('误差在 1 秒内保持原速', () => {
    expect(decide(100.9)).toEqual({ kind: 'rate', rate: 1 });
  });

  it('1 到 3 秒内微调倍速，方向与误差相反，误差较大时追得更快', () => {
    expect(decide(98.6)).toEqual({ kind: 'rate', rate: 1.05 });
    expect(decide(101.4)).toEqual({ kind: 'rate', rate: 0.95 });
    expect(decide(97.5)).toEqual({ kind: 'rate', rate: 1.1 });
    expect(decide(102.5)).toEqual({ kind: 'rate', rate: 0.9 });
  });

  it('微调中降到 0.3 秒以下才恢复原速', () => {
    expect(decide(99.5, { currentRate: 1.05 })).toEqual({
      kind: 'rate',
      rate: 1.05,
    });
    expect(decide(99.8, { currentRate: 1.05 })).toEqual({
      kind: 'rate',
      rate: 1,
    });
  });

  it('超过 3 秒跳转，冷却期内改用微调', () => {
    expect(decide(90)).toEqual({ kind: 'seek', position: 100 });
    expect(decide(90, { lastSeekAt: 95_000 })).toEqual({
      kind: 'rate',
      rate: 1.1,
    });
  });

  it('房主暂停时误差超过 1 秒直接对齐', () => {
    const target = { ...playback, playing: false };
    expect(decide(98.5, { target, lastSeekAt: 99_999 })).toEqual({
      kind: 'seek',
      position: 100,
    });
    expect(decide(99.5, { target })).toEqual({ kind: 'rate', rate: 1 });
  });
});
