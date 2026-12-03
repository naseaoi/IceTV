import { act, renderHook, waitFor } from '@testing-library/react';

import type { DoubanSubject } from '@/lib/douban-subject';

import { useDoubanSubject } from './useDoubanSubject';

const subject: DoubanSubject = {
  rate: 8.3,
  directors: ['导演'],
  actors: ['主演'],
  duration: '173分钟',
  region: '中国大陆',
  types: ['科幻'],
  episodesCount: null,
  shortComment: null,
};

function response(value: DoubanSubject | null) {
  return { ok: true, json: async () => ({ subject: value }) } as Response;
}

describe('useDoubanSubject', () => {
  const originalFetch = global.fetch;
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it.each([0, -1])('returns null without requesting invalid id %p', (id) => {
    const { result } = renderHook(() => useDoubanSubject(id));
    expect(result.current).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('starts loading and returns the subject', async () => {
    fetchMock.mockResolvedValue(response(subject));
    const { result } = renderHook(() => useDoubanSubject(35267208));
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toEqual(subject));
    expect(fetchMock).toHaveBeenCalledWith('/api/douban/subject?id=35267208');
  });

  it.each(['missing', 'http', 'network'])(
    'returns null for %s failure',
    async (failure) => {
      if (failure === 'network')
        fetchMock.mockRejectedValue(new Error('network'));
      else
        fetchMock.mockResolvedValue(
          failure === 'http' ? { ok: false } : response(null),
        );
      const { result } = renderHook(() => useDoubanSubject(1));
      await waitFor(() => expect(result.current).toBeNull());
    },
  );

  it('matches results by id and ignores a cancelled request completing late', async () => {
    let resolveFirst!: (value: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    fetchMock.mockResolvedValueOnce(response(subject));
    const { result, rerender } = renderHook(({ id }) => useDoubanSubject(id), {
      initialProps: { id: 1 },
    });
    rerender({ id: 2 });
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toEqual(subject));
    await act(async () => {
      resolveFirst(response({ ...subject, rate: 1 }));
    });
    expect(result.current).toEqual(subject);
    rerender({ id: 0 });
    expect(result.current).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns loading instead of metadata for a previous id', async () => {
    fetchMock.mockResolvedValueOnce(response(subject));
    fetchMock.mockImplementationOnce(() => new Promise(() => undefined));
    const { result, rerender } = renderHook(({ id }) => useDoubanSubject(id), {
      initialProps: { id: 1 },
    });
    await waitFor(() => expect(result.current).toEqual(subject));
    rerender({ id: 2 });
    expect(result.current).toBeUndefined();
  });
});
