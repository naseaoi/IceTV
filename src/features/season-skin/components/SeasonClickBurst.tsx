'use client';

import { useEffect, useRef } from 'react';

import { useSeasonArt } from '@/features/season-skin/components/SeasonDecor';
import { prefersReducedMotion } from '@/lib/motion-dom';

const PETAL_COUNT = 12;
const SPARK_COUNT = 8;
const FRAME_COUNT = 10;

const between = (min: number, max: number) => min + Math.random() * (max - min);

// 先冲出后减速、再受重力下坠，逐帧采样成线性关键帧交给合成线程播放
function launch(
  piece: HTMLElement,
  angle: number,
  reach: number,
  fall: number,
) {
  // 花瓣尖朝圆心，起手像一朵花绽开，随后各自旋转翻面
  const heading = (angle * 180) / Math.PI + 90;
  const spin = between(-160, 160);
  const flip = between(-75, 75);
  const frames = Array.from({ length: FRAME_COUNT + 1 }, (_, index) => {
    const t = index / FRAME_COUNT;
    const spread = reach * (1 - Math.exp(-5 * t));
    const x = Math.cos(angle) * spread;
    const y = Math.sin(angle) * spread + fall * t * t;
    const scale = Math.min(1, 0.4 + t * 4) * (1 - 0.35 * t);
    return {
      transform: `translate3d(${x}px, ${y}px, 0) rotate(${heading + spin * t}deg) rotateY(${flip * t}deg) scale(${scale})`,
      opacity: t < 0.55 ? 1 : (1 - t) / 0.45,
    };
  });
  const animation = piece.animate(frames, {
    duration: between(850, 1200),
    fill: 'both',
  });
  animation.onfinish = () => piece.remove();
}

function burst(layer: HTMLElement, petal: string, x: number, y: number) {
  const spawn = (piece: HTMLElement, width: number) => {
    piece.style.cssText += `position:absolute;left:${x - width / 2}px;top:${y - width / 2}px;width:${width}px;`;
    layer.append(piece);
    return piece;
  };
  const start = between(0, Math.PI * 2);
  const angleAt = (index: number, count: number) =>
    start + ((index + between(-0.2, 0.2)) / count) * Math.PI * 2;

  for (let index = 0; index < SPARK_COUNT; index++) {
    const spark = document.createElement('span');
    spark.className = 'season-spark';
    launch(
      spawn(spark, between(3, 5)),
      angleAt(index, SPARK_COUNT),
      between(58, 84),
      between(14, 28),
    );
  }
  for (let index = 0; index < PETAL_COUNT; index++) {
    const image = document.createElement('img');
    image.src = petal;
    image.alt = '';
    launch(
      spawn(image, between(11, 17)),
      angleAt(index, PETAL_COUNT),
      // 内外两圈交错，散开后不挤成一环
      index % 2 ? between(30, 44) : between(56, 74),
      between(34, 62),
    );
  }
}

// 挂在根布局，花瓣留在跨页常驻的图层里，点链接换页时不中断
export function SeasonClickBurst() {
  const petal = useSeasonArt()?.falling;
  const layerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!petal) return;
    // 提前取图，避免首次点击只散开空白
    new Image().src = petal;
    const handlePointerDown = (event: PointerEvent) => {
      const layer = layerRef.current;
      if (
        !layer ||
        event.pointerType !== 'mouse' ||
        event.button !== 0 ||
        // 播放器内点击是播放控制，不遮挡画面；网页全屏时播放器节点移到 body 下，两处都要认
        (event.target instanceof Element &&
          event.target.closest('[data-player-video], .art-video-player')) ||
        prefersReducedMotion()
      )
        return;
      burst(layer, petal, event.clientX, event.clientY);
    };
    // 捕获阶段监听，不受页面内 stopPropagation 影响
    window.addEventListener('pointerdown', handlePointerDown, true);
    return () =>
      window.removeEventListener('pointerdown', handlePointerDown, true);
  }, [petal]);

  if (!petal) return null;
  return (
    <div
      ref={layerRef}
      aria-hidden='true'
      className='pointer-events-none fixed inset-0 z-[10020] overflow-hidden'
    />
  );
}
