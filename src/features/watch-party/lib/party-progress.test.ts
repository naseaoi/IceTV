import type { PartyEpisode } from '@/features/watch-party/types';

import { type PersonalProgress, PartyProgressGuard } from './party-progress';

const work = { title: '影片', year: '2024' };
const own = (index: number, time: number, duration = 2_400) => ({
  episode: { index },
  time,
  duration,
});
const toIndex = (episode: PartyEpisode) => episode.index;
const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

async function enter(baseline: PersonalProgress | null) {
  const guard = new PartyProgressGuard(async () => baseline);
  guard.enter(work);
  await flush();
  return guard;
}
const watch = (guard: PartyProgressGuard, seconds = 180) => {
  for (let i = 0; i < seconds; i += 1) guard.addWatchedSecond();
};

it('未进房时不限制保存', () => {
  const guard = new PartyProgressGuard(async () => null);
  expect(guard.isHeld()).toBe(false);
  expect(guard.pendingReturn()).toBeNull();
});

it('没有个人进度时看满 3 分钟即可保存', async () => {
  const guard = await enter(null);
  watch(guard, 179);
  expect(guard.isHeld()).toBe(true);
  watch(guard, 1);
  expect(guard.isHeld()).toBe(false);
  expect(guard.pendingReturn()).toBeNull();
});

it('房间跳到个人进度之后时始终不写，并保留可返回的原进度', async () => {
  const guard = await enter(own(2, 1_230));
  guard.locate(9, 312, toIndex);
  watch(guard, 600);
  guard.locate(10, 5, toIndex);
  expect(guard.isHeld()).toBe(true);
  expect(guard.pendingReturn()).toEqual(own(2, 1_230));
  guard.release();
  expect(guard.isHeld()).toBe(false);
});

it('同一集内跳过较多也算跳着看', async () => {
  const guard = await enter(own(2, 300));
  guard.locate(2, 1_200, toIndex);
  watch(guard);
  expect(guard.isHeld()).toBe(true);
});

it('重看旧内容期间不写，追过个人进度后恢复保存', async () => {
  const guard = await enter(own(2, 1_230));
  guard.locate(0, 0, toIndex);
  watch(guard);
  expect(guard.isHeld()).toBe(true);
  guard.locate(2, 1_229, toIndex);
  expect(guard.isHeld()).toBe(true);
  guard.locate(2, 1_230, toIndex);
  expect(guard.isHeld()).toBe(false);
  // 接上之后跟着房间跳集也照常保存
  guard.locate(8, 0, toIndex);
  expect(guard.isHeld()).toBe(false);
});

it('上一集看完后从下一集开头一起看算接着看，没看完则不算', async () => {
  const finished = await enter(own(2, 2_300));
  finished.locate(3, 60, toIndex);
  watch(finished);
  expect(finished.isHeld()).toBe(false);

  const halfway = await enter(own(2, 600));
  halfway.locate(3, 60, toIndex);
  watch(halfway);
  expect(halfway.isHeld()).toBe(true);
});

it('从更早的集直接跳到下一集不算接着看，看到原位置附近再换集才算', async () => {
  const skipped = await enter(own(2, 600));
  skipped.locate(0, 0, toIndex);
  watch(skipped);
  skipped.locate(3, 0, toIndex);
  expect(skipped.isHeld()).toBe(true);

  const reached = await enter(own(2, 2_100));
  reached.locate(2, 2_060, toIndex);
  watch(reached);
  reached.locate(3, 0, toIndex);
  expect(reached.isHeld()).toBe(false);
});

it('页面卸载清理后仍拦住保存，且不再重试读取', async () => {
  jest.useFakeTimers('modern');
  const load = jest.fn().mockRejectedValue(new Error('offline'));
  const guard = new PartyProgressGuard(load);
  guard.enter(work);
  guard.dispose();
  await flush();
  jest.advanceTimersByTime(60_000);
  expect(load).toHaveBeenCalledTimes(1);
  expect(guard.isHeld()).toBe(true);
  jest.useRealTimers();
});

it('读取个人进度失败时不写并重试，读到后再判断', async () => {
  jest.useFakeTimers('modern');
  const load = jest
    .fn<Promise<PersonalProgress | null>, []>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(own(2, 1_230));
  const guard = new PartyProgressGuard(load);
  guard.enter(work);
  await flush();
  guard.locate(9, 0, toIndex);
  watch(guard);
  expect(guard.isHeld()).toBe(true);
  expect(guard.pendingReturn()).toBeNull();
  jest.advanceTimersByTime(1_000);
  await flush();
  guard.locate(9, 0, toIndex);
  expect(load).toHaveBeenCalledTimes(2);
  expect(guard.pendingReturn()).toEqual(own(2, 1_230));
  jest.useRealTimers();
});

it('同作品重新挂载沿用判断，换作品后重新读取并丢弃迟到结果', async () => {
  let resolveFirst: (value: PersonalProgress | null) => void = () => undefined;
  const load = jest
    .fn<Promise<PersonalProgress | null>, []>()
    .mockImplementationOnce(
      () => new Promise((resolve) => (resolveFirst = resolve)),
    )
    .mockResolvedValue(own(5, 100));
  const guard = new PartyProgressGuard(load);
  guard.enter(work);
  guard.enter({ ...work });
  expect(load).toHaveBeenCalledTimes(1);
  guard.enter({ title: '另一部', year: '' });
  await flush();
  resolveFirst(null);
  await flush();
  guard.locate(9, 0, toIndex);
  expect(guard.pendingReturn()).toEqual(own(5, 100));
});

it('中途进房直接采用当前位置，不再读取记录', () => {
  const load = jest.fn(async () => null);
  const guard = new PartyProgressGuard(load);
  guard.enter(work, own(2, 500));
  guard.locate(9, 0, toIndex);
  expect(load).not.toHaveBeenCalled();
  expect(guard.pendingReturn()).toEqual(own(2, 500));
});
