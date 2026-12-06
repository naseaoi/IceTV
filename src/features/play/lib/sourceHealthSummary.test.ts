import { act, renderHook, waitFor } from '@testing-library/react';

import {
  loadSourceHealthSummary,
  resetSourceHealthSummaryForTests,
  useSourceHealthSummary,
} from '@/features/play/lib/sourceHealthSummary';

const daily = [
  { date: '2026-11-25', status: 'ok' },
  { date: '2026-11-26', status: 'degraded' },
];

function mockResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

describe('sourceHealthSummary', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    resetSourceHealthSummaryForTests();
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });

  it('只保留结构有效的条目', async () => {
    fetchMock.mockResolvedValue(
      mockResponse({
        days: 7,
        items: {
          good: {
            tier: 'good',
            playAvailability: 0.96,
            smoothRate: 0.9,
            searchAvailability: 0.99,
            lastOkDate: '2026-11-26',
            daily,
          },
          badTier: { ...{ tier: 'insufficient' }, daily },
          badRate: {
            tier: 'poor',
            playAvailability: 2,
            smoothRate: null,
            searchAvailability: null,
            lastOkDate: null,
            daily,
          },
          badSmoothRate: {
            tier: 'poor',
            playAvailability: null,
            smoothRate: 1.5,
            searchAvailability: null,
            lastOkDate: null,
            daily,
          },
          badDaily: {
            tier: 'poor',
            playAvailability: null,
            smoothRate: null,
            searchAvailability: null,
            lastOkDate: null,
            daily: [{ date: '2026-11-26', status: 'unknown' }],
          },
        },
      }),
    );

    const summary = await loadSourceHealthSummary();

    expect(Object.keys(summary!)).toEqual(['good']);
    expect(summary!.good).toMatchObject({
      tier: 'good',
      smoothRate: 0.9,
      daily,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/source-health',
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it('成功结果在有效期内复用，失败结果不缓存', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({ error: 'x' }, false));
    expect(await loadSourceHealthSummary()).toBeNull();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        days: 7,
        items: {
          a: {
            tier: 'offline',
            playAvailability: null,
            smoothRate: null,
            searchAvailability: 0,
            lastOkDate: null,
            daily,
          },
        },
      }),
    );
    expect(Object.keys((await loadSourceHealthSummary())!)).toEqual(['a']);
    expect(Object.keys((await loadSourceHealthSummary())!)).toEqual(['a']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

it('首次加载失败可重试，成功空摘要进入已加载状态', async () => {
  resetSourceHealthSummaryForTests();
  const fetchMock = jest.fn().mockRejectedValueOnce(new Error('network'));
  global.fetch = fetchMock;
  const { result } = renderHook(() => useSourceHealthSummary(true));
  expect(result.current.status).toBe('loading');
  await waitFor(() => expect(result.current.status).toBe('error'));
  fetchMock.mockResolvedValueOnce(mockResponse({ items: {} }));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.status).toBe('ready'));
  expect(result.current.summary).toEqual({});
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('刷新失败沿用旧摘要而非显示错误或样本不足', async () => {
  resetSourceHealthSummaryForTests();
  const summary = {
    old: {
      tier: 'good',
      playAvailability: 1,
      smoothRate: 1,
      searchAvailability: 1,
      lastOkDate: null,
      daily,
    },
  };
  const fetchMock = jest
    .fn()
    .mockResolvedValueOnce(mockResponse({ items: summary }));
  global.fetch = fetchMock;
  await loadSourceHealthSummary();
  const clock = jest
    .spyOn(Date, 'now')
    .mockReturnValue(Date.now() + 5 * 60_000 + 1);
  fetchMock.mockRejectedValueOnce(new Error('network'));
  const { result } = renderHook(() => useSourceHealthSummary(true));
  await act(async () => {
    await loadSourceHealthSummary();
  });
  expect(result.current.status).toBe('ready');
  expect(result.current.summary).toEqual(summary);
  clock.mockRestore();
});
