import { act, renderHook } from '@testing-library/react';

import { usePlaybackIntentPrefetch } from '@/hooks/usePlaybackIntentPrefetch';
import { preloadPlayerModules } from '@/lib/player-runtime';
import { preloadProxyModes } from '@/lib/proxy-modes';
import {
  canUseHoverPrefetch,
  canUseNetworkPrefetch,
  PREFETCH_INTENT_DELAY_MS,
  warmupForPlayback,
} from '@/lib/video-prefetch';

const mockPrefetch = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ prefetch: mockPrefetch }),
}));
jest.mock('@/lib/player-runtime', () => ({
  preloadPlayerModules: jest.fn(),
}));
jest.mock('@/lib/proxy-modes', () => ({
  preloadProxyModes: jest.fn(),
}));
jest.mock('@/lib/video-prefetch', () => ({
  PREFETCH_INTENT_DELAY_MS: 180,
  canUseHoverPrefetch: jest.fn(),
  canUseNetworkPrefetch: jest.fn(),
  warmupForPlayback: jest.fn(),
  warmupSearchForTitle: jest.fn(),
}));
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.mocked(canUseHoverPrefetch).mockReturnValue(true);
  jest.mocked(canUseNetworkPrefetch).mockReturnValue(true);
});
afterEach(() => jest.useRealTimers());

it('挂载不预热，悬停延迟后预热路由、播放器模块、代理模式和详情，离开取消', async () => {
  const { result } = renderHook(() =>
    usePlaybackIntentPrefetch({ source: 'a', id: '1' }),
  );
  expect(mockPrefetch).not.toHaveBeenCalled();
  expect(preloadPlayerModules).not.toHaveBeenCalled();
  expect(preloadProxyModes).not.toHaveBeenCalled();
  act(() => {
    result.current.onMouseEnter();
    jest.advanceTimersByTime(PREFETCH_INTENT_DELAY_MS - 1);
  });
  expect(warmupForPlayback).not.toHaveBeenCalled();
  expect(preloadPlayerModules).not.toHaveBeenCalled();
  act(() => {
    result.current.onMouseLeave();
    jest.advanceTimersByTime(1);
  });
  expect(warmupForPlayback).not.toHaveBeenCalled();
  expect(preloadPlayerModules).not.toHaveBeenCalled();
  await act(async () => {
    result.current.onFocus();
    jest.advanceTimersByTime(PREFETCH_INTENT_DELAY_MS);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(mockPrefetch).toHaveBeenCalledWith('/play');
  expect(warmupForPlayback).toHaveBeenCalledWith('a', '1');
  expect(preloadPlayerModules).toHaveBeenCalledTimes(1);
  expect(preloadProxyModes).toHaveBeenCalledTimes(1);
});
it('省流量时 hover 与 focus 都不预热', async () => {
  jest.mocked(canUseHoverPrefetch).mockReturnValue(false);
  jest.mocked(canUseNetworkPrefetch).mockReturnValue(false);
  const { result } = renderHook(() =>
    usePlaybackIntentPrefetch({ source: 'a', id: '1' }),
  );
  await act(async () => {
    result.current.onMouseEnter();
    result.current.onFocus();
    jest.advanceTimersByTime(PREFETCH_INTENT_DELAY_MS);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(mockPrefetch).not.toHaveBeenCalled();
  expect(preloadPlayerModules).not.toHaveBeenCalled();
  expect(preloadProxyModes).not.toHaveBeenCalled();
});
