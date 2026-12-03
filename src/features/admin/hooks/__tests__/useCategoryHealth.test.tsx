import { act, renderHook, waitFor } from '@testing-library/react';

import { useCategoryHealth } from '../useCategoryHealth';

const originalFetch = global.fetch;
const fetchMock = jest.fn();
function response(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => payload,
  } as unknown as Response;
}
const report = { days: 7, items: [{ query: 'a:1', level: 'poor', score: 30 }] };

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock;
});
afterEach(() => {
  global.fetch = originalFetch;
});

it('首次加载与配置变化读取报告', async () => {
  let resolve!: (value: Response) => void;
  fetchMock.mockReturnValueOnce(
    new Promise<Response>((done) => {
      resolve = done;
    }),
  );
  const { result, rerender } = renderHook(({ key }) => useCategoryHealth(key), {
    initialProps: { key: 1 },
  });
  expect(result.current.loading).toBe(true);
  await act(async () => {
    resolve(response(report));
  });
  expect(result.current.loading).toBe(false);
  expect(result.current.health.get('a:1')?.score).toBe(30);
  fetchMock.mockResolvedValueOnce(response({ ...report, items: [] }));
  rerender({ key: 2 });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(result.current.health.size).toBe(0);
});

it('业务错误可见，重试清除错误并刷新报告', async () => {
  fetchMock.mockResolvedValueOnce(response({ error: '运行状态暂不可用' }, 503));
  const { result } = renderHook(() => useCategoryHealth(1));
  await waitFor(() => expect(result.current.error).toBe('运行状态暂不可用'));
  expect(result.current.loading).toBe(false);
  fetchMock.mockResolvedValueOnce(response(report));
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.health.size).toBe(1));
  expect(result.current.error).toBe('');
});

it('网络异常与无效正文展示中文兜底，不伪装为空报告', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const { result } = renderHook(() => useCategoryHealth(1));
  await waitFor(() =>
    expect(result.current.error).toBe('网络连接失败，请检查网络后重试'),
  );
  fetchMock.mockResolvedValueOnce(response({}));
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toBe('读取分类运行状态失败');
});

it('配置变化取消旧请求，迟到响应不会覆盖新报告', async () => {
  let resolve!: (value: Response) => void;
  fetchMock.mockReturnValueOnce(
    new Promise<Response>((done) => {
      resolve = done;
    }),
  );
  const { result, rerender } = renderHook(({ key }) => useCategoryHealth(key), {
    initialProps: { key: 1 },
  });
  fetchMock.mockResolvedValueOnce(response({ ...report, items: [] }));
  rerender({ key: 2 });
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => {
    resolve(response(report));
  });
  expect(result.current.health.size).toBe(0);
});

it('同一分类检测防重，完成后刷新报告', async () => {
  fetchMock.mockResolvedValueOnce(response(report));
  const { result } = renderHook(() => useCategoryHealth(1));
  await waitFor(() => expect(result.current.loading).toBe(false));
  let resolve!: (value: Response) => void;
  fetchMock.mockReturnValueOnce(
    new Promise<Response>((done) => {
      resolve = done;
    }),
  );
  let check!: ReturnType<typeof result.current.check>;
  act(() => {
    check = result.current.check('a:1');
  });
  expect(result.current.checking.has('a:1')).toBe(true);
  await act(async () => {
    expect(await result.current.check('a:1')).toBeUndefined();
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1][1]).toMatchObject({
    method: 'POST',
    body: JSON.stringify({ query: 'a:1' }),
  });
  fetchMock.mockResolvedValueOnce(response(report));
  await act(async () => {
    resolve(
      response({ query: 'a:1', outcome: 'empty', itemCount: 0, latencyMs: 30 }),
    );
    expect(await check).toMatchObject({ outcome: 'empty' });
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.checking.size).toBe(0);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('检测请求失败也释放锁并刷新报告', async () => {
  fetchMock.mockResolvedValueOnce(response(report));
  const { result } = renderHook(() => useCategoryHealth(1));
  await waitFor(() => expect(result.current.loading).toBe(false));
  fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  fetchMock.mockResolvedValueOnce(response(report));
  await act(async () => {
    await expect(result.current.check('a:1')).rejects.toThrow();
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.checking.size).toBe(0);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('检测跨卸载保留在途锁，完成后刷新新实例', async () => {
  fetchMock.mockResolvedValueOnce(response(report));
  const first = renderHook(() => useCategoryHealth(1));
  await waitFor(() => expect(first.result.current.loading).toBe(false));
  let resolve!: (value: Response) => void;
  fetchMock.mockReturnValueOnce(
    new Promise<Response>((done) => {
      resolve = done;
    }),
  );
  let request!: ReturnType<typeof first.result.current.check>;
  act(() => {
    request = first.result.current.check('a:1');
  });
  first.unmount();
  fetchMock.mockResolvedValueOnce(response(report));
  const second = renderHook(() => useCategoryHealth(1));
  expect(second.result.current.checking.has('a:1')).toBe(true);
  await waitFor(() => expect(second.result.current.loading).toBe(false));
  await act(async () => {
    expect(await second.result.current.check('a:1')).toBeUndefined();
  });
  expect(
    fetchMock.mock.calls.filter(([, options]) => options.method === 'POST'),
  ).toHaveLength(1);
  fetchMock.mockResolvedValueOnce(
    response({
      ...report,
      items: [{ query: 'a:1', level: 'good', score: 90 }],
    }),
  );
  await act(async () => {
    resolve(
      response({ query: 'a:1', outcome: 'ok', itemCount: 12, latencyMs: 20 }),
    );
    await request;
  });
  await waitFor(() =>
    expect(second.result.current.health.get('a:1')?.score).toBe(90),
  );
  expect(second.result.current.checking.size).toBe(0);
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it('未启用时不请求，卸载时取消读取', async () => {
  const { rerender, unmount } = renderHook(
    ({ enabled }) => useCategoryHealth(1, enabled),
    { initialProps: { enabled: false } },
  );
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockReturnValueOnce(new Promise(() => undefined));
  rerender({ enabled: true });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  unmount();
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
});
