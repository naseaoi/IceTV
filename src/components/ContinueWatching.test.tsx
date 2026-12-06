import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import ContinueWatching from '@/components/ContinueWatching';
import { getPlayRecordPage, subscribeToDataUpdates } from '@/lib/db.client';
import { writeContinueWatchingCount } from '@/lib/local-preferences';
import type { PlayRecord, PlayRecordPage } from '@/lib/types';

const mockAuth = { username: 'tester' };
jest.mock('@/lib/auth.client', () => ({
  getAuthInfoFromBrowserCookie: () => ({ username: mockAuth.username }),
}));
jest.mock('@/lib/db.client', () => ({
  getPlayRecordPage: jest.fn(),
  subscribeToDataUpdates: jest.fn(),
}));
jest.mock('@/lib/local-preferences', () => ({
  readContinueWatchingCount: () => 0,
  writeContinueWatchingCount: jest.fn(),
}));
jest.mock('@/components/ContinueCard', () => ({
  __esModule: true,
  default: ({ title, onDelete }: { title: string; onDelete: () => void }) => (
    <div>
      {title}
      <button onClick={onDelete}>删除 {title}</button>
    </div>
  ),
}));
jest.mock('@/components/ScrollableRow', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
const mockPage = jest.mocked(getPlayRecordPage);
const mockSubscribe = jest.mocked(subscribeToDataUpdates);
const updated: PlayRecord = {
  title: '作品',
  source_name: '源站',
  cover: '',
  year: '2026',
  index: 5,
  total_episodes: 9,
  update_baseline_episodes: 8,
  play_time: 120,
  total_time: 1800,
  save_time: 300,
};
const records: Record<string, PlayRecord> = { 's+1': updated };
const listeners = new Map<
  string,
  Set<(data: Record<string, PlayRecord>) => void>
>();

function emit(event: string, data = records) {
  act(() => {
    listeners.get(event)?.forEach((listener) => listener(data));
  });
}

async function flushCount() {
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  // 上一用例留下的展示记忆随写入事件作废，再清空订阅表
  window.dispatchEvent(new Event('userLibraryUpdated'));
  listeners.clear();
  mockAuth.username = 'tester';
  mockPage.mockResolvedValue({ items: records, total: 1, nextCursor: null });
  mockSubscribe.mockImplementation((event, callback) => {
    const callbacks = listeners.get(event) ?? new Set();
    callbacks.add(callback);
    listeners.set(event, callbacks);
    return () => {
      callbacks.delete(callback);
    };
  });
});
afterEach(() => {
  jest.useRealTimers();
});

it('首次读取失败显示错误和更多入口，重试成功显示卡片', async () => {
  const consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {});
  mockPage.mockRejectedValueOnce(new Error('读取失败'));
  const { container } = render(<ContinueWatching initialSkeletonCount={1} />);
  const skeletonClass = container.querySelector(
    '[data-continue-skeleton]',
  )?.className;
  await act(async () => {});

  expect(screen.getByRole('alert')).toHaveTextContent('加载失败');
  expect(screen.getByRole('link', { name: '更多' })).toHaveAttribute(
    'href',
    '/continue-watching',
  );
  expect(container.querySelector('[data-continue-skeleton]')).toHaveClass(
    skeletonClass!,
  );
  expect(writeContinueWatchingCount).not.toHaveBeenCalled();

  const pending = deferList();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(screen.getByRole('button', { name: '重试' })).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveAttribute('aria-busy', 'true');
  await act(async () =>
    pending.resolve({ items: records, total: 1, nextCursor: null }),
  );
  expect(screen.getByText('作品')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(writeContinueWatchingCount).toHaveBeenLastCalledWith(1);
  consoleError.mockRestore();
});

it('首次失败不写零计数或展示记忆，重试确认空结果后隐藏', async () => {
  const consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {});
  mockPage.mockRejectedValueOnce(new Error('读取失败'));
  const { unmount } = render(<ContinueWatching />);
  await act(async () => {});
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(writeContinueWatchingCount).not.toHaveBeenCalledWith(0);
  unmount();

  mockPage.mockRejectedValueOnce(new Error('再次读取失败'));
  render(<ContinueWatching />);
  await act(async () => {});
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(writeContinueWatchingCount).not.toHaveBeenCalled();
  mockPage.mockResolvedValueOnce({ items: {}, total: 0, nextCursor: null });
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: '重试' })),
  );
  expect(screen.queryByText('继续观看')).not.toBeInTheDocument();
  expect(writeContinueWatchingCount).toHaveBeenLastCalledWith(0);
  consoleError.mockRestore();
});

it.each(['种子', '展示记忆'])('已有%s时刷新失败保留卡片', async (source) => {
  const consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {});
  if (source === '展示记忆') {
    const { unmount } = render(
      <ContinueWatching initialRecords={records} refreshOnMount={false} />,
    );
    unmount();
  }
  mockPage.mockRejectedValue(new Error('刷新失败'));
  render(
    <ContinueWatching initialRecords={source === '种子' ? records : null} />,
  );
  await flushCount();
  expect(screen.getByText('作品')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: '重试' }),
  ).not.toBeInTheDocument();
  expect(writeContinueWatchingCount).not.toHaveBeenCalledWith(0);
  consoleError.mockRestore();
});

