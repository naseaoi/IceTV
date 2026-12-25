'use client';

import { usePathname } from 'next/navigation';
import { type CSSProperties, useEffect, useState } from 'react';

import { useSeasonSkin } from '@/features/season-skin/components/SeasonSkinProvider';
import {
  type SeasonArt,
  SEASON_ART,
} from '@/features/season-skin/lib/season-art';

// 装饰只在皮肤生效时渲染，全部不可点击、对读屏隐藏；尺寸与断点在 season-skin.css
function useSeasonArt(): SeasonArt | null {
  const { skin } = useSeasonSkin();
  return skin && SEASON_ART[skin];
}

function DecorImage({
  src,
  className = 'block w-full',
}: {
  src: string;
  className?: string;
}) {
  // 小图不可见时不下载；同步解码避免骨架换成真实内容时闪一帧
  return (
    <img
      src={src}
      alt=''
      draggable={false}
      loading='lazy'
      decoding='sync'
      className={className}
    />
  );
}

// 从上沿垂下的挂件：绳长按素材宽度 64 的比例给出，随宽度缩放
function Hanging({
  art,
  rope,
  delay,
  still = false,
  swing = 'gentle',
  className,
}: {
  art: SeasonArt['corner'];
  rope?: number;
  delay: number;
  still?: boolean;
  swing?: 'gentle' | 'lively';
  className: string;
}) {
  return (
    <span
      className={`season-hanging ${className}`}
      data-swing={still ? undefined : swing}
      style={
        {
          '--season-delay': `${delay}s`,
          '--season-tail-origin': art.tailOrigin,
        } as CSSProperties
      }
    >
      {rope !== undefined && (
        <span className='season-rope' style={{ aspectRatio: `64 / ${rope}` }} />
      )}
      <span className='relative block'>
        <DecorImage src={art.body} />
        <DecorImage
          src={art.tail}
          className='season-tail absolute inset-0 h-full w-full'
        />
      </span>
    </span>
  );
}

function Garland({
  art,
  count,
  className,
}: {
  art: SeasonArt;
  count: number;
  className: string;
}) {
  return (
    <div
      aria-hidden='true'
      className={`season-garland pointer-events-none absolute ${className}`}
    >
      {Array.from({ length: count }, (_, index) => (
        <DecorImage key={index} src={art.garland} className='block' />
      ))}
    </div>
  );
}

// 首页与播放页顶部两角，挂在常驻外壳上，骨架换成真实内容时不重挂
export function SeasonCorners() {
  const art = useSeasonArt();
  const pathname = usePathname() ?? '/';
  const place =
    pathname === '/'
      ? 'home'
      : pathname === '/play' || pathname.startsWith('/play/')
        ? 'play'
        : null;
  if (!art || !place) return null;
  return (
    <>
      <div
        key={place}
        aria-hidden='true'
        data-place={place}
        className='season-corners'
      >
        {(['left', 'right'] as const).map((side, index) => (
          <div key={side} data-side={side}>
            <Hanging
              art={art.corner}
              rope={108}
              delay={0.35 + index * 0.2}
              className='season-corner-far'
            />
            <Hanging
              art={art.corner}
              rope={74}
              delay={0.2 + index * 0.2}
              className='season-corner-near'
            />
          </div>
        ))}
      </div>
      {place === 'home' && (
        <Garland
          art={art}
          count={9}
          className='season-garland-mobile inset-x-0 z-10'
        />
      )}
    </>
  );
}

// 横幅挂在精选区与首个分区之间，骨架与真实首页都渲染；still 表示骨架阶段，静止等待真实内容
export function SeasonHomeLintel({ still = false }: { still?: boolean }) {
  const art = useSeasonArt();
  if (!art) return null;
  return (
    <div
      aria-hidden='true'
      className='season-lintel pointer-events-none absolute hidden md:block'
    >
      <Garland art={art} count={6} className='inset-x-0 top-0' />
      {(['left', 'right'] as const).map((side, index) => (
        <Hanging
          key={side}
          art={art.side}
          delay={0.6 + index * 0.2}
          still={still}
          swing='lively'
          className={
            side === 'left' ? 'season-side left-0' : 'season-side left-full'
          }
        />
      ))}
    </div>
  );
}

export function SeasonTitleGarland() {
  const art = useSeasonArt();
  return art ? (
    <Garland
      art={art}
      count={5}
      className='season-garland-title right-0 top-0 -z-10'
    />
  ) : null;
}

export function SeasonMark({ className }: { className: string }) {
  const art = useSeasonArt();
  return art ? (
    <span aria-hidden='true' className={`pointer-events-none ${className}`}>
      <DecorImage src={art.mark} />
    </span>
  ) : null;
}

// 当前集右上角的角标，宿主需 relative 且不裁切
export function SeasonEpisodeMark() {
  return <SeasonMark className='absolute -right-1.5 -top-1.5 z-10 w-[18px]' />;
}

export function SeasonSectionMark() {
  return <SeasonMark className='mr-2 inline-block w-[18px] align-[-0.125em]' />;
}

export function SeasonCharm({
  className,
  delay = 0.3,
}: {
  className: string;
  delay?: number;
}) {
  const art = useSeasonArt();
  return art ? (
    <span
      aria-hidden='true'
      data-swing='lively'
      className={`season-hanging pointer-events-none absolute ${className}`}
      style={{ '--season-delay': `${delay}s` } as CSSProperties}
    >
      <DecorImage src={art.charm} />
    </span>
  ) : null;
}

