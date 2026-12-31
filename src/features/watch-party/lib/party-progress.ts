import type { PartyEpisode } from '@/features/watch-party/types';
import type { PlayRecord } from '@/lib/types';

// 进房看一眼就走不应改写个人进度
const PROGRESS_HOLD_SECONDS = 180;
// 与个人进度相差不超过此值视为接着看；后台标签页的计时最长一分钟触发一次
const CONTIGUOUS_SECONDS = 120;
// 下一集开头这段时间内仍算接着看，容纳片头跳过
const NEXT_EPISODE_SECONDS = 180;
const FINISHED_RATIO = 0.9;
const MAX_RETRY_DELAY_MS = 30_000;

export type PersonalProgress = {
  episode: PartyEpisode;
  time: number;
  duration: number;
};
type Work = { title: string; year: string };
type LoadProgress = (work: Work) => Promise<PersonalProgress | null>;

export function toPersonalProgress(record: PlayRecord): PersonalProgress {
  return {
    episode: {
      index: Math.max(0, record.index - 1),
      groupLabel: record.group_label,
      groupIndex: record.group_index,
      groupTotal: record.group_total,
    },
    time: record.play_time,
    duration: record.total_time,
  };
}

export async function loadPersonalProgress({
  title,
  year,
}: Work): Promise<PersonalProgress | null> {
  const response = await fetch(
    `/api/playrecords?${new URLSearchParams({ title, year })}`,
  );
  if (!response.ok) throw new Error(`读取个人进度失败: ${response.status}`);
  const [record] = Object.values(
    (await response.json()) as Record<string, PlayRecord>,
  );
  return record ? toPersonalProgress(record) : null;
}

/**
 * 跟随观影室时决定能否写个人进度：从个人进度处接着看才写，跳着看不写。
 * 须由 Provider 持有：房主换源会重新挂载播放页，退出房间后仍要保护原进度。
 */
export class PartyProgressGuard {
  private key = '';
  private baseline: PersonalProgress | null = null;
  // merged：已接上个人进度，此后与平时一样保存
  private relation: 'loading' | 'behind' | 'ahead' | 'merged' = 'loading';
  private watchedSeconds = 0;
  private last: { index: number; time: number } | null = null;
  private left = false;
  private disposed = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly load: LoadProgress = loadPersonalProgress) {}

  /** 开始保护该作品；live 为进房前正在播放的位置，比服务端记录更新。 */
  enter(work: Work, live?: PersonalProgress | null): void {
    this.disposed = false;
    const key = JSON.stringify([work.title, work.year]);
    if (key === this.key && !this.left) return;
    this.left = false;
    if (key === this.key && this.isHeld()) {
      // 仍受保护时，画面可能停在上个房间的位置，不能拿它当个人进度。
      this.watchedSeconds = 0;
      this.last = null;
      if (this.baseline) this.relation = 'loading';
      return;
    }
    this.release();
    this.key = key;
    this.relation = 'loading';
    this.watchedSeconds = 0;
    if (live) this.settle(live);
    else this.read(work, key, 0);
  }

  leave(): void {
    this.left = true;
  }

  release(): void {
    this.key = '';
    this.baseline = null;
    this.last = null;
    this.stopRetry();
  }

  /** 卸载时只停重试：播放页的卸载保存晚于 Provider 清理，此时仍须拦住。 */
  dispose(): void {
    this.disposed = true;
    this.stopRetry();
  }

  addWatchedSecond(): void {
    if (this.key) this.watchedSeconds += 1;
  }

  locate(
    episodeIndex: number,
    time: number,
    toIndex: (episode: PartyEpisode) => number,
  ): void {
    const { baseline, last } = this;
    this.last = { index: episodeIndex, time };
    if (!baseline || this.relation === 'merged') return;
    const ownIndex = toIndex(baseline.episode);
    if (
      episodeIndex < ownIndex ||
      (episodeIndex === ownIndex && time < baseline.time)
    ) {
      this.relation = 'behind';
      return;
    }
    const finished =
      baseline.duration > 0 &&
      baseline.time >= baseline.duration * FINISHED_RATIO;
    // 从更早的集直接跳到下一集，个人记录所在的那一集并没有看
    const reachedOwn =
      last?.index === ownIndex &&
      Math.abs(last.time - baseline.time) <= CONTIGUOUS_SECONDS;
    const contiguous =
      episodeIndex === ownIndex
        ? time <= baseline.time + CONTIGUOUS_SECONDS
        : episodeIndex === ownIndex + 1 &&
          time <= NEXT_EPISODE_SECONDS &&
          (finished || reachedOwn);
    this.relation = contiguous ? 'merged' : 'ahead';
  }

  isHeld(): boolean {
    return (
      !!this.key &&
      (this.relation !== 'merged' ||
        this.watchedSeconds < PROGRESS_HOLD_SECONDS)
    );
  }

  /** 未被房间接上的个人进度，供退出后选择是否回去。 */
  pendingReturn(): PersonalProgress | null {
    return this.relation === 'behind' || this.relation === 'ahead'
      ? this.baseline
      : null;
  }

  private stopRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private settle(baseline: PersonalProgress | null): void {
    this.baseline = baseline;
    // 有个人进度时等首次定位再判断
    if (!baseline) this.relation = 'merged';
  }

  // 读不到记录不能当作没有记录，否则会覆盖原进度
  private read(work: Work, key: string, attempt: number): void {
    this.load(work).then(
      (baseline) => {
        if (key === this.key) this.settle(baseline);
      },
      () => {
        if (key !== this.key || this.disposed) return;
        this.retryTimer = setTimeout(
          () => this.read(work, key, attempt + 1),
          Math.min(1_000 * 2 ** attempt, MAX_RETRY_DELAY_MS),
        );
      },
    );
  }
}
