import { act, renderHook } from '@testing-library/react';

const mockPrefetch = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ prefetch: mockPrefetch }),
}));

import { useIntentPrefetch } from './useIntentPrefetch';

describe('useIntentPrefetch', () => {
  beforeEach(() => {
    mockPrefetch.mockReset();
  });

  it('每次意图都调用预取，包括相同路由', () => {
    const { result } = renderHook(() => useIntentPrefetch());

    act(() => {
      result.current('/douban?type=movie');
      result.current('/douban?type=movie');
      result.current('/search');
    });

    expect(mockPrefetch).toHaveBeenCalledTimes(3);
    expect(mockPrefetch).toHaveBeenNthCalledWith(1, '/douban?type=movie');
    expect(mockPrefetch).toHaveBeenNthCalledWith(2, '/douban?type=movie');
    expect(mockPrefetch).toHaveBeenNthCalledWith(3, '/search');
  });

  it('空 href 跳过预取', () => {
    const { result } = renderHook(() => useIntentPrefetch());

    act(() => {
      result.current('');
      result.current('');
    });

    expect(mockPrefetch).not.toHaveBeenCalled();
  });
});
