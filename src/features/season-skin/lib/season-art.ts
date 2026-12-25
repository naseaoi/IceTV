import branch from '@/features/season-skin/assets/branch.svg';
import flower from '@/features/season-skin/assets/flower.svg';
import garland from '@/features/season-skin/assets/garland.svg';
import garlandKnot from '@/features/season-skin/assets/garland-knot.svg';
import lantern from '@/features/season-skin/assets/lantern.svg';
import lanternTail from '@/features/season-skin/assets/lantern-tail.svg';
import miniLantern from '@/features/season-skin/assets/mini-lantern.svg';
import papercut from '@/features/season-skin/assets/papercut.svg';
import petal from '@/features/season-skin/assets/petal.svg';
import type { SeasonSkinId } from '@/features/season-skin/lib/season-skin';

interface HangingArt {
  body: string;
  // 与 body 同画布叠放的流苏，绕 tailOrigin（自顶部起的高度百分比）再摆动一次
  tail: string;
  tailOrigin: string;
}

// 页面只按摆放位置取素材，新增节日时补一套同名素材即可
export interface SeasonArt {
  corner: HangingArt;
  charm: string;
  garland: string;
  // 横幅平铺时两端只剩半个绳结，用整结盖住
  garlandKnot: string;
  mark: string;
  falling: string;
  branch: string;
  emblem: string;
}

export const SEASON_ART: Record<SeasonSkinId, SeasonArt> = {
  spring: {
    corner: {
      body: lantern.src,
      tail: lanternTail.src,
      tailOrigin: '54.35%',
    },
    charm: miniLantern.src,
    garland: garland.src,
    garlandKnot: garlandKnot.src,
    mark: flower.src,
    falling: petal.src,
    branch: branch.src,
    emblem: papercut.src,
  },
};
