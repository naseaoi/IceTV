import type { DanmakuMode } from '@/features/play/lib/danmaku/types';

// 插件 visibles 给出的在屏弹幕几何信息，坐标相对播放器
export interface VisibleDanmaku {
  mode: DanmakuMode;
  top: number;
  height: number;
  width: number;
  // 弹幕尾部到播放器右边缘的距离，为负说明尾部还没进入画面
  right: number;
  // 弹幕尾部到播放器左边缘的距离
  distance: number;
  // 每秒移动像素
  speed: number;
  // 剩余显示秒数
  time: number;
}

export interface DanmakuTopRequest {
  target: {
    mode: DanmakuMode;
    height: number;
    speed: number;
    // 补齐时从屏幕中途起步，既可能在现有弹幕之前，也可能在其之后。
    position?: { left: number; width: number };
  };
  visibles: VisibleDanmaku[];
  clientWidth: number;
  clientHeight: number;
  marginTop: number;
  marginBottom: number;
  antiOverlap: boolean;
}

// 同行前后两条滚动弹幕的最小水平间距，按弹幕高度计
const FOLLOW_GAP_RATIO = 1;

function overlapsVertically(item: VisibleDanmaku, top: number, height: number) {
  return item.top < top + height && top < item.top + item.height;
}

// 两条弹幕之间留足间距，后车在前车离场前追不上才可同行。
function canFollow(
  item: VisibleDanmaku,
  target: DanmakuTopRequest['target'],
): boolean {
  const gap = target.height * FOLLOW_GAP_RATIO;
  if (target.position) {
    const { left, width } = target.position;
    const tail = left + width;
    const behind = item.distance - item.width - tail;
    if (behind >= gap) {
      return (
        item.speed <= target.speed ||
        behind / (item.speed - target.speed) > tail / target.speed
      );
    }
  }
  const ahead = target.position
    ? target.position.left - item.distance
    : item.right;
  return (
    ahead >= gap &&
    (target.speed <= item.speed ||
      ahead / (target.speed - item.speed) > item.time)
  );
}

function fits(
  top: number,
  request: DanmakuTopRequest,
  peers: VisibleDanmaku[],
): boolean {
  const { target } = request;
  for (const item of peers) {
    if (!overlapsVertically(item, top, target.height)) continue;
    if (target.mode !== 0 || !canFollow(item, target)) return false;
  }
  return true;
}

// 防重叠关闭时的兜底：滚动弹幕挑最空的位置，静止弹幕挑遮挡最少的位置
function leastCrowded(
  candidates: number[],
  request: DanmakuTopRequest,
  peers: VisibleDanmaku[],
): number | undefined {
  const { target } = request;
  let best: number | undefined;
  let bestScore = -Infinity;
  for (const top of candidates) {
    const overlapping = peers.filter((item) =>
      overlapsVertically(item, top, target.height),
    );
    const score =
      target.mode === 0
        ? Math.min(...overlapping.map((item) => item.right))
        : -overlapping.reduce((sum, item) => sum + item.width, 0);
    if (score > bestScore) {
      best = top;
      bestScore = score;
    }
  }
  return best;
}

// 滚动弹幕在放得下的位置里取同行前车尾部空间最大的，空行之间随机挑：
// 稀疏时铺满所选显示区域，密集时优先填最宽松的行。按顺序取空行会排成斜线，固定取最上方的行会让显示区域形同虚设
function roomiest(
  candidates: number[],
  request: DanmakuTopRequest,
  peers: VisibleDanmaku[],
  random: () => number,
): number | undefined {
  const { target } = request;
  let best: number[] = [];
  let bestRoom = -Infinity;
  for (const top of candidates) {
    let room = Infinity;
    for (const item of peers) {
      if (overlapsVertically(item, top, target.height)) {
        room = Math.min(room, item.right);
      }
    }
    if (room > bestRoom) {
      best = [top];
      bestRoom = room;
    } else if (room === bestRoom) {
      best.push(top);
    }
  }
  if (best.length === 0) return undefined;
  return best[Math.min(best.length - 1, Math.floor(random() * best.length))];
}

// 滚动弹幕在显示区域内铺开，见 roomiest；顶部弹幕从上往下、底部弹幕从下往上取第一个放得下的位置。
export function resolveDanmakuTop(
  request: DanmakuTopRequest,
  random: () => number = Math.random,
): number | undefined {
  const { target, marginTop } = request;
  const maxTop = request.clientHeight - request.marginBottom;
  const peers = request.visibles.filter(
    (item) => item.mode === target.mode && item.top <= maxTop,
  );
  const fromBottom = target.mode === 2;

  const anchors = fromBottom
    ? [
        maxTop - target.height,
        ...peers.flatMap((item) => [
          item.top - target.height,
          item.top + item.height - target.height,
        ]),
      ]
    : [
        marginTop,
        ...peers.flatMap((item) => [item.top, item.top + item.height]),
      ];
  if (target.mode === 0 && target.height > 0) {
    for (
      let top = marginTop + target.height;
      top + target.height <= maxTop;
      top += target.height
    ) {
      anchors.push(top);
    }
  }
  const candidates = [...new Set(anchors)]
    .filter((top) => top >= marginTop && top + target.height <= maxTop)
    .sort((a, b) => (fromBottom ? b - a : a - b));

  if (candidates.length === 0) {
    return fromBottom ? maxTop - target.height : marginTop;
  }

  if (target.mode === 0) {
    const fitting = candidates.filter((candidate) =>
      fits(candidate, request, peers),
    );
    if (fitting.length > 0 || request.antiOverlap) {
      return roomiest(fitting, request, peers, random);
    }
    return leastCrowded(candidates, request, peers);
  }

  const top = candidates.find((candidate) => fits(candidate, request, peers));
  if (top !== undefined || request.antiOverlap) return top;
  return leastCrowded(candidates, request, peers);
}
