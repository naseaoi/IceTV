import { act, render, screen } from '@testing-library/react';

import {
  AdminFloatingBar,
  AdminFloatingDock,
} from '@/features/admin/components/AdminSaveBar';

describe('AdminFloatingDock', () => {
  const originalResizeObserver = global.ResizeObserver;

  afterEach(() => {
    global.ResizeObserver = originalResizeObserver;
  });

  it('通过 portal 挂到 document.body，并在原位置渲染随高度更新的流内占位', () => {
    let resizeCallback: ResizeObserverCallback | null = null;
    const observe = jest.fn();
    const disconnect = jest.fn();

    global.ResizeObserver = jest.fn((callback: ResizeObserverCallback) => {
      resizeCallback = callback;
      return {
        observe,
        unobserve: jest.fn(),
        disconnect,
      } as unknown as ResizeObserver;
    }) as unknown as typeof ResizeObserver;

    const { container, unmount } = render(
      <AdminFloatingDock>
        <AdminFloatingBar label='测试浮动栏'>
          <span>内容</span>
        </AdminFloatingBar>
      </AdminFloatingDock>,
    );

    const region = screen.getByRole('region', { name: '测试浮动栏' });
    // 浮动栏挂载到 body 而非原容器内
    expect(container.contains(region)).toBe(false);
    expect(document.body.contains(region)).toBe(true);

    // 原位置存在 aria-hidden 流内占位
    const spacer = container.firstElementChild as HTMLElement;
    expect(spacer).toHaveAttribute('aria-hidden', 'true');
    expect(observe).toHaveBeenCalledTimes(1);

    const observedNode = observe.mock.calls[0][0] as HTMLElement;
    Object.defineProperty(observedNode, 'offsetHeight', {
      configurable: true,
      value: 104,
    });
    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
    });
    expect(spacer.style.height).toBe('calc(104px + 1rem)');

    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
