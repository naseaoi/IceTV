import type { MutableRefObject, RefCallback } from 'react';
import { useCallback, useEffect, useState } from 'react';

const DELTA_MODE_LINE = 1;
const DELTA_MODE_PAGE = 2;
const LINE_SCROLL_PX = 16;

function getWheelDeltaPixels(event: WheelEvent, pageSize: number): number {
  if (event.deltaMode === DELTA_MODE_LINE) {
    return event.deltaY * LINE_SCROLL_PX;
  }
  if (event.deltaMode === DELTA_MODE_PAGE) {
    return event.deltaY * pageSize;
  }
  return event.deltaY;
}

export function useHorizontalWheelScroll(
  externalRef?: MutableRefObject<HTMLDivElement | null>,
): RefCallback<HTMLDivElement> {
  const [element, setElement] = useState<HTMLDivElement | null>(null);

  const ref = useCallback<RefCallback<HTMLDivElement>>(
    (node) => {
      setElement(node);
      if (externalRef) externalRef.current = node;
    },
    [externalRef],
  );

  useEffect(() => {
    if (!element) return;

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;

      const maxScrollLeft = element.scrollWidth - element.clientWidth;
      if (maxScrollLeft <= 0) return;

      const delta = getWheelDeltaPixels(event, element.clientWidth);
      if (delta === 0) return;

      const canScroll =
        delta > 0
          ? Math.ceil(element.scrollLeft) < maxScrollLeft
          : element.scrollLeft > 0;
      if (!canScroll) return;

      event.preventDefault();
      element.scrollLeft = Math.min(
        maxScrollLeft,
        Math.max(0, element.scrollLeft + delta),
      );
    };

    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', handleWheel);
    };
  }, [element]);

  return ref;
}
