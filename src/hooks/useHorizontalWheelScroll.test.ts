import { act, renderHook } from '@testing-library/react';
import type { MutableRefObject } from 'react';

import { useHorizontalWheelScroll } from './useHorizontalWheelScroll';

function createScrollableContainer({
  clientWidth = 200,
  scrollWidth = 500,
  scrollLeft = 0,
}: {
  clientWidth?: number;
  scrollWidth?: number;
  scrollLeft?: number;
} = {}) {
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientWidth', {
    configurable: true,
    value: clientWidth,
  });
  Object.defineProperty(el, 'scrollWidth', {
    configurable: true,
    value: scrollWidth,
  });
  el.scrollLeft = scrollLeft;
  return el;
}

function dispatchWheel(el: HTMLElement, init: WheelEventInit) {
  const event = new WheelEvent('wheel', { cancelable: true, ...init });
  el.dispatchEvent(event);
  return event;
}

describe('useHorizontalWheelScroll', () => {
  it('竖向滚轮转为横向滚动并拦截默认行为，按 deltaMode 换算像素', () => {
    const externalRef: MutableRefObject<HTMLDivElement | null> = {
      current: null,
    };
    const { result } = renderHook(() => useHorizontalWheelScroll(externalRef));
    const el = createScrollableContainer({
      clientWidth: 200,
      scrollWidth: 500,
    });

    act(() => result.current(el));
    expect(externalRef.current).toBe(el);

    // pixel 模式（默认 0）
    const pixelForward = dispatchWheel(el, { deltaY: 60 });
    expect(pixelForward.defaultPrevented).toBe(true);
    expect(el.scrollLeft).toBe(60);

    const pixelBackward = dispatchWheel(el, { deltaY: -20 });
    expect(pixelBackward.defaultPrevented).toBe(true);
    expect(el.scrollLeft).toBe(40);

    // line 模式（1）：按 16px/行换算
    const lineEvent = dispatchWheel(el, { deltaY: 3, deltaMode: 1 });
    expect(lineEvent.defaultPrevented).toBe(true);
    expect(el.scrollLeft).toBe(88);

    // page 模式（2）：按容器宽度换算
    const pageEvent = dispatchWheel(el, { deltaY: 0.5, deltaMode: 2 });
    expect(pageEvent.defaultPrevented).toBe(true);
    expect(el.scrollLeft).toBe(188);
  });

  it('已到最左、最右端或内容不溢出时放行', () => {
    const { result } = renderHook(() => useHorizontalWheelScroll());
    const el = createScrollableContainer({
      clientWidth: 200,
      scrollWidth: 300,
      scrollLeft: 0,
    });

    act(() => result.current(el));

    // 最左端继续向左滚：放行
    const atLeft = dispatchWheel(el, { deltaY: -40 });
    expect(atLeft.defaultPrevented).toBe(false);
    expect(el.scrollLeft).toBe(0);

    // 滚到最右端（被钳制到 maxScrollLeft = 100）
    const toRight = dispatchWheel(el, { deltaY: 150 });
    expect(toRight.defaultPrevented).toBe(true);
    expect(el.scrollLeft).toBe(100);

    // 已在最右端继续向右滚：放行
    const atRight = dispatchWheel(el, { deltaY: 40 });
    expect(atRight.defaultPrevented).toBe(false);
    expect(el.scrollLeft).toBe(100);

    // 内容不溢出时放行
    const nonOverflow = createScrollableContainer({
      clientWidth: 200,
      scrollWidth: 200,
    });
    act(() => result.current(nonOverflow));
    const noScroll = dispatchWheel(nonOverflow, { deltaY: 40 });
    expect(noScroll.defaultPrevented).toBe(false);
    expect(nonOverflow.scrollLeft).toBe(0);
  });

  it('横向手势（|deltaX| >= |deltaY|）与按住 Ctrl 缩放时不干预', () => {
    const { result } = renderHook(() => useHorizontalWheelScroll());
    const el = createScrollableContainer({
      clientWidth: 200,
      scrollWidth: 500,
      scrollLeft: 50,
    });

    act(() => result.current(el));

    const pureHorizontal = dispatchWheel(el, { deltaX: 40, deltaY: 0 });
    expect(pureHorizontal.defaultPrevented).toBe(false);
    expect(el.scrollLeft).toBe(50);

    const equalAxis = dispatchWheel(el, { deltaX: -30, deltaY: 30 });
    expect(equalAxis.defaultPrevented).toBe(false);
    expect(el.scrollLeft).toBe(50);

    const dominantHorizontal = dispatchWheel(el, { deltaX: -50, deltaY: 20 });
    expect(dominantHorizontal.defaultPrevented).toBe(false);
    expect(el.scrollLeft).toBe(50);

    const ctrlZoom = dispatchWheel(el, { deltaY: 60, ctrlKey: true });
    expect(ctrlZoom.defaultPrevented).toBe(false);
    expect(el.scrollLeft).toBe(50);
  });

  it('以 passive: false 绑定，容器卸载时移除，重新挂载后重新绑定', () => {
    const externalRef: MutableRefObject<HTMLDivElement | null> = {
      current: null,
    };
    const { result, unmount } = renderHook(() =>
      useHorizontalWheelScroll(externalRef),
    );
    const first = createScrollableContainer();
    const addSpy = jest.spyOn(first, 'addEventListener');
    const removeSpy = jest.spyOn(first, 'removeEventListener');

    act(() => result.current(first));
    expect(addSpy).toHaveBeenCalledWith('wheel', expect.any(Function), {
      passive: false,
    });

    // 模拟 searchQuery 非空导致容器卸载
    act(() => result.current(null));
    expect(externalRef.current).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith('wheel', expect.any(Function));
    const afterDetach = dispatchWheel(first, { deltaY: 40 });
    expect(afterDetach.defaultPrevented).toBe(false);

    // 模拟清空搜索后容器重新挂载
    const second = createScrollableContainer();
    const secondRemoveSpy = jest.spyOn(second, 'removeEventListener');
    act(() => result.current(second));
    expect(externalRef.current).toBe(second);
    const onRemount = dispatchWheel(second, { deltaY: 50 });
    expect(onRemount.defaultPrevented).toBe(true);
    expect(second.scrollLeft).toBe(50);

    // 组件卸载时移除监听
    unmount();
    expect(secondRemoveSpy).toHaveBeenCalledWith('wheel', expect.any(Function));
  });
});
