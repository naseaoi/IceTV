import type { PartyPlayback } from '@/features/watch-party/types';

// 误差超过此值才开始微调，降到停止值以下才恢复原速，避免在边界反复切换
const NUDGE_START_SECONDS = 1;
const NUDGE_STOP_SECONDS = 0.3;
const SEEK_SECONDS = 3;
const NUDGE_RATIO = 0.05;
// 跳转后的缓冲常留下 2 秒左右误差，按小幅微调要追近一分钟
const FAST_NUDGE_SECONDS = 1.5;
const FAST_NUDGE_RATIO = 0.1;
// 跳转后需要重新缓冲，期间误差必然变大；间隔内不再跳转，避免慢网反复中断加载
const SEEK_COOLDOWN_MS = 8_000;
// 停在片尾前，避免推算位置越过时长触发成员侧的播完处理
const END_MARGIN_SECONDS = 1;

export type PartyClock = { now: () => number };

/** 取往返最短的样本估算服务端时钟，网络抖动只会让样本更不可信。 */
export class ServerClock implements PartyClock {
  private samples: { offset: number; roundTrip: number }[] = [];
  private stale = false;

  sample(sentAt: number, receivedAt: number, serverNow: number): void {
    if (this.stale) this.samples = [];
    this.stale = false;
    const roundTrip = Math.max(0, receivedAt - sentAt);
    this.samples.push({
      offset: serverNow - (sentAt + receivedAt) / 2,
      roundTrip,
    });
    if (this.samples.length > 8) this.samples.shift();
  }

  // 设备休眠或手动改时间后旧样本失效；新样本到达前仍沿用旧值，避免按本机时间误跳
  invalidate(): void {
    this.stale = true;
  }

  now(): number {
    let best = this.samples[0];
    for (const sample of this.samples) {
      if (sample.roundTrip < best.roundTrip) best = sample;
    }
    return Date.now() + (best?.offset ?? 0);
  }
}

export function projectPartyPosition(
  playback: PartyPlayback,
  serverNow: number,
  duration?: number,
): number {
  const elapsed = playback.playing
    ? (Math.max(0, serverNow - playback.serverAt) / 1000) * playback.rate
    : 0;
  const position = playback.position + elapsed;
  return duration && Number.isFinite(duration) && duration > END_MARGIN_SECONDS
    ? Math.min(position, duration - END_MARGIN_SECONDS)
    : position;
}

export type FollowAdjustment =
  | { kind: 'seek'; position: number }
  | { kind: 'rate'; rate: number };

export function decideFollowAdjustment({
  position,
  expected,
  target,
  currentRate,
  now,
  lastSeekAt,
}: {
  position: number;
  expected: number;
  target: PartyPlayback;
  currentRate: number;
  now: number;
  lastSeekAt: number;
}): FollowAdjustment {
  const drift = position - expected;
  const distance = Math.abs(drift);
  if (!target.playing) {
    return distance > NUDGE_START_SECONDS
      ? { kind: 'seek', position: expected }
      : { kind: 'rate', rate: target.rate };
  }
  if (distance > SEEK_SECONDS && now - lastSeekAt >= SEEK_COOLDOWN_MS) {
    return { kind: 'seek', position: expected };
  }
  const nudging = Math.abs(currentRate - target.rate) > 0.001;
  const shouldNudge =
    distance > (nudging ? NUDGE_STOP_SECONDS : NUDGE_START_SECONDS);
  const ratio = distance > FAST_NUDGE_SECONDS ? FAST_NUDGE_RATIO : NUDGE_RATIO;
  return {
    kind: 'rate',
    rate: shouldNudge
      ? target.rate * (drift > 0 ? 1 - ratio : 1 + ratio)
      : target.rate,
  };
}
