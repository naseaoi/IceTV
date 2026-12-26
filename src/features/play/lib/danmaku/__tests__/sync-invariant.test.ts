import { readFileSync } from 'fs';
import { dirname, join } from 'path';

import { resolveDanmakuTop } from '@/features/play/lib/danmaku/lane';
import { applyOffset } from '@/features/play/lib/danmaku/plugin';
import type {
  DanmakuItem,
  DanmakuMode,
} from '@/features/play/lib/danmaku/types';

// 执行安装产物的构造、事件绑定、队列和渲染循环。只替换宿主、时钟与布局。
const source = readFileSync(
  join(
    dirname(require.resolve('artplayer-plugin-danmuku')),
    'artplayer-plugin-danmuku.mjs',
  ),
  'utf8',
);
const createRenderer = new Function(
  'art',
  'option',
  'window',
  'Date',
  'performance',
  'WorkerWrapper',
  `${source.slice(source.indexOf('class Danmuku {'), source.indexOf('const lib = {'))}; return new Danmuku(art, option);`,
);
const duration = 7.5;
const textWidth = 100;
// 插件允许提前 100ms 扫描。样本稀疏、行位充足，不把拥挤丢弃误判为漏投。
const tolerance = 0.12;
const item = (
  time: number,
  mode: DanmakuMode = 0,
  text = `${time}/${mode}`,
): DanmakuItem => ({ time, mode, text, color: '#fff' });

