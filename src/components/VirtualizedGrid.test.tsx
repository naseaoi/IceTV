import { act, render } from '@testing-library/react';
import type { ReactNode } from 'react';

import { getGridLayout } from '@/components/virtualized-grid/layout';
import { VirtualizedGrid } from '@/components/VirtualizedGrid';

interface ResizeObserverRecord {
  callback: ResizeObserverCallback;
  elements: Set<Element>;
}

describe('VirtualizedGrid', () => {
  const originalResizeObserver = global.ResizeObserver;
  const originalRequestAnimationFrame = window.requestAnimationFrame;
  const originalCancelAnimationFrame = window.cancelAnimationFrame;
  let animationFrameId = 0;
  let animationFrames: Map<number, FrameRequestCallback>;
  let resizeObservers: ResizeObserverRecord[];

  const flushAnimationFrames = () => {
    act(() => {
      const callbacks = Array.from(animationFrames.values());
      animationFrames.clear();
      callbacks.forEach((callback) => callback(0));
    });
  };

  beforeEach(() => {
    animationFrames = new Map();
    resizeObservers = [];

    window.requestAnimationFrame = jest.fn((callback: FrameRequestCallback) => {
      animationFrameId += 1;
      animationFrames.set(animationFrameId, callback);
      return animationFrameId;
    });
    window.cancelAnimationFrame = jest.fn((id: number) => {
      animationFrames.delete(id);
    });

    global.ResizeObserver = class ResizeObserver {
      private readonly record: ResizeObserverRecord;

      constructor(callback: ResizeObserverCallback) {
        this.record = { callback, elements: new Set() };
        resizeObservers.push(this.record);
      }

      disconnect() {
        this.record.elements.clear();
      }

      observe(element: Element) {
        this.record.elements.add(element);
      }

      unobserve(element: Element) {
        this.record.elements.delete(element);
      }
    };

    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      bottom: 500,
      height: 300,
      left: 0,
      right: 900,
      top: 200,
      width: 900,
      x: 0,
      y: 200,
      toJSON: () => ({}),
    });
  });

  afterEach(() => {
    global.ResizeObserver = originalResizeObserver;
    window.requestAnimationFrame = originalRequestAnimationFrame;
    window.cancelAnimationFrame = originalCancelAnimationFrame;
    jest.restoreAllMocks();
  });

  it('通过滚动和尺寸变化更新视口，不创建常驻轮询', () => {
    const timeoutSpy = jest.spyOn(window, 'setTimeout');
    const items = Array.from({ length: 60 }, (_, index) => ({
      id: String(index),
    }));

    render(
      <VirtualizedGrid
        items={items}
        getKey={(item) => item.id}
        renderItem={(item) => <span>{item.id}</span>}
        fallbackClassName='grid'
      />,
    );

    flushAnimationFrames();

    expect(timeoutSpy).not.toHaveBeenCalled();
    expect(
      resizeObservers.some(
        ({ elements }) =>
          elements.has(document.documentElement) && elements.has(document.body),
      ),
    ).toBe(true);

    const frameCountBeforeScroll = (window.requestAnimationFrame as jest.Mock)
      .mock.calls.length;

    act(() => {
      document.dispatchEvent(new Event('scroll'));
    });

    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(
      frameCountBeforeScroll + 1,
    );
    flushAnimationFrames();

    const viewportObserver = resizeObservers.find(({ elements }) =>
      elements.has(document.body),
    );
    const frameCountBeforeResize = (window.requestAnimationFrame as jest.Mock)
      .mock.calls.length;

    act(() => {
      viewportObserver?.callback([], {} as ResizeObserver);
    });

    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(
      frameCountBeforeResize + 1,
    );
    expect(timeoutSpy).not.toHaveBeenCalled();
  });

  it('从回退网格切换到虚拟定位时原地复用已挂载卡片，不触发卸载重挂载', () => {
    let rectWidth = 0;
    jest
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(() => ({
        bottom: 500,
        height: 300,
        left: 0,
        right: rectWidth,
        top: 200,
        width: rectWidth,
        x: 0,
        y: 200,
        toJSON: () => ({}),
      }));

    const onMount = jest.fn();
    const onUnmount = jest.fn();
    function TrackedCard({ id }: { id: string }) {
      const React = jest.requireActual('react') as typeof import('react');
      React.useEffect(() => {
        onMount(id);
        return () => onUnmount(id);
      }, [id]);
      return <span data-card-id={id}>{id}</span>;
    }

    const items = Array.from({ length: 12 }, (_, index) => ({
      id: String(index),
    }));
    const { container } = render(
      <VirtualizedGrid
        items={items}
        getKey={(item) => item.id}
        renderItem={(item) => <TrackedCard id={item.id} />}
        fallbackClassName='grid'
      />,
    );

    const firstCardBefore = container.querySelector('[data-card-id="0"]');
    expect(firstCardBefore).not.toBeNull();
    expect(onMount).toHaveBeenCalledTimes(12);
    expect(onUnmount).not.toHaveBeenCalled();

    rectWidth = 900;
    act(() => {
      resizeObservers[0]?.callback([], {} as ResizeObserver);
    });
    flushAnimationFrames();

    const firstCardAfter = container.querySelector('[data-card-id="0"]');
    expect(firstCardAfter).toBe(firstCardBefore);
    expect(firstCardAfter?.parentElement).toHaveClass('absolute');
    expect(onMount).toHaveBeenCalledTimes(12);
    expect(onUnmount).not.toHaveBeenCalled();
  });

  it('传入末行占位时按实际列数补齐最后一行，不追加整行', () => {
    const items = Array.from({ length: 7 }, (_, index) => ({
      id: String(index),
    }));
    const renderGrid = (placeholder?: ReactNode) => (
      <VirtualizedGrid
        items={items}
        getKey={(item) => item.id}
        renderItem={(item) => <span data-card-id={item.id}>{item.id}</span>}
        fallbackClassName='grid'
        lastRowPlaceholder={placeholder}
      />
    );
    const { container, rerender } = render(
      renderGrid(<span data-placeholder />),
    );
    flushAnimationFrames();

    const { columnCount } = getGridLayout(900, window.innerWidth);
    const missing = (columnCount - (7 % columnCount)) % columnCount;
    expect(missing).toBeGreaterThan(0);
    expect(container.querySelectorAll('[data-card-id]')).toHaveLength(7);
    expect(container.querySelectorAll('[data-placeholder]')).toHaveLength(
      missing,
    );

    rerender(renderGrid());
    expect(container.querySelectorAll('[data-placeholder]')).toHaveLength(0);
  });
});
