import {
  type DanmakuTopRequest,
  type VisibleDanmaku,
  resolveDanmakuTop,
} from '../lane';

const WIDTH = 1000;
const HEIGHT = 600;
const LINE = 28;
const SPEED = 200;

function request(
  overrides: Partial<Omit<DanmakuTopRequest, 'target'>> & {
    target?: Partial<DanmakuTopRequest['target']>;
  } = {},
): DanmakuTopRequest {
  return {
    visibles: [],
    clientWidth: WIDTH,
    clientHeight: HEIGHT,
    marginTop: 10,
    marginBottom: 150,
    antiOverlap: true,
    ...overrides,
    target: { mode: 0, height: LINE, speed: SPEED, ...overrides.target },
  };
}

// 滚动弹幕：left 为头部到播放器左边缘的距离
function scrolling(
  top: number,
  left: number,
  overrides: Partial<VisibleDanmaku> = {},
): VisibleDanmaku {
  const width = 100;
  const distance = left + width;
  return {
    mode: 0,
    top,
    height: LINE,
    width,
    distance,
    right: WIDTH - distance,
    speed: SPEED,
    time: distance / SPEED,
    ...overrides,
  };
}

function fixed(mode: 1 | 2, top: number): VisibleDanmaku {
  return {
    mode,
    top,
    height: LINE,
    width: 200,
    distance: 600,
    right: 400,
    speed: 0,
    time: 3,
  };
}

// 固定随机数，取并列候选中的第一个（滚动弹幕即最上方）
const first = () => 0;
const last = () => 0.999;

describe('resolveDanmakuTop', () => {
  it('没有在屏弹幕时顶部弹幕放在上边距处，底部弹幕贴底', () => {
    expect(resolveDanmakuTop(request({ target: { mode: 1 } }))).toBe(10);
    expect(resolveDanmakuTop(request({ target: { mode: 2 } }))).toBe(
      HEIGHT - 150 - LINE,
    );
  });

  it('滚动弹幕在显示区域的空行之间随机铺开，不越过下边距', () => {
    const lines = Math.floor((HEIGHT - 150 - 10) / LINE);
    expect(resolveDanmakuTop(request(), first)).toBe(10);
    expect(resolveDanmakuTop(request(), last)).toBe(10 + LINE * (lines - 1));
    expect(resolveDanmakuTop(request({ marginBottom: 400 }), last)).toBe(
      10 + LINE * (Math.floor((HEIGHT - 400 - 10) / LINE) - 1),
    );
  });

  it('有空行时不与在屏弹幕同行', () => {
    const visibles = [scrolling(10, 400), scrolling(10 + LINE, 700)];
    expect(resolveDanmakuTop(request({ visibles }), first)).toBe(10 + LINE * 2);
  });

  it('没有空行时取同行前车尾部空间最大的行', () => {
    const lines = Math.floor((HEIGHT - 150 - 10) / LINE);
    const visibles = Array.from({ length: lines }, (_, index) =>
      scrolling(10 + index * LINE, index === 4 ? 400 : 700),
    );
    expect(resolveDanmakuTop(request({ visibles }), first)).toBe(10 + LINE * 4);
  });

  it('前车尾部还没进入画面或间距不足的行不可用', () => {
    const lines = Math.floor((HEIGHT - 150 - 10) / LINE);
    const visibles = Array.from({ length: lines }, (_, index) =>
      scrolling(10 + index * LINE, index === 2 ? 700 : 950),
    );
    expect(resolveDanmakuTop(request({ visibles }), first)).toBe(10 + LINE * 2);
    expect(resolveDanmakuTop(request({ visibles }), last)).toBe(10 + LINE * 2);
  });

  it('新弹幕更快且会在前一条离场前追上时不复用该行', () => {
    const lines = Math.floor((HEIGHT - 150 - 10) / LINE);
    const visibles = Array.from({ length: lines }, (_, index) =>
      index === 0
        ? scrolling(10, 700, { speed: 50, time: 16 })
        : scrolling(10 + index * LINE, 950),
    );
    expect(resolveDanmakuTop(request({ visibles }))).toBeUndefined();
  });

  it('只与同模式弹幕比较', () => {
    const visibles = [fixed(1, 10)];
    expect(resolveDanmakuTop(request({ visibles }), first)).toBe(10);
  });

  it('顶部弹幕不与同行静止弹幕共用一行，从上往下找空位', () => {
    const visibles = [fixed(1, 10), fixed(1, 10 + LINE)];
    expect(resolveDanmakuTop(request({ target: { mode: 1 }, visibles }))).toBe(
      10 + LINE * 2,
    );
  });

  it('底部弹幕从下往上找空位', () => {
    const bottom = HEIGHT - 150 - LINE;
    const visibles = [fixed(2, bottom)];
    expect(resolveDanmakuTop(request({ target: { mode: 2 }, visibles }))).toBe(
      bottom - LINE,
    );
  });

  it('区域占满时开启防重叠返回 undefined，关闭时选尾部空间最大的行', () => {
    const lines = Math.floor((HEIGHT - 150 - 10) / LINE);
    const visibles = Array.from({ length: lines }, (_, index) =>
      scrolling(10 + index * LINE, index === 3 ? 900 : 980),
    );
    expect(resolveDanmakuTop(request({ visibles }))).toBeUndefined();
    expect(resolveDanmakuTop(request({ visibles, antiOverlap: false }))).toBe(
      10 + LINE * 3,
    );
  });

  it('不把弹幕放到下边距以内', () => {
    const top = resolveDanmakuTop(
      request({ marginBottom: HEIGHT - 10 - LINE + 1 }),
    );
    expect(top).toBe(10);
    const lines = [scrolling(10, 990)];
    expect(
      resolveDanmakuTop(
        request({ visibles: lines, marginBottom: HEIGHT - 10 - LINE * 2 + 1 }),
      ),
    ).toBeUndefined();
  });
});

describe('从屏幕中途补齐滚动弹幕', () => {
  function place(left: number, speed = SPEED, rearSpeed = SPEED) {
    return resolveDanmakuTop(
      request({
        target: { position: { left, width: 100 }, speed },
        marginBottom: HEIGHT - 10 - LINE,
        visibles: [
          scrolling(10, 100),
          scrolling(10, 700, { speed: rearSpeed }),
        ],
      }),
    );
  }
  it('前后均有余量时允许补入', () => expect(place(400)).toBe(10));
  it.each([90, 205, 580, 650, 750])('与任意一侧重叠或间隔不足：%d', (left) => {
    expect(place(left)).toBeUndefined();
  });
  it('前车离场前会追尾，或自身离场前会被追尾时换行', () => {
    expect(place(400, 450)).toBeUndefined();
    expect(place(400, SPEED, 300)).toBeUndefined();
  });
});
