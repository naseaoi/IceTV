import { act, cleanup, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';

import { usePresence } from './usePresence';

const EXIT_MS = 300;

function Overlay({
  open,
  onRender,
}: {
  open: boolean;
  onRender?: (state: {
    open: boolean;
    mounted: boolean;
    visible: boolean;
  }) => void;
}) {
  const { mounted, visible } = usePresence(open, EXIT_MS);
  onRender?.({ open, mounted, visible });
  return mounted ? <div data-testid='overlay' data-open={visible} /> : null;
}

describe('usePresence', () => {
  let frames: Map<number, FrameRequestCallback>;
  let nextFrameId: number;
  let scheduledStates: (string | null | undefined)[];

  function advanceFrame() {
    const pending = [...frames.values()];
    frames.clear();
    act(() => pending.forEach((callback) => callback(performance.now())));
  }

  beforeEach(() => {
    jest.useFakeTimers();
    frames = new Map();
    nextFrameId = 0;
    scheduledStates = [];
    jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        scheduledStates.push(
          screen.queryByTestId('overlay')?.getAttribute('data-open'),
        );
        const id = ++nextFrameId;
        frames.set(id, callback);
        return id;
      });
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      frames.delete(id);
    });
  });

  afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('does not mount, schedule frames, or create exit timers when initially closed', () => {
    render(<Overlay open={false} />);
    expect(screen.queryByTestId('overlay')).toBeNull();
    expect(frames.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([false, true])(
    'commits hidden DOM before scheduling entrance (initial open: %s)',
    (initialOpen) => {
      const { rerender } = render(<Overlay open={initialOpen} />);
      if (!initialOpen) {
        expect(screen.queryByTestId('overlay')).toBeNull();
        expect(frames.size).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
        rerender(<Overlay open />);
      }

      // 检查安排 rAF 当时的 DOM，而非 act 刷完所有更新后的最终状态。
      expect(scheduledStates).toEqual(['false']);
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'false',
      );
      advanceFrame();
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'false',
      );
      advanceFrame();
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'true',
      );

      rerender(<Overlay open={false} />);
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'false',
      );
      act(() => jest.advanceTimersByTime(EXIT_MS - 1));
      expect(screen.getByTestId('overlay')).toBeInTheDocument();
      act(() => jest.advanceTimersByTime(1));
      expect(screen.queryByTestId('overlay')).toBeNull();
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('reports visible as false on the closing render itself', () => {
    const snapshots: { open: boolean; mounted: boolean; visible: boolean }[] =
      [];
    const { rerender } = render(
      <Overlay open onRender={(state) => snapshots.push(state)} />,
    );
    advanceFrame();
    advanceFrame();
    expect(screen.getByTestId('overlay')).toHaveAttribute('data-open', 'true');

    snapshots.length = 0;
    rerender(
      <Overlay open={false} onRender={(state) => snapshots.push(state)} />,
    );

    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.every((state) => !state.visible)).toBe(true);
    expect(screen.getByTestId('overlay')).toHaveAttribute('data-open', 'false');
  });

  it('commits hidden state before becoming visible across repeated open-close-unmount cycles', () => {
    const { rerender } = render(<Overlay open={false} />);

    for (let cycle = 0; cycle < 3; cycle += 1) {
      scheduledStates = [];
      rerender(<Overlay open />);

      expect(scheduledStates).toEqual(['false']);
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'false',
      );
      advanceFrame();
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'false',
      );
      advanceFrame();
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'true',
      );

      rerender(<Overlay open={false} />);
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'false',
      );
      act(() => jest.advanceTimersByTime(EXIT_MS));
      expect(screen.queryByTestId('overlay')).toBeNull();
      expect(jest.getTimerCount()).toBe(0);
    }
  });

  it.each([0, 1, 2])(
    'cancels pending entrance and exit when reopened after %s frames and stays hidden for two frames',
    (elapsedFrames) => {
      const { rerender } = render(<Overlay open />);
      for (let i = 0; i < elapsedFrames; i += 1) advanceFrame();

      rerender(<Overlay open={false} />);
      expect(frames.size).toBe(0);
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'false',
      );
      act(() => jest.advanceTimersByTime(EXIT_MS / 2));

      scheduledStates = [];
      rerender(<Overlay open />);
      expect(jest.getTimerCount()).toBe(0);
      expect(scheduledStates).toEqual(['false']);
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'false',
      );
      advanceFrame();
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'false',
      );
      advanceFrame();
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'true',
      );
      act(() => jest.advanceTimersByTime(EXIT_MS * 2));
      expect(screen.getByTestId('overlay')).toHaveAttribute(
        'data-open',
        'true',
      );

      rerender(<Overlay open={false} />);
      act(() => jest.advanceTimersByTime(EXIT_MS));
      expect(screen.queryByTestId('overlay')).toBeNull();
    },
  );

  it.each([0, 1, 2])(
    'cleans up on unmount after %s frames',
    (elapsedFrames) => {
      const { unmount } = render(<Overlay open />);
      for (let i = 0; i < elapsedFrames; i += 1) advanceFrame();
      unmount();
      expect(frames.size).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('cleans up an exit timer on unmount', () => {
    const { rerender, unmount } = render(<Overlay open />);
    advanceFrame();
    advanceFrame();
    rerender(<Overlay open={false} />);
    expect(jest.getTimerCount()).toBe(1);
    unmount();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps one entrance sequence under StrictMode effect replay', () => {
    render(
      <StrictMode>
        <Overlay open />
      </StrictMode>,
    );
    expect(frames.size).toBe(1);
    expect(scheduledStates.every((state) => state === 'false')).toBe(true);
    advanceFrame();
    advanceFrame();
    expect(screen.getByTestId('overlay')).toHaveAttribute('data-open', 'true');
    expect(frames.size).toBe(0);
  });
});
