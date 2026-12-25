'use client';

import { BookmarkCheck, ExternalLink, Play, Star } from 'lucide-react';
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import CoverImage from '@/components/CoverImage';
import { PAGE_CONTAINER_CLASS } from '@/components/page-container';
import SkeletonText, { SKELETON_TEXT_STRUT } from '@/components/SkeletonText';
import Spinner from '@/components/Spinner';
import {
  type WatchRecordTarget,
  useOpenWatchRecord,
} from '@/components/watch-record-context';
import {
  type HomeHeroItem,
  HERO_ITEM_LIMIT,
  isBackdropHero,
} from '@/features/home/lib/home-hero';
import { SeasonFalling } from '@/features/season-skin/components/SeasonDecor';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import {
  buildExternalSubjectUrl,
  hasDisplayableRate,
  usePosterPlay,
} from '@/hooks/usePosterPlay';
import { buildTmdbImageUrl } from '@/lib/tmdb-image';

const ROTATE_INTERVAL_MS = 8000;

// 横图加载失败时隐藏该层，露出页面底色，不显示无图占位
function useFailedBackdrops() {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const markFailed = useCallback((id: string) => {
    setFailed((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }, []);
  return { failed, markFailed };
}
// 横图四边淡出交给 mask 透明度而非叠底色，暗图在浅色底上不会被叠出灰雾。
// 横纵各一道无平台的钟形渐变相交，相乘后等透明度线近似椭圆，不出现方角
const DESKTOP_BACKDROP_MASK = [
  'linear-gradient(to right, transparent, rgba(0,0,0,.12) 10%, rgba(0,0,0,.38) 20%, rgba(0,0,0,.72) 30%, rgba(0,0,0,.95) 40%, #000 50%, #000 60%, rgba(0,0,0,.95) 70%, rgba(0,0,0,.68) 80%, rgba(0,0,0,.3) 90%, transparent)',
  'linear-gradient(to bottom, transparent, rgba(0,0,0,.31) 10%, rgba(0,0,0,.73) 20%, rgba(0,0,0,.97) 30%, #000 40%, #000 50%, rgba(0,0,0,.94) 60%, rgba(0,0,0,.74) 70%, rgba(0,0,0,.46) 80%, rgba(0,0,0,.21) 90%, transparent)',
].join(', ');
const DESKTOP_BACKDROP_MASK_STYLE = {
  maskImage: DESKTOP_BACKDROP_MASK,
  WebkitMaskImage: DESKTOP_BACKDROP_MASK,
  maskComposite: 'intersect',
  WebkitMaskComposite: 'source-in',
} as const;
// 真实 Hero 与骨架共用的几何类，骨架行高由同一字号行高撑出
// 横图右缘与内容列对齐，和左侧留白对称
const DESKTOP_BACKDROP_FRAME_CLASS =
  'absolute inset-y-0 right-0 w-full lg:w-[80%]';
// 只在文字列下铺底色保证可读，不延伸到画面主体
const DESKTOP_BACKDROP_SCRIM_CLASS =
  'absolute inset-0 bg-gradient-to-r from-gray-50 from-15% via-gray-50/60 via-35% to-transparent to-50% dark:from-gray-950 dark:via-gray-950/60';
const DESKTOP_BACKDROP_THUMB_CLASS = 'aspect-video w-20 rounded-md xl:w-28';
const DESKTOP_POSTER_THUMB_CLASS = 'aspect-[2/3] rounded-md';
const DESKTOP_THUMBS_CLASS =
  'relative z-10 hidden shrink-0 items-end gap-2 self-end pb-10 lg:flex';
const DESKTOP_HERO_COVER_CLASS =
  'aspect-[2/3] w-48 shrink-0 rounded-xl lg:w-56';
const HERO_TEXT_COLUMN_CLASS = 'min-w-0 max-w-2xl flex-1 pb-1';
const DESKTOP_HERO_TEXT = {
  label: 'text-xs',
  title: 'mt-2 text-4xl lg:text-5xl lg:leading-tight',
  meta: 'mt-3 text-[15px]',
  intro: 'text-[15px] leading-7',
  credits: 'mt-3 text-sm',
  actions: 'mt-7 flex items-center gap-3',
  button: 'h-11 rounded-full',
};
// 标签与按钮是块内的 inline-flex，骨架沿用同样的盒子与字号才能撑出相同行盒
const MOBILE_HERO_TEXT = {
  label: 'inline-flex rounded px-1.5 py-0.5 text-[11px] leading-4',
  title: 'mt-2 text-[28px] leading-tight',
  meta: 'mt-1.5 text-[13px]',
  intro: 'text-[13px] leading-5',
  actions: 'mt-4 flex items-center gap-2.5',
  button: 'inline-flex h-10 items-center rounded-full pl-4 pr-5 text-sm',
};
const DESKTOP_HERO_SECONDARY_BUTTON_CLASS = `${DESKTOP_HERO_TEXT.button} inline-flex items-center gap-2 bg-gray-900/[0.06] px-5 text-[15px] text-gray-700 transition-colors hover:bg-gray-900/10 dark:bg-white/10 dark:text-gray-200 dark:hover:bg-white/15`;
const DESKTOP_HERO_CONTAINER_CLASS = `${PAGE_CONTAINER_CLASS} relative flex h-[clamp(440px,58vh,560px)] items-end gap-10`;

function heroMetaParts(item: HomeHeroItem): string[] {
  return [
    item.year,
    item.region,
    item.genres?.slice(0, 3).join(' / '),
    item.episodesInfo,
  ].filter((part): part is string => Boolean(part));
}

function heroCredits(item: HomeHeroItem) {
  return [
    { label: '导演', names: item.directors },
    { label: '主演', names: item.actors },
  ].filter((credit): credit is { label: string; names: string } =>
    Boolean(credit.names),
  );
}

function HeroRate({ rate, className }: { rate: string; className: string }) {
  if (!hasDisplayableRate(rate)) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 font-semibold tabular-nums text-amber-500 dark:text-amber-300 ${className}`}
    >
      <Star className='h-[1em] w-[1em] fill-current' />
      {rate}
    </span>
  );
}

function HeroMetaLine({
  item,
  className,
}: {
  item: HomeHeroItem;
  className: string;
}) {
  const parts = heroMetaParts(item);
  return (
    <p className={`flex min-w-0 items-center gap-x-2 ${className}`}>
      <HeroRate rate={item.rate} className='shrink-0' />
      {parts.length > 0 && (
        <span className='truncate text-gray-600 dark:text-gray-300'>
          {parts.join(' · ')}
        </span>
      )}
    </p>
  );
}

function heroWatchRecordTarget(item: HomeHeroItem): WatchRecordTarget {
  return {
    source: 'douban',
    id: item.id,
    title: item.title,
    year: item.year,
    cover: item.poster,
    sourceName: '豆瓣',
    doubanId: Number(item.id),
  };
}

function HeroActions({ item }: { item: HomeHeroItem }) {
  const { pending, play, prefetch, cancelPrefetch } = usePosterPlay({
    title: item.title,
    year: item.year,
    type: item.type,
  });
  const openWatchRecord = useOpenWatchRecord();
  const externalUrl = buildExternalSubjectUrl(Number(item.id));

  return (
    <div className={DESKTOP_HERO_TEXT.actions}>
      <button
        type='button'
        onClick={play}
        disabled={pending}
        aria-busy={pending || undefined}
        onMouseEnter={prefetch}
        onMouseLeave={cancelPrefetch}
        onFocus={prefetch}
        onBlur={cancelPrefetch}
        className={`${DESKTOP_HERO_TEXT.button} inline-flex items-center gap-2 bg-brand-500 pl-5 pr-6 text-[15px] font-medium text-white shadow-lg shadow-brand-500/25 transition-colors hover:bg-brand-600`}
      >
        {pending ? (
          <Spinner className='h-4 w-4' label='正在打开' />
        ) : (
          <Play className='h-4 w-4 fill-current' />
        )}
        立即播放
      </button>
      {openWatchRecord && (
        <button
          type='button'
          onClick={() => openWatchRecord(heroWatchRecordTarget(item))}
          className={DESKTOP_HERO_SECONDARY_BUTTON_CLASS}
        >
          <BookmarkCheck className='h-4 w-4' />
          标记评分
        </button>
      )}
      {externalUrl && (
        <a
          href={externalUrl}
          target='_blank'
          rel='noopener noreferrer'
          className={DESKTOP_HERO_SECONDARY_BUTTON_CLASS}
        >
          豆瓣
          <ExternalLink className='h-3.5 w-3.5' />
        </a>
      )}
    </div>
  );
}

function HeroSlideContent({
  item,
  priority,
  showCover,
}: {
  item: HomeHeroItem;
  priority: boolean;
  showCover: boolean;
}) {
  const credits = heroCredits(item);

  return (
    <>
      {showCover && (
        <div
          className={`${DESKTOP_HERO_COVER_CLASS} relative overflow-hidden shadow-2xl shadow-black/30 ring-1 ring-black/5 dark:ring-white/10`}
        >
          <CoverImage
            src={item.poster}
            alt={item.title}
            sizes='(min-width: 1024px) 224px, 192px'
            priority={priority}
          />
        </div>
      )}

      <div className={HERO_TEXT_COLUMN_CLASS}>
        <p
          className={`${DESKTOP_HERO_TEXT.label} font-medium tracking-wider text-brand-600 dark:text-brand-300`}
        >
          {item.label}
        </p>
        <h2
          className={`${DESKTOP_HERO_TEXT.title} line-clamp-2 font-bold tracking-tight text-gray-900 dark:text-white`}
        >
          {item.title}
        </h2>
        <HeroMetaLine item={item} className={DESKTOP_HERO_TEXT.meta} />
        {item.intro && (
          <p
            className={`mt-4 ${DESKTOP_HERO_TEXT.intro} line-clamp-3 text-gray-700 dark:text-gray-300`}
          >
            {item.intro}
          </p>
        )}
        {credits.length > 0 && (
          <p
            className={`${DESKTOP_HERO_TEXT.credits} truncate text-gray-700 dark:text-gray-200`}
          >
            {credits.map((credit, index) => (
              <span key={credit.label} className={index > 0 ? 'ml-4' : ''}>
                <span className='mr-1.5 rounded bg-gray-900/[0.06] px-1.5 py-0.5 text-xs font-medium text-gray-500 dark:bg-white/10 dark:text-gray-400'>
                  {credit.label}
                </span>
                {credit.names}
              </span>
            ))}
          </p>
        )}
        <HeroActions item={item} />
      </div>
    </>
  );
}

interface HeroSlideState {
  index: number;
  // 正在滑出的上一张，动画结束后清空
  previous: number | null;
  direction: 1 | -1;
  // 每次切换递增；当前张 key 为 seq、上一张为 seq - 1，切换时复用同一节点改播滑出动画
  seq: number;
}

const SLIDE_CLASS =
  'absolute inset-0 flex items-end gap-10 pb-10 pt-24 motion-reduce:animate-none';

function DesktopPosterBackground({
  items,
  activeIndex,
}: {
  items: HomeHeroItem[];
  activeIndex: number;
}) {
  return (
    <>
      {items.map((item, index) => (
        <div
          key={item.id}
          className={`absolute inset-0 scale-125 blur-3xl transition-opacity duration-1000 ${
            index === activeIndex ? 'opacity-60 dark:opacity-45' : 'opacity-0'
          }`}
        >
          <CoverImage src={item.poster} alt='' sizes='128px' />
        </div>
      ))}
      <div className='absolute inset-0 bg-gradient-to-r from-gray-50/90 via-gray-50/60 to-gray-50/10 dark:from-gray-950/90 dark:via-gray-950/60 dark:to-gray-950/10' />
      <div className='absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-gray-50 to-transparent dark:from-gray-950' />
    </>
  );
}

function DesktopBackdropBackground({
  items,
  activeIndex,
  priority,
}: {
  items: HomeHeroItem[];
  activeIndex: number;
  priority: boolean;
}) {
  const { failed, markFailed } = useFailedBackdrops();
  // 只挂载看过的与下一张，未轮到的横图不提前下载；挂载过的保留以便淡出
  const [visited, setVisited] = useState<ReadonlySet<number>>(
    () => new Set([0]),
  );
  const nextIndex = (activeIndex + 1) % items.length;

  useEffect(() => {
    setVisited((prev) =>
      prev.has(activeIndex) ? prev : new Set(prev).add(activeIndex),
    );
  }, [activeIndex]);

  return (
    <>
      <div className={`${PAGE_CONTAINER_CLASS} absolute inset-0`}>
        <div className='relative h-full'>
          {items.map((item, index) => {
            const active = index === activeIndex;
            const mounted = active || index === nextIndex || visited.has(index);
            return (
              <div
                key={item.id}
                style={DESKTOP_BACKDROP_MASK_STYLE}
                className={`${DESKTOP_BACKDROP_FRAME_CLASS} transition-[opacity,transform] duration-1000 ease-out motion-reduce:transition-none ${
                  active ? 'scale-100 opacity-100' : 'scale-[1.03] opacity-0'
                }`}
              >
                {mounted && item.backdrop && !failed.has(item.id) && (
                  <CoverImage
                    src={buildTmdbImageUrl(item.backdrop, 'w1280')}
                    alt=''
                    sizes='(min-width: 1024px) 80vw, 100vw'
                    priority={priority && index === 0}
                    onUnavailable={() => markFailed(item.id)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className={DESKTOP_BACKDROP_SCRIM_CLASS} />
    </>
  );
}

function DesktopHero({
  items,
  priority,
  routeFallback,
}: {
  items: HomeHeroItem[];
  priority: boolean;
  routeFallback: boolean;
}) {
  const [slide, setSlide] = useState<HeroSlideState>({
    index: 0,
    previous: null,
    direction: 1,
    seq: 0,
  });
  const [paused, setPaused] = useState(false);
  // 移出后轮播重新计时，进度条随之从头开始
  const [resumeCount, setResumeCount] = useState(0);
  const count = items.length;
  const activeIndex = Math.min(slide.index, count - 1);
  const backdropMode = isBackdropHero(items);

  const goTo = useCallback((target: number, direction: 1 | -1) => {
    setSlide((state) =>
      target === state.index
        ? state
        : {
            index: target,
            previous: state.index,
            direction,
            seq: state.seq + 1,
          },
    );
  }, []);

  // 依赖 seq：手动切换后重新计时，避免刚点完就被自动轮播带走
  useEffect(() => {
    if (paused || count < 2) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        goTo((activeIndex + 1) % count, 1);
      }
    }, ROTATE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [activeIndex, count, goTo, paused, slide.seq]);

  const finishLeaving = (seq: number) => {
    setSlide((state) =>
      state.seq === seq && state.previous !== null
        ? { ...state, previous: null }
        : state,
    );
  };

  const slideStyle = { '--hero-dir': slide.direction } as CSSProperties;
  const previousItem =
    slide.previous !== null && slide.previous < count
      ? items[slide.previous]
      : null;

  return (
    <section
      aria-roledescription='carousel'
      aria-label='精选'
      className='relative -mt-16 hidden overflow-hidden md:block'
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => {
        setPaused(false);
        setResumeCount((value) => value + 1);
      }}
    >
      <div className='absolute inset-0' aria-hidden='true'>
        {backdropMode ? (
          <DesktopBackdropBackground
            items={items}
            activeIndex={activeIndex}
            priority={priority}
          />
        ) : (
          <DesktopPosterBackground items={items} activeIndex={activeIndex} />
        )}
      </div>
      {!routeFallback && <SeasonFalling />}

      <div className={DESKTOP_HERO_CONTAINER_CLASS}>
        <div className='relative h-full min-w-0 flex-1'>
          {previousItem && (
            <div
              key={slide.seq - 1}
              aria-hidden='true'
              inert
              style={slideStyle}
              className={`${SLIDE_CLASS} pointer-events-none animate-hero-slide-out motion-reduce:hidden`}
              onAnimationEnd={() => finishLeaving(slide.seq)}
            >
              <HeroSlideContent
                item={previousItem}
                priority={false}
                showCover={!backdropMode}
              />
            </div>
          )}
          <div
            key={slide.seq}
            aria-roledescription='slide'
            aria-label={`${activeIndex + 1} / ${count}`}
            style={slideStyle}
            className={`${SLIDE_CLASS} ${
              slide.seq > 0 ? 'animate-hero-slide-in' : ''
            }`}
          >
            <HeroSlideContent
              item={items[activeIndex]}
              priority={priority && activeIndex === 0 && !backdropMode}
              showCover={!backdropMode}
            />
          </div>
        </div>

        {count > 1 && (
          <div
            className={DESKTOP_THUMBS_CLASS}
            role='tablist'
            aria-label='切换精选'
          >
            {items.map((item, index) => {
              const active = index === activeIndex;
              const select = () => goTo(index, index > activeIndex ? 1 : -1);
              return backdropMode && item.backdrop ? (
                <button
                  key={item.id}
                  type='button'
                  role='tab'
                  aria-selected={active}
                  aria-label={item.title}
                  onClick={select}
                  className={`${DESKTOP_BACKDROP_THUMB_CLASS} relative overflow-hidden shadow-lg shadow-black/20 transition-[opacity,box-shadow] duration-300 ${
                    active
                      ? 'opacity-100 ring-2 ring-white/90 dark:ring-white/80'
                      : 'opacity-55 hover:opacity-90'
                  }`}
                >
                  <CoverImage
                    src={buildTmdbImageUrl(item.backdrop, 'w300')}
                    alt=''
                    sizes='112px'
                  />
                  {active && (
                    <span className='absolute inset-x-0 bottom-0 z-[110] h-[3px] bg-black/35'>
                      <span
                        key={`${slide.seq}-${resumeCount}`}
                        className='block h-full origin-left animate-hero-progress bg-white motion-reduce:hidden'
                        style={{
                          animationDuration: `${ROTATE_INTERVAL_MS}ms`,
                          animationPlayState: paused ? 'paused' : 'running',
                        }}
                      />
                    </span>
                  )}
                </button>
              ) : (
                <button
                  key={item.id}
                  type='button'
                  role='tab'
                  aria-selected={active}
                  aria-label={item.title}
                  onClick={select}
                  className={`${DESKTOP_POSTER_THUMB_CLASS} relative overflow-hidden transition-all duration-300 ${
                    active
                      ? 'w-14 opacity-100 ring-2 ring-brand-400 ring-offset-2 ring-offset-gray-50 dark:ring-offset-gray-950'
                      : 'w-11 opacity-50 hover:opacity-90'
                  }`}
                >
                  <CoverImage src={item.poster} alt='' sizes='64px' />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

const MOBILE_HERO_HEIGHT_CLASS = 'h-[min(125vw,72vh)]';
const MOBILE_ROTATE_INTERVAL_MS = 6000;

function MobileHeroSlide({
  item,
  priority,
}: {
  item: HomeHeroItem;
  priority: boolean;
}) {
  const { pending, play } = usePosterPlay({
    title: item.title,
    year: item.year,
    type: item.type,
  });
  const openWatchRecord = useOpenWatchRecord();

  return (
    <div
      aria-roledescription='slide'
      className={`relative w-full shrink-0 snap-center snap-always ${MOBILE_HERO_HEIGHT_CLASS}`}
    >
      <button
        type='button'
        tabIndex={-1}
        aria-hidden='true'
        onClick={play}
        disabled={pending}
        aria-busy={pending || undefined}
        className='absolute inset-0 isolate'
      >
        <CoverImage
          src={item.poster}
          alt=''
          sizes='100vw'
          priority={priority}
        />
      </button>
      {/* 顶部压暗保证透明顶栏上的白字在浅色海报上也可读 */}
      <div className='pointer-events-none absolute inset-x-0 top-0 h-44 bg-gradient-to-b from-black/60 via-black/25 to-transparent' />
      <div className='pointer-events-none absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-gray-50 via-gray-50/80 to-transparent dark:from-gray-950 dark:via-gray-950/80' />

      <div className='pointer-events-none absolute inset-x-0 bottom-0 px-4 pb-4'>
        <p
          className={`${MOBILE_HERO_TEXT.label} bg-brand-500 font-medium text-white`}
        >
          {item.label}
        </p>
        <h2
          className={`${MOBILE_HERO_TEXT.title} line-clamp-2 font-bold tracking-tight text-gray-900 dark:text-white`}
        >
          {item.title}
        </h2>
        <HeroMetaLine item={item} className={MOBILE_HERO_TEXT.meta} />
        {item.intro && (
          <p
            className={`mt-2 ${MOBILE_HERO_TEXT.intro} line-clamp-2 text-gray-600 dark:text-gray-300`}
          >
            {item.intro}
          </p>
        )}
        <div className={MOBILE_HERO_TEXT.actions}>
          <button
            type='button'
            onClick={play}
            disabled={pending}
            aria-busy={pending || undefined}
            className={`${MOBILE_HERO_TEXT.button} pointer-events-auto gap-1.5 bg-brand-500 font-medium text-white shadow-lg shadow-brand-500/25 transition-transform active:scale-95`}
          >
            {pending ? (
              <Spinner className='h-4 w-4' label='正在打开' />
            ) : (
              <Play className='h-4 w-4 fill-current' />
            )}
            立即播放
          </button>
          {openWatchRecord && (
            <button
              type='button'
              aria-label='标记评分'
              onClick={() => openWatchRecord(heroWatchRecordTarget(item))}
              className='pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full bg-gray-900/[0.06] text-gray-700 transition-transform active:scale-95 dark:bg-white/10 dark:text-gray-200'
            >
              <BookmarkCheck className='h-[18px] w-[18px]' />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function MobileHero({
  items,
  priority,
}: {
  items: HomeHeroItem[];
  priority: boolean;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [touching, setTouching] = useState(false);
  const count = items.length;

  const handleScroll = () => {
    const track = trackRef.current;
    if (!track || track.clientWidth === 0) return;
    setActiveIndex(Math.round(track.scrollLeft / track.clientWidth));
  };

  // 依赖 activeIndex：手动滑动后重新计时
  useEffect(() => {
    if (touching || count < 2) return;
    const timer = window.setTimeout(() => {
      const track = trackRef.current;
      if (!track || document.visibilityState !== 'visible') return;
      const next = (activeIndex + 1) % count;
      track.scrollTo({ left: next * track.clientWidth, behavior: 'smooth' });
    }, MOBILE_ROTATE_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [activeIndex, count, touching]);

  return (
    <section
      aria-roledescription='carousel'
      aria-label='精选'
      className='relative md:hidden'
    >
      <div
        ref={trackRef}
        onScroll={handleScroll}
        onTouchStart={() => setTouching(true)}
        onTouchEnd={() => setTouching(false)}
        onTouchCancel={() => setTouching(false)}
        className='scrollbar-hide flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain'
      >
        {items.map((item, index) => (
          <MobileHeroSlide
            key={item.id}
            item={item}
            priority={priority && index === 0}
          />
        ))}
      </div>
      {count > 1 && (
        <div
          aria-hidden='true'
          className='pointer-events-none absolute bottom-7 right-4 flex items-center gap-1.5'
        >
          {items.map((item, index) => (
            <span
              key={item.id}
              className={`h-1.5 rounded-full transition-all duration-300 ${
                index === activeIndex
                  ? 'w-4 bg-brand-500 dark:bg-brand-400'
                  : 'w-1.5 bg-gray-900/20 dark:bg-white/30'
              }`}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function HomeHero({
  items,
  likelyMobile,
  routeFallback,
}: {
  items: HomeHeroItem[];
  likelyMobile: boolean;
  // 路由骨架阶段随后会重挂，花瓣等真实首页再飘
  routeFallback: boolean;
}) {
  const isMobile = useIsMobileViewport();
  if (items.length === 0) return null;

  // 视口未知（服务端与水合）时两套都输出由 CSS 断点切换，只按请求头推测给一套首图预加载；
  // 水合后只保留当前一套，隐藏侧的海报加载和轮播计时随之消失
  const mobileFirst = isMobile ?? likelyMobile;
  return (
    <>
      {isMobile !== true && (
        <DesktopHero
          items={items}
          priority={!mobileFirst}
          routeFallback={routeFallback}
        />
      )}
      {isMobile !== false && (
        <MobileHero items={items} priority={mobileFirst} />
      )}
    </>
  );
}

// backdrop 与真实 Hero 的横图版式对应：无竖版封面，背景为横图区域，缩略图为横图比例
export function HomeHeroSkeleton({ backdrop = false }: { backdrop?: boolean }) {
  return (
    <>
      <section
        aria-hidden='true'
        className='relative -mt-16 hidden overflow-hidden md:block'
      >
        {backdrop && (
          <div className='absolute inset-0'>
            <div className={`${PAGE_CONTAINER_CLASS} absolute inset-0`}>
              <div className='relative h-full'>
                <div
                  style={DESKTOP_BACKDROP_MASK_STYLE}
                  className={`skeleton ${DESKTOP_BACKDROP_FRAME_CLASS}`}
                />
              </div>
            </div>
            <div className={DESKTOP_BACKDROP_SCRIM_CLASS} />
          </div>
        )}
        <div className={DESKTOP_HERO_CONTAINER_CLASS}>
          <div className='relative h-full min-w-0 flex-1'>
            <div className={SLIDE_CLASS}>
              {!backdrop && (
                <div className={`skeleton ${DESKTOP_HERO_COVER_CLASS}`} />
              )}
              <div className={HERO_TEXT_COLUMN_CLASS}>
                <SkeletonText
                  className={DESKTOP_HERO_TEXT.label}
                  barClassName='h-3 w-10 rounded'
                />
                <SkeletonText
                  className={DESKTOP_HERO_TEXT.title}
                  barClassName='w-2/3 self-stretch rounded-lg'
                />
                <SkeletonText
                  className={DESKTOP_HERO_TEXT.meta}
                  barClassName='h-4 w-1/2 rounded'
                />
                <div className='mt-4'>
                  {['w-full', 'w-11/12', 'w-3/5'].map((width) => (
                    <SkeletonText
                      key={width}
                      className={DESKTOP_HERO_TEXT.intro}
                      barClassName={`h-4 rounded ${width}`}
                    />
                  ))}
                </div>
                <SkeletonText
                  className={DESKTOP_HERO_TEXT.credits}
                  barClassName='h-3.5 w-2/3 rounded'
                />
                <div className={DESKTOP_HERO_TEXT.actions}>
                  <div
                    className={`skeleton w-32 ${DESKTOP_HERO_TEXT.button}`}
                  />
                  <div
                    className={`skeleton w-32 ${DESKTOP_HERO_TEXT.button}`}
                  />
                  <div
                    className={`skeleton w-24 ${DESKTOP_HERO_TEXT.button}`}
                  />
                </div>
              </div>
            </div>
          </div>
          <div className={DESKTOP_THUMBS_CLASS}>
            {Array.from({ length: HERO_ITEM_LIMIT }, (_, index) => (
              <div
                key={index}
                className={`skeleton ${
                  backdrop
                    ? DESKTOP_BACKDROP_THUMB_CLASS
                    : `${DESKTOP_POSTER_THUMB_CLASS} ${index === 0 ? 'w-14' : 'w-11'}`
                }`}
              />
            ))}
          </div>
        </div>
      </section>
      <section
        aria-hidden='true'
        className={`relative md:hidden ${MOBILE_HERO_HEIGHT_CLASS}`}
      >
        <div className='skeleton absolute inset-0' />
        <div className='absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-gray-50 to-transparent dark:from-gray-950' />
        <div className='absolute inset-x-0 bottom-0 px-4 pb-4'>
          <p className={`skeleton w-8 ${MOBILE_HERO_TEXT.label}`}>
            {SKELETON_TEXT_STRUT}
          </p>
          <SkeletonText
            className={MOBILE_HERO_TEXT.title}
            barClassName='w-2/3 self-stretch rounded-lg'
          />
          <SkeletonText
            className={MOBILE_HERO_TEXT.meta}
            barClassName='h-3.5 w-1/2 rounded'
          />
          <div className='mt-2'>
            <SkeletonText
              className={MOBILE_HERO_TEXT.intro}
              barClassName='h-3 w-full rounded'
            />
            <SkeletonText
              className={MOBILE_HERO_TEXT.intro}
              barClassName='h-3 w-3/4 rounded'
            />
          </div>
          <div className={MOBILE_HERO_TEXT.actions}>
            <div className={`skeleton w-28 ${MOBILE_HERO_TEXT.button}`}>
              {SKELETON_TEXT_STRUT}
            </div>
          </div>
        </div>
        <div className='absolute bottom-7 right-4 flex items-center gap-1.5'>
          {Array.from({ length: HERO_ITEM_LIMIT }, (_, index) => (
            <div
              key={index}
              className={`skeleton h-1.5 rounded-full ${index === 0 ? 'w-4' : 'w-1.5'}`}
            />
          ))}
        </div>
      </section>
    </>
  );
}