async function simulation(
  initial: DanmakuItem[] = [item(10)],
  speed = duration,
  {
    sync = true,
    singleLane = false,
    placementMs = 0,
    delayed = new Set<string>(),
  } = {},
) {
  let now = 0;
  let width = 1100;
  let items = initial;
  let sequence = 0;
  const frames = new Map<number, FrameRequestCallback>();
  let cost = 0;
  const clock = { now: () => now + cost };
  const host = {
    requestAnimationFrame(fn: FrameRequestCallback) {
      frames.set(++sequence, fn);
      return sequence;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  };
  const layer = document.createElement('div');
  const player = document.createElement('div');
  Object.defineProperties(player, {
    clientWidth: { get: () => width },
    clientHeight: { value: 600 },
  });

  // jsdom 没有 CSS 过渡：按插件真正写出的起点、终点、持续时间插值，
  // 不借用插件的剩余时间，也不用媒体时间伪造暂停瞬间的 DOM 位置。
  const positions = new WeakMap<HTMLElement, () => number>();
  const styles = new WeakMap<HTMLElement, string>();
  function flush() {
    for (const node of Array.from(layer.children) as HTMLElement[]) {
      const { transform, transition, left } = node.style;
      const key = `${left} ${transform} ${transition}`;
      if (styles.get(node) === key) continue;
      styles.set(node, key);
      const end =
        parseFloat(left) +
        Number(transform.match(/translateX\(([^p]+)px\)/)?.[1] ?? 0);
      const ms = parseFloat(transition.split(' ')[1]) * 1000;
      const start = positions.get(node)?.() ?? parseFloat(left);
      const at = now;
      positions.set(
        node,
        ms > 0
          ? () => start + (end - start) * Math.min(1, (now - at) / ms)
          : () => end,
      );
    }
    return width;
  }
  Object.defineProperty(layer, 'offsetWidth', { get: flush });
  layer.appendChild = <T extends Node>(child: T) => {
    const node = child as unknown as HTMLElement;
    positions.delete(node);
    styles.delete(node);
    if (!Object.hasOwn(node, 'clientWidth')) {
      Object.defineProperties(node, {
        clientWidth: { value: textWidth },
        clientHeight: { value: 25 },
        offsetTop: { get: () => parseFloat(node.style.top) },
        getBoundingClientRect: {
          value: () => ({ left: positions.get(node)?.() ?? 0 }),
        },
      });
    }
    layer.append(child);
    return child;
  };
  const handlers = new Map<string, Set<() => void>>();
  const launches = new Map<string, number>();
  const launchedAt = new Map<string, number>();
  const wallStart = new Map<string, number>();
  const bornAtWidth = new Map<string, number>();
  let loaded!: () => void;
  const ready = new Promise<void>((resolve) => {
    loaded = resolve;
  });
  const art = {
    currentTime: 10,
    playbackRate: 1,
    playing: true,
    video: {
      seeking: false,
      paused: false,
      get currentTime(): number {
        return art.currentTime;
      },
      get playbackRate(): number {
        return art.playbackRate;
      },
      get readyState(): number {
        return art.playing || this.paused ? 4 : 2;
      },
    },
    template: { $player: player, $danmuku: layer },
    constructor: {
      validator: jest.fn(),
      utils: {
        clamp: (x: number, min: number, max: number) =>
          Math.min(max, Math.max(x, min)),
        errorHandle: jest.fn(),
        setStyles: (node: HTMLElement, style: object) =>
          Object.assign(node.style, style),
      },
    },
    on(name: string, fn: () => void) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name)!.add(fn);
    },
    emit(name: string, data?: DanmakuItem) {
      if (name === 'artplayerPluginDanmuku:loaded') loaded();
      if (name === 'artplayerPluginDanmuku:visible' && data) {
        launches.set(data.text, (launches.get(data.text) ?? 0) + 1);
        bornAtWidth.set(data.text, width);
        launchedAt.set(data.text, art.currentTime);
        wallStart.set(data.text, now);
      }
      handlers.get(name)?.forEach((fn) => fn());
    },
  };
  const renderer = createRenderer(
    art,
    {
      speed,
      synchronousPlayback: sync,
      margin: [10, singleLane ? 565 : 10],
      getDanmuTop: (request: Parameters<typeof resolveDanmakuTop>[0]) => {
        cost += placementMs;
        return resolveDanmakuTop(request, () => 0);
      },
      // jsdom 的 cssstyle 不接受 style.border = null，使用普通带框历史弹幕。
      danmuku: async () => items.map((entry) => ({ ...entry, border: true })),
    },
    host,
    clock,
    clock,
    class {},
  ) as {
    config: (options: { visible: boolean }) => void;
    emit: (entry: DanmakuItem, options: { priority: boolean }) => Promise<void>;
    reset: () => void;
    load: () => Promise<void>;
  };
  await ready;
  let visible = true;
  let segmentStart = art.currentTime;
  function boundary() {
    segmentStart = art.currentTime;
    launches.clear();
  }
  function check(label: string) {
    if (!visible) return;
    const t = art.currentTime;
    const fail = (key: string, reason: string) => {
      throw new Error(
        `${label} wall=${now}ms media=${t.toFixed(3)} ${key}: ${reason}`,
      );
    };
    const seen = new Set<string>();
    for (const node of Array.from(layer.children) as HTMLElement[]) {
      if (node.style.visibility !== 'visible') continue;
      const key = node.textContent!;
      if (seen.has(key)) fail(key, '同屏重复');
      seen.add(key);
      const entry = items.find((candidate) => candidate.text === key);
      if (!entry) throw new Error(`旧队列残留 ${key}`);
      const anchor = delayed.has(key) ? launchedAt.get(key)! : entry.time;
      const age = sync ? t - anchor : (now - wallStart.get(key)!) / 1000;
      if (age < -tolerance || age > speed + tolerance)
        fail(key, `残留 age=${age.toFixed(3)}`);
      if (entry.mode !== 0) continue;
      const start = bornAtWidth.get(key)!;
      const velocity = (start + textWidth) / speed;
      const expected = start - age * velocity;
      const actual = node.getBoundingClientRect().left;
      if (!(Math.abs(actual - expected) <= velocity * tolerance)) {
        fail(key, `left=${actual.toFixed(1)} expected=${expected.toFixed(1)}`);
      }
    }
    for (const { text, time } of items) {
      const count = launches.get(text) ?? 0;
      if (count > 1) fail(text, `连续播放投放 ${count} 次`);
      // 跳转补齐另验；拥挤时可重试或舍弃，关闭同步时寿命按墙钟计算。
      if (singleLane || !sync) continue;
      if (time < segmentStart || t < time + tolerance) continue;
      if (!count && !seen.has(text)) fail(text, '漏投');
      if (t < time + speed - tolerance && !seen.has(text))
        fail(text, '提前离场');
    }
  }
  async function frame(
    ms = 0,
    mediaMs = art.playing ? ms * art.playbackRate : 0,
    label = '播放',
  ) {
    cost = 0;
    now += ms;
    art.currentTime += mediaMs / 1000;
    // 冻结期间不计入墙钟寿命
    if (!art.playing)
      wallStart.forEach((at, key) => wallStart.set(key, at + ms));
    const pending = [...frames.values()];
    frames.clear();
    for (const fn of pending) await fn(now);
    flush();
    check(label);
  }
  function event(name: string) {
    if (name === 'pause' || name === 'waiting') art.playing = false;
    if (name === 'pause') art.video.paused = true;
    if (name === 'seeked') art.video.seeking = false;
    if (name === 'play') art.video.paused = false;
    if (name === 'playing') art.playing = true;
    art.emit(`video:${name}`);
    flush();
  }
  function seek(target: number, completed = true) {
    art.currentTime = target;
    art.video.seeking = true;
    boundary();
    event('seeking');
    if (completed) event('seeked');
  }
  event('play');
  event('playing');
  await frame();
  return {
    event,
    seek,
    frame,
    launches,
    layer,
    get time() {
      return art.currentTime;
    },
    screen() {
      return (Array.from(layer.children) as HTMLElement[])
        .filter((node) => node.style.visibility === 'visible')
        .map((node) => ({
          text: node.textContent,
          top: node.offsetTop,
          left: node.getBoundingClientRect().left,
        }));
    },
    async run(steps: number) {
      for (let i = 0; i < steps; i++) {
        await frame(50);
      }
    },
    rate(value: number) {
      art.playbackRate = value;
      event('ratechange');
    },
    switchMedia() {
      art.currentTime = 0;
      art.playing = false;
      art.video.paused = true;
      art.video.seeking = false;
      boundary();
      event('emptied');
    },
    async send(entry: DanmakuItem) {
      items = [...items, entry];
      delayed.add(entry.text);
      await renderer.emit({ ...entry, border: true }, { priority: true });
    },
    resize(value: number) {
      width = value;
      art.emit('resize');
      flush();
    },
    show(value: boolean) {
      visible = value;
      renderer.config({ visible: value });
      boundary();
    },
    background(ms: number, mediaMs: number) {
      now += ms;
      art.currentTime += mediaMs / 1000;
      boundary();
    },
    async reload(next: DanmakuItem[]) {
      items = next;
      boundary();
      renderer.reset();
      await renderer.load();
    },
  };
}