it('未登录时隐藏区块并跳过请求', () => {
  mockAuth.username = '';
  render(<ContinueWatching initialSkeletonCount={1} />);
  expect(screen.queryByText('继续观看')).not.toBeInTheDocument();
  expect(mockPage).not.toHaveBeenCalled();
});

it('刚查询的服务端种子省去重复请求，后续状态事件仍更新计数', async () => {
  render(
    <ContinueWatching
      initialRecords={records}
      initialUpdateCount={1}
      initialFetchedAt={Date.now()}
    />,
  );
  await flushCount();
  expect(mockPage).not.toHaveBeenCalled();
  emit('playRecordStatesUpdated');
  await flushCount();
  expect(mockPage).toHaveBeenCalledTimes(1);
});

it('预取或后退恢复的旧种子重新查询记录与计数', async () => {
  render(
    <ContinueWatching
      initialRecords={records}
      initialUpdateCount={1}
      initialFetchedAt={Date.now() - 60_000}
    />,
  );
  await flushCount();
  expect(mockPage).toHaveBeenCalledTimes(2);
});

it('服务端种子保留首页更新数，不采用已清零的消息摘要', () => {
  render(
    <ContinueWatching
      initialRecords={records}
      initialUpdateCount={1}
      refreshOnMount={false}
    />,
  );
  expect(screen.getByRole('link', { name: '1 部有更新' })).toHaveAttribute(
    'href',
    '/continue-watching?filter=updated',
  );
  expect(mockPage).not.toHaveBeenCalled();
});

it('按筛选总数计数并合并重复状态事件', async () => {
  let total = 3;
  mockPage.mockImplementation(async (_limit, _cursor, options) => ({
    items: records,
    total: options?.filter === 'updated' ? total : 10,
    nextCursor: null,
  }));
  render(<ContinueWatching initialRecords={records} initialUpdateCount={3} />);
  await flushCount();
  expect(screen.getByRole('link', { name: '3 部有更新' })).toBeInTheDocument();
  mockPage.mockClear();

  emit('playRecordStatesUpdated', {
    's+1': { ...updated, update_message_read_episodes: 9 },
  });
  emit('playRecordStatesUpdated');
  await flushCount();
  expect(mockPage).toHaveBeenCalledTimes(1);
  expect(mockPage).toHaveBeenCalledWith(1, null, {
    filter: 'updated',
    signal: expect.any(AbortSignal),
  });
  expect(screen.getByRole('link', { name: '3 部有更新' })).toBeInTheDocument();

  total = 2;
  emit('playRecordStatesUpdated', {
    's+1': { ...updated, update_baseline_episodes: 9 },
  });
  await flushCount();
  expect(screen.getByRole('link', { name: '2 部有更新' })).toBeInTheDocument();
  mockPage.mockClear();
  act(() => {
    window.dispatchEvent(new CustomEvent('messagesUpdated'));
  });
  await flushCount();
  expect(mockPage).not.toHaveBeenCalled();
});

it('新状态使在途计数作废，卸载取消在途请求和事件订阅', async () => {
  const pending: {
    signal: AbortSignal;
    resolve: (page: PlayRecordPage) => void;
  }[] = [];
  mockPage.mockImplementation((_limit, _cursor, options) => {
    if (!options?.filter)
      return Promise.resolve({ items: records, total: 1, nextCursor: null });
    return new Promise((resolve) => {
      pending.push({ signal: options.signal!, resolve });
    });
  });
  const { unmount } = render(
    <ContinueWatching initialRecords={records} initialUpdateCount={1} />,
  );
  await flushCount();
  emit('playRecordStatesUpdated');
  expect(pending[0].signal.aborted).toBe(true);
  await act(async () => {
    pending[0].resolve({ items: {}, total: 99, nextCursor: null });
  });
  expect(screen.getByRole('link', { name: '1 部有更新' })).toBeInTheDocument();
  await flushCount();
  unmount();
  expect(pending[1].signal.aborted).toBe(true);
  // 展示记忆的订阅在卸载后保留，写入事件使其作废并退订，剩下的只可能是组件泄漏的订阅
  window.dispatchEvent(new Event('userLibraryUpdated'));
  expect(
    [...listeners.values()].every((callbacks) => callbacks.size === 0),
  ).toBe(true);
});

it('卸载清除尚未执行的计数防抖任务', async () => {
  const { unmount } = render(
    <ContinueWatching initialRecords={records} initialUpdateCount={1} />,
  );
  unmount();
  await flushCount();
  expect(
    mockPage.mock.calls.filter(
      ([, , options]) => options?.filter === 'updated',
    ),
  ).toHaveLength(0);
});

