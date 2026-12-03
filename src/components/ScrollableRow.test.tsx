import { act, fireEvent, render } from '@testing-library/react';

import ScrollableRow from '@/components/ScrollableRow';
import {
  type DoubanCategoryApiResponse,
  normalizeDoubanCategoryItems,
} from '@/lib/douban-normalize';

describe('ScrollableRow', () => {
  const originalResizeObserver = global.ResizeObserver;
  const originalRequestAnimationFrame = window.requestAnimationFrame;
  const originalCancelAnimationFrame = window.cancelAnimationFrame;
  const originalClientWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'clientWidth',
  );
  const originalScrollWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollWidth',
  );
  let animationFrameId = 0;
  let animationFrames: Map<number, FrameRequestCallback>;

  const flushAnimationFrames = () => {
    act(() => {
      const callbacks = Array.from(animationFrames.values());
      animationFrames.clear();
      callbacks.forEach((callback) => callback(0));
    });
  };

  beforeEach(() => {
    animationFrames = new Map();

    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return this.classList.contains('overflow-x-auto') ? 300 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get() {
        return this.classList.contains('overflow-x-auto')
          ? this.children.length * 180 + 400
          : 0;
      },
    });

    window.requestAnimationFrame = jest.fn((callback: FrameRequestCallback) => {
      animationFrameId += 1;
      animationFrames.set(animationFrameId, callback);
      return animationFrameId;
    });
    window.cancelAnimationFrame = jest.fn((id: number) => {
      animationFrames.delete(id);
    });

    global.ResizeObserver = class ResizeObserver {
      constructor(_callback: ResizeObserverCallback) {}
      disconnect() {}
      observe() {}
      unobserve() {}
    };
  });

  afterEach(() => {
    global.ResizeObserver = originalResizeObserver;
    window.requestAnimationFrame = originalRequestAnimationFrame;
    window.cancelAnimationFrame = originalCancelAnimationFrame;

    if (originalClientWidth) {
      Object.defineProperty(
        HTMLElement.prototype,
        'clientWidth',
        originalClientWidth,
      );
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
    }
    if (originalScrollWidth) {
      Object.defineProperty(
        HTMLElement.prototype,
        'scrollWidth',
        originalScrollWidth,
      );
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
    }

    jest.restoreAllMocks();
  });

  it('推荐数据过滤无效和重复作品后按作品 ID 渲染，无 key 警告', () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation();
    const items = normalizeDoubanCategoryItems([
      { id: '1', title: '同名作品' },
      {},
      { id: '1', title: '重复作品' },
      { id: '2', title: '同名作品' },
    ] as DoubanCategoryApiResponse['items']);

    const { container } = render(
      <ScrollableRow>
        {items.map((item) => (
          <div key={item.id}>{item.title}</div>
        ))}
      </ScrollableRow>,
    );

    expect(container.querySelector('.overflow-x-auto')?.children).toHaveLength(
      2,
    );
    expect(
      consoleError.mock.calls.filter((args) =>
        args.some((arg) => /unique.*key|same key/i.test(String(arg))),
      ),
    ).toEqual([]);
  });

  it('只挂载首批卡片，并在横向滚动接近末端时追加', () => {
    const { container } = render(
      <ScrollableRow initialItemCount={2} mountBatchSize={2}>
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index}>卡片 {index}</div>
        ))}
      </ScrollableRow>,
    );

    const scroller = container.querySelector('.overflow-x-auto');
    expect(scroller).not.toBeNull();
    expect(scroller).toHaveClass('py-2', 'pb-4', 'pl-2', 'pr-5');
    expect(scroller?.children).toHaveLength(2);

    Object.defineProperty(scroller, 'scrollLeft', {
      configurable: true,
      value: 500,
      writable: true,
    });
    fireEvent.scroll(scroller as HTMLElement);
    flushAnimationFrames();

    expect(scroller?.children).toHaveLength(4);
  });
});