describe('弹幕与媒体时钟同步', () => {
  it.each([0.6, -0.6, 3, -3, 30])('跳转 %ss', async (delta) => {
    const s = await simulation();
    await s.run(4);
    s.seek(10.2 + delta);
    await s.frame();
  });

  it('短跳跨过的弹幕允许跳过，补发时应对齐落点', async () => {
    const s = await simulation([item(10.2), item(11)]);
    s.seek(10.8);
    await s.frame();
    await s.run(10);
  });

  it('缓冲结束后继续扫描落点之后的弹幕', async () => {
    const s = await simulation([item(10.5), item(40.5)]);
    s.seek(40, false);
    s.event('waiting');
    s.event('seeked');
    await s.frame(1000);
    s.event('playing');
    await s.run(20);
  });

  it('暂停后跳转，未恢复播放也要清掉旧画面', async () => {
    const s = await simulation();
    s.event('pause');
    s.seek(60);
    await s.frame(500);
  });

  it.each([true, false])('跳转伴随缓冲，waiting 在先=%s', async (first) => {
    const s = await simulation([item(10, 1), item(10, 2)]);
    if (first) s.event('waiting');
    s.seek(40, false);
    if (!first) s.event('waiting');
    s.event('seeked');
    await s.frame(500);
    s.event('playing');
    await s.frame();
  });

  it('连续拖动只保留最终落点的画面', async () => {
    const s = await simulation([item(18), item(38), item(60.5)]);
    s.seek(18, false);
    await s.frame();
    s.seek(38, false);
    s.seek(60);
    await s.run(20);
  });

  it('回看时重新经过同一时间点可再次投放', async () => {
    const s = await simulation();
    await s.run(160);
    s.seek(9);
    await s.run(30);
    expect(s.launches.get('10/0')).toBe(1);
  });

  it('长按加速、松开、暂停换速、恢复和多次 resize', async () => {
    const s = await simulation([
      item(10),
      item(11),
      item(12, 1),
      item(12, 2),
      item(19),
    ]);
    await s.run(6);
    s.rate(3);
    await s.run(18);
    s.rate(1);
    s.resize(1800);
    await s.run(10);
    s.event('pause');
    s.resize(800);
    s.rate(2);
    await s.frame(2000);
    s.event('play');
    s.event('playing');
    await s.run(80);
  });

  it('正常 waiting 冻结、playing 恢复', async () => {
    const s = await simulation([item(10), item(10, 1), item(10, 2)]);
    await s.run(8);
    s.event('waiting');
    await s.frame(4000);
    s.event('playing');
    await s.run(155);
  });

  it('play 到 playing 之间尚未起播', async () => {
    const s = await simulation();
    s.event('pause');
    s.event('play');
    await s.frame(800);
    s.event('playing');
    await s.frame();
  });

  it('极快弹幕恰好一帧走完全程，扫描重叠区不能重复投放', async () => {
    const s = await simulation([item(10, 2)], 1);
    s.rate(2);
    await s.frame(500);
  });

  it('媒体停走但没有 waiting 时不应重复投放', async () => {
    const s = await simulation([item(10, 1)], 1);
    await s.frame(1050, 0);
  });

  it('3 倍速一帧跨过 1 秒以上时不漏投', async () => {
    const s = await simulation([item(10.5)]);
    s.rate(3);
    await s.frame(450);
    await s.run(4);
  });

  it('掉帧补发时从媒体年龄对应的位置起步', async () => {
    const s = await simulation([item(10.2)]);
    s.rate(3);
    await s.frame(250);
  });

  it.each([0, 2000])('后台 2 秒媒体前进 %dms 后恢复 rAF', async (mediaMs) => {
    const s = await simulation();
    s.background(2000, mediaMs);
    await s.frame();
  });

  it('隐藏期间跳转，重新显示不带出旧弹幕', async () => {
    const s = await simulation();
    s.show(false);
    s.seek(50);
    await s.frame(500);
    s.show(true);
    await s.frame();
  });

  it('换集替换队列后按新的偏移投放', async () => {
    const s = await simulation([item(10), item(11)]);
    await s.reload(applyOffset([item(10, 0, '下一集')], 1));
    await s.run(30);
    expect([...s.launches.keys()]).toEqual(['下一集']);
  });

  it('拖动未完成就换集，新集照常投放', async () => {
    const s = await simulation();
    s.seek(30, false);
    s.switchMedia();
    expect(s.screen()).toHaveLength(0);
    await s.reload([item(1, 0, '新集')]);
    s.event('play');
    s.event('playing');
    await s.run(30);
    expect([...s.launches.keys()]).toEqual(['新集']);
  });

  it.each(['pause', 'waiting', '无事件停顿'])(
    '%s 后恢复，排队等行位的弹幕不丢',
    async (reason) => {
      const s = await simulation([item(10), item(10.05)], duration, {
        singleLane: true,
        delayed: new Set(['10.05/0']),
      });
      await s.run(4);
      if (reason === '无事件停顿') await s.frame(500, 0);
      else {
        s.event(reason);
        await s.frame(500);
        if (reason === 'pause') s.event('play');
        s.event('playing');
      }
      await s.run(20);
      expect(s.launches.get('10.05/0')).toBe(1);
    },
  );

  it('关闭同步时，恢复播放不丢当帧预算外的弹幕', async () => {
    const s = await simulation([item(10.02), item(10.03, 1)], duration, {
      sync: false,
      placementMs: 5,
    });
    await s.frame(50);
    expect(s.screen()).toHaveLength(1);
    s.event('waiting');
    await s.frame(500);
    s.event('playing');
    await s.run(4);
    expect(s.screen()).toHaveLength(2);
  });

  it('缩放后快退，同行弹幕不重叠', async () => {
    const s = await simulation([item(12), item(14.14)], duration, {
      singleLane: true,
    });
    s.resize(1800);
    s.seek(12);
    await s.run(4);
    s.resize(1100);
    for (const target of [17.3, 16.5, 17.3]) {
      s.seek(target);
      await s.frame();
      const screen = s.screen().sort((a, b) => a.left - b.left);
      expect(screen.length).toBeGreaterThan(0);
      for (let i = 1; i < screen.length; i++) {
        expect(screen[i].left - screen[i - 1].left).toBeGreaterThanOrEqual(
          textWidth,
        );
      }
    }
  });

  it.each([true, false])(
    '刚发送的弹幕在隐藏期间到点，重新显示后补显一次，同步=%s',
    async (sync) => {
      const s = await simulation([], duration, { sync });
      await s.send(item(10.5, 0, '本人'));
      s.show(false);
      await s.frame(1000);
      s.show(true);
      await s.frame(50);
      expect(s.screen()[0]).toMatchObject({ text: '本人', left: 1100 });
      await s.run(20);
      expect(s.launches.get('本人')).toBe(1);
    },
  );

  it('刚发送的弹幕过期后不再补显', async () => {
    const s = await simulation([]);
    await s.send(item(10.5, 0, '本人'));
    s.show(false);
    s.seek(60);
    s.show(true);
    await s.run(4);
    expect(s.screen()).toHaveLength(0);
  });

  it('短跳前后保留同一条的行位与入场几何', async () => {
    const s = await simulation();
    const [original] = s.screen();
    s.resize(1500);
    s.seek(13);
    await s.frame();
    expect(s.screen()).toEqual([{ ...original, left: 620 }]);
    s.seek(11);
    await s.frame();
    expect(s.screen()).toEqual([{ ...original, left: 940 }]);
  });

  it('松手后补齐一个寿命窗口，前后车互不重叠，放不下不排队', async () => {
    const s = await simulation(
      [19, 20, 21, 21.1, 22, 23, 24, 25, 26, 27, 28].map((t) => item(t)),
      duration,
      { singleLane: true },
    );
    s.seek(24, false);
    await s.frame();
    expect(s.screen()).toHaveLength(0);
    s.seek(27);
    await s.frame();
    const screen = s.screen().sort((a, b) => a.left - b.left);
    expect(screen.map((x) => x.text)).toEqual(
      [20, 21, 22, 23, 24, 25, 26, 27].map((t) => `${t}/0`),
    );
    for (let i = 1; i < screen.length; i++) {
      expect(screen[i].top).toBe(screen[0].top);
      expect(screen[i].left - screen[i - 1].left).toBeGreaterThanOrEqual(
        textWidth + 25,
      );
    }
    await s.run(18);
    expect(s.launches.has('21.1/0')).toBe(false);
  });

  it('暂停中补齐并保持冻结，恢复才继续移动', async () => {
    const s = await simulation([item(10), item(28), item(29, 1), item(29, 2)]);
    s.event('pause');
    s.seek(30);
    await s.frame();
    const screen = s.screen();
    expect(screen).toHaveLength(3);
    expect(screen[0].left).toBe(780);
    await s.frame(5000);
    expect(s.screen()).toEqual(screen);
    s.event('play');
    await s.frame(500);
    expect(s.screen()).toEqual(screen);
    await s.frame(50, 50);
    await s.frame(200, 200);
    expect(s.screen()[0].left).toBeCloseTo(740);
  });

  it('补齐受帧预算限制，下一次跳转取消未完成的窗口', async () => {
    const s = await simulation(
      [item(18), item(19), item(19.5), item(38), item(39)],
      duration,
      { placementMs: 5 },
    );
    s.seek(20);
    await s.frame();
    expect(s.screen()).toHaveLength(1);
    s.seek(40);
    await s.frame();
    expect(s.screen()).toHaveLength(1);
    await s.frame();
    expect(s.screen().map((x) => x.text)).toEqual(['38/0', '39/0']);
  });

  it('拥挤重试从右侧起步，按实际上屏时刻快进', async () => {
    const s = await simulation([item(10), item(10.05)], duration, {
      singleLane: true,
      delayed: new Set(['10.05/0']),
    });
    await s.run(17);
    expect(s.screen()[1]?.left).toBeCloseTo(1100);
    s.seek(11.85);
    await s.frame();
    expect(s.screen()[1]?.left).toBeCloseTo(940);
  });

  it('关闭同步仍按墙钟移动，跳转清屏，不补齐', async () => {
    const s = await simulation([item(10), item(19), item(21)], duration, {
      sync: false,
    });
    s.rate(3);
    await s.run(10);
    expect(s.screen()[0].left).toBeCloseTo(1020);
    s.seek(20);
    await s.frame();
    expect(s.screen()).toHaveLength(0);
    await s.run(8);
    expect(s.screen().map((x) => x.text)).toEqual(['21/0']);
  });

  it('没有 seek 事件的媒体时间跳变也按落点补齐', async () => {
    const s = await simulation([item(10), item(28), item(29)]);
    s.background(50, 20000);
    await s.frame();
    expect(s.screen().map((x) => x.text)).toEqual(['28/0', '29/0']);
    s.background(50, -19000);
    await s.frame();
    expect(s.screen().map((x) => x.text)).toEqual(['10/0']);
  });

  it('后台长间隔只恢复当前窗口，不追放已经过期的评论', async () => {
    const s = await simulation([item(10), item(14), item(28), item(29)]);
    s.background(20000, 20000);
    await s.frame();
    expect([...s.launches.keys()]).toEqual(['28/0', '29/0']);
  });

  it('正常帧只推进过渡，不改写已在屏弹幕的样式', async () => {
    const s = await simulation();
    const changes = jest.fn();
    const updates = new MutationObserver(changes);
    updates.observe(s.layer, {
      subtree: true,
      attributes: true,
      attributeFilter: ['style'],
    });
    try {
      await s.run(20);
      expect(changes).not.toHaveBeenCalled();
    } finally {
      updates.disconnect();
    }
  });

  const seeds = [
    17,
    20261225,
    ...Array.from({ length: 18 }, (_, i) => 631 * (i + 1)),
  ];
  it.each(seeds)('固定种子 %d 的操作序列', async (seed) => {
    const entries = Array.from({ length: 55 }, (_, i) => item(10 + i));
    const s = await simulation(entries);
    let state = seed;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
    const target = () => 10 + Math.floor(random() * 42);
    for (let i = 0; i < 32; i++) {
      const op = Math.floor(random() * 10);
      if (op === 0) s.rate([0.5, 1, 2, 3][Math.floor(random() * 4)]);
      if (op === 1) s.resize(700 + Math.floor(random() * 900));
      if (op === 2 || op === 3) {
        s.event(op === 2 ? 'pause' : 'waiting');
        await s.frame(750);
        if (random() < 0.5) {
          s.seek(target());
          await s.frame(200);
        }
        if (op === 2) s.event('play');
        s.event('playing');
      }
      if (op === 4) s.seek(target());
      if (op === 5) s.seek(s.time + random() * 1.8 - 0.9);
      if (op === 6) {
        s.seek(target(), false);
        await s.frame(0);
        s.seek(target(), false);
        s.seek(target());
      }
      if (op === 7) {
        s.show(false);
        await s.frame(1000);
        s.show(true);
      }
      if (op === 8) await s.reload(entries);
      await s.frame(0, 0, `step=${i} op=${op}`);
      await s.run(1 + Math.floor(random() * 5));
    }
  });
});