export function SeasonBranch({ className }: { className: string }) {
  const art = useSeasonArt();
  return art ? (
    <span
      aria-hidden='true'
      className={`pointer-events-none block opacity-90 ${className}`}
    >
      <DecorImage src={art.branch} />
    </span>
  ) : null;
}

export function SeasonFooterBranch() {
  return (
    <div className='pointer-events-none absolute inset-0 hidden overflow-hidden md:block'>
      <SeasonBranch className='absolute -bottom-4 right-0 w-[280px]' />
    </div>
  );
}

function SeasonEmblem({ className }: { className: string }) {
  const art = useSeasonArt();
  return art ? (
    <span
      aria-hidden='true'
      className={`pointer-events-none absolute -z-10 block ${className}`}
    >
      <DecorImage src={art.emblem} />
    </span>
  ) : null;
}

// 宿主需 relative isolate overflow-hidden：装饰压在面板底色之上、内容之下
export function SeasonPanelDecor() {
  return (
    <>
      <SeasonBranch className='absolute -right-2 -top-1.5 -z-10 w-[104px] xl:w-[138px]' />
      <SeasonEmblem className='-bottom-24 -right-24 w-[300px] opacity-[0.14] dark:opacity-[0.07]' />
    </>
  );
}

export function SeasonLoginHangings() {
  const art = useSeasonArt();
  if (!art) return null;
  return (
    <div
      aria-hidden='true'
      className='pointer-events-none absolute inset-0 overflow-hidden'
    >
      <div className='absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-black/70 to-transparent lg:h-80' />
      <Hanging
        art={art.corner}
        rope={64}
        delay={0.3}
        swing='lively'
        className='left-[9%] top-0 w-[56px] lg:w-[92px]'
      />
      <Hanging
        art={art.corner}
        rope={20}
        delay={0.5}
        swing='lively'
        className='left-[26%] top-0 w-[40px] lg:left-[22%] lg:w-[64px]'
      />
      <Hanging
        art={art.corner}
        rope={150}
        delay={0.7}
        swing='lively'
        className='right-[8%] top-0 w-[46px] lg:w-[76px]'
      />
    </div>
  );
}

export function SeasonLoginEmblem() {
  return (
    <div className='pointer-events-none absolute inset-0 -z-10 overflow-hidden'>
      <SeasonEmblem className='-bottom-24 -right-24 w-[260px] opacity-[0.22] dark:opacity-20 lg:-bottom-32 lg:-right-32 lg:w-[380px]' />
    </div>
  );
}

const FALLING_COUNT = 26;
const between = (min: number, max: number) => min + Math.random() * (max - min);

interface FallingPiece {
  id: number;
  style: CSSProperties;
}

// 近大远小：depth 越大越大、越快、越实
function createFallingPieces(): FallingPiece[] {
  return Array.from({ length: FALLING_COUNT }, (_, id) => {
    const depth = Math.random() ** 1.5;
    return {
      id,
      style: {
        left: `${between(-6, 100)}%`,
        width: 7 + depth * 10,
        '--fall-time': `${between(9.5, 13) - depth * 4}s`,
        '--fall-delay': `${Math.random() < 0.35 ? between(0, 1.2) : between(0, 7)}s`,
        '--fall-start': `${between(-60, 0)}px`,
        '--fall-shift': `${between(-140, 220)}px`,
        '--fall-opacity': 0.45 + depth * 0.5,
        '--fall-ease': `cubic-bezier(${between(0.2, 0.5)}, ${between(0.1, 0.4)}, 0.75, 0.9)`,
        '--drift': `${between(8, 34)}px`,
        '--drift-time': `${between(1.3, 3.1)}s`,
        '--drift-delay': `${between(-3, 0)}s`,
        '--flip-axis': `${between(-1, 1)}, ${between(-1, 1)}, 0.5`,
        '--flip-from': `${between(0, 360)}deg`,
        '--flip-by': Math.random() < 0.5 ? '-360deg' : '360deg',
        '--flip-time': `${between(2.4, 7)}s`,
      } as CSSProperties,
    };
  });
}

// 进入首页飘一阵后移除，不循环；随机参数只在客户端生成，避免水合不一致
export function SeasonFalling() {
  const art = useSeasonArt();
  const falling = art?.falling;
  const [pieces, setPieces] = useState<FallingPiece[]>([]);

  useEffect(() => {
    if (
      !falling ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;
    setPieces(createFallingPieces());
    return () => setPieces([]);
  }, [falling]);

  if (!falling || pieces.length === 0) return null;
  return (
    <div
      aria-hidden='true'
      className='season-falling pointer-events-none absolute inset-0 overflow-hidden'
      onAnimationEnd={(event) => {
        const id = (event.target as HTMLElement).dataset.piece;
        if (id === undefined) return;
        setPieces((current) =>
          current.filter((piece) => piece.id !== Number(id)),
        );
      }}
    >
      {pieces.map((piece) => (
        <span key={piece.id} data-piece={piece.id} style={piece.style}>
          <span className='season-drift'>
            <img src={falling} alt='' className='season-flip' />
          </span>
        </span>
      ))}
    </div>
  );
}
