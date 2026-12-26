import { useCallback, useEffect, useRef, useState } from 'react';

import { useHorizontalWheelScroll } from '@/hooks/useHorizontalWheelScroll';
import { getHorizontalScrollMaskStyle } from '@/lib/scroll-edge-fade';

// 固定一行，避免类型过多时把头部撑出封面；溢出时横向滚动，边缘淡出提示还有内容
export function GenreRow({ genres }: { genres: string[] }) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const setScrollerRef = useHorizontalWheelScroll(scrollerRef);
  const [fade, setFade] = useState({ left: false, right: false });

  const syncFade = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const maxScrollLeft = scroller.scrollWidth - scroller.clientWidth;
    const left = scroller.scrollLeft > 1;
    const right = scroller.scrollLeft < maxScrollLeft - 1;
    setFade((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  const genreKey = genres.join('\n');
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollLeft = 0;
    syncFade();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncFade);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [genreKey, syncFade]);

  return (
    <div
      ref={setScrollerRef}
      onScroll={syncFade}
      className='scrollbar-hide overflow-x-auto overscroll-x-contain'
      style={getHorizontalScrollMaskStyle(fade.left, fade.right)}
    >
      <ul aria-label='类型' className='flex w-max gap-1'>
        {genres.map((genre) => (
          <li
            key={genre}
            className='whitespace-nowrap rounded bg-gray-900/[0.05] px-1.5 py-0.5 text-[11px] leading-4 text-gray-500 dark:bg-white/[0.06] dark:text-gray-400'
          >
            {genre}
          </li>
        ))}
      </ul>
    </div>
  );
}
