import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';

import { usePendingNavigation } from './usePendingNavigation';

const push = jest.fn();
const router = { push };

jest.mock('next/navigation', () => ({ useRouter: () => router }));

function createDestination() {
  let resolve!: () => void;
  const destination = {
    ready: false,
    promise: new Promise<void>((done) => {
      resolve = done;
    }),
    finish: () => {
      destination.ready = true;
      resolve();
    },
  };
  return destination;
}

function setup() {
  let nextDestination = createDestination();
  const hook = renderHook(() => {
    const navigation = usePendingNavigation();
    const [destination, setDestination] = useState<ReturnType<
      typeof createDestination
    > | null>(null);
    // 模拟 App Router 的状态更新挂起到目标路由就绪，保留真实 useTransition。
    push.mockImplementation(() => setDestination(nextDestination));
    if (destination && !destination.ready) throw destination.promise;
    return navigation;
  });
  return {
    ...hook,
    finish: async () => {
      await act(async () => {
        nextDestination.finish();
        await nextDestination.promise;
      });
    },
    next: () => {
      nextDestination = createDestination();
    },
  };
}

beforeEach(() => push.mockReset());

test('等待导航时连续点击只 push 一次', async () => {
  const { result, finish } = setup();
  expect(result.current.pending).toBe(false);

  act(() => result.current.navigate('/play?title=first'));
  expect(result.current.pending).toBe(true);
  act(() => result.current.navigate('/play?title=first'));
  act(() => result.current.navigate('/play?title=first'));

  expect(push).toHaveBeenCalledTimes(1);
  expect(push).toHaveBeenCalledWith('/play?title=first');
  await finish();
});

test('同一批次内连续调用只 push 一次', async () => {
  const { result, finish } = setup();

  act(() => {
    result.current.navigate('/play?title=same');
    result.current.navigate('/play?title=same');
  });

  expect(push).toHaveBeenCalledTimes(1);
  await finish();
});

test('导航立即完成时随后仍可再次导航', async () => {
  push.mockImplementation(() => {});
  const { result } = renderHook(() => usePendingNavigation());

  act(() => result.current.navigate('/play?title=first'));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  act(() => result.current.navigate('/play?title=second'));

  expect(push).toHaveBeenCalledTimes(2);
});

test('pending 结束后可以再次导航', async () => {
  const { result, finish, next } = setup();
  act(() => result.current.navigate('/play?title=first'));
  await finish();
  expect(result.current.pending).toBe(false);

  next();
  act(() => result.current.navigate('/play?title=second'));
  expect(result.current.pending).toBe(true);
  expect(push).toHaveBeenCalledTimes(2);
  expect(push).toHaveBeenLastCalledWith('/play?title=second');
  await finish();
  expect(result.current.pending).toBe(false);
});