it('首页路由回退没有种子时直接渲染上次展示的记录与更新数', () => {
  const { unmount } = render(
    <ContinueWatching
      initialRecords={records}
      initialUpdateCount={1}
      initialFetchedAt={Date.now()}
    />,
  );
  unmount();

  render(<ContinueWatching initialSkeletonCount={3} refreshOnMount={false} />);
  expect(screen.getByText('作品')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '1 部有更新' })).toBeInTheDocument();
});

it.each([
  [
    '播放记录写入后',
    () => window.dispatchEvent(new Event('userLibraryUpdated')),
  ],
  [
    '换了账号',
    () => {
      mockAuth.username = 'other';
    },
  ],
])('%s不再沿用上次展示的记录', (_, change) => {
  const { unmount } = render(
    <ContinueWatching
      initialRecords={records}
      initialUpdateCount={1}
      initialFetchedAt={Date.now()}
    />,
  );
  unmount();
  change();

  render(<ContinueWatching initialSkeletonCount={3} refreshOnMount={false} />);
  expect(screen.queryByText('作品')).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: '更多' })).toBeInTheDocument();
});

function deferList() {
  let resolve!: (page: PlayRecordPage) => void;
  const promise = new Promise<PlayRecordPage>((res) => {
    resolve = res;
  });
  mockPage.mockImplementation((_limit, _cursor, options) =>
    options?.filter === 'updated'
      ? Promise.resolve({ items: {}, total: 1, nextCursor: null })
      : promise,
  );
  return {
    resolve,
    signal: () =>
      mockPage.mock.calls.find(([, , options]) => !options?.filter)?.[2]
        ?.signal,
  };
}

it('挂载 GET 晚到时保留本地删除，并同步展示记忆和计数', async () => {
  const pending = deferList();
  const both = { ...records, 's+2': { ...updated, title: '保留作品' } };
  const { unmount, rerender } = render(
    <ContinueWatching initialRecords={both} initialUpdateCount={2} />,
  );
  fireEvent.click(screen.getByRole('button', { name: '删除 作品' }));
  await act(async () =>
    pending.resolve({ items: both, total: 2, nextCursor: null }),
  );
  await flushCount();
  expect(screen.queryByText('作品')).not.toBeInTheDocument();
  expect(screen.getByText('保留作品')).toBeInTheDocument();
  expect(writeContinueWatchingCount).toHaveBeenLastCalledWith(1);
  expect(screen.getByRole('link', { name: '1 部有更新' })).toBeInTheDocument();

  rerender(
    <ContinueWatching
      initialRecords={{ ...both }}
      initialUpdateCount={1}
      initialFetchedAt={Date.now()}
    />,
  );
  expect(screen.queryByText('作品')).not.toBeInTheDocument();
  unmount();
  render(<ContinueWatching refreshOnMount={false} />);
  expect(screen.queryByText('作品')).not.toBeInTheDocument();
  expect(screen.getByText('保留作品')).toBeInTheDocument();
});

it('依赖变化取消旧列表请求，迟到结果不能覆盖新的服务端种子', async () => {
  const pending = deferList();
  const { rerender } = render(
    <ContinueWatching initialRecords={records} initialUpdateCount={1} />,
  );
  const signal = pending.signal();
  rerender(
    <ContinueWatching
      initialRecords={{ 's+2': { ...updated, title: '新种子' } }}
      initialUpdateCount={1}
      initialFetchedAt={Date.now()}
    />,
  );
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    pending.resolve({ items: records, total: 1, nextCursor: null }),
  );
  expect(screen.queryByText('作品')).not.toBeInTheDocument();
  expect(screen.getByText('新种子')).toBeInTheDocument();
});

it('卸载取消列表请求，迟到结果不更新计数或展示记忆', async () => {
  const pending = deferList();
  const { unmount } = render(<ContinueWatching />);
  const signal = pending.signal();
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    pending.resolve({ items: records, total: 1, nextCursor: null }),
  );
  expect(writeContinueWatchingCount).not.toHaveBeenCalled();
  render(<ContinueWatching refreshOnMount={false} />);
  expect(screen.queryByText('作品')).not.toBeInTheDocument();
});

it('删除成功后只重新读取更新计数，不重新加载列表', async () => {
  render(
    <ContinueWatching
      initialRecords={{ ...records, 's+2': { ...updated, title: '保留作品' } }}
      initialUpdateCount={2}
      initialFetchedAt={Date.now()}
    />,
  );
  mockPage.mockResolvedValueOnce({ items: {}, total: 1, nextCursor: null });
  fireEvent.click(screen.getByRole('button', { name: '删除 作品' }));
  await flushCount();
  expect(screen.queryByText('作品')).not.toBeInTheDocument();
  expect(screen.getByText('保留作品')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '1 部有更新' })).toBeInTheDocument();
  expect(mockPage).toHaveBeenCalledTimes(1);
  expect(mockPage).toHaveBeenCalledWith(1, null, {
    filter: 'updated',
    signal: expect.any(AbortSignal),
  });
});
