import {
  clearAllPlayRecords,
  deduplicatePlayRecords,
  deletePlayRecord,
  deletePlayRecords,
  savePlayRecord,
} from '@/lib/db.client';
import type { PlayRecord } from '@/lib/types';

let mockUsername = 'tester';

jest.mock('@/lib/auth.client', () => ({
  AUTH_SESSION_LOST_EVENT: 'auth:lost',
  getAuthInfoFromBrowserCookie: () => ({ username: mockUsername }),
}));
jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
  dismissToast: jest.fn(),
}));

const originalFetch = global.fetch;
const record = {
  title: '作品',
  source_name: '源',
  index: 1,
  save_time: 1,
} as PlayRecord;
const ok = { ok: true, json: async () => ({}) };

function deferredResponse() {
  let resolve!: () => void;
  const response = new Promise((settle) => {
    resolve = () => settle(ok);
  });
  return { resolve, response };
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function deleteCalls(fetchMock: jest.Mock) {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === 'DELETE',
  );
}

beforeEach(() => {
  mockUsername = 'tester';
  localStorage.clear();
  window.dispatchEvent(new Event('auth:lost'));
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

describe('删除播放记录等待本标签页的进度保存', () => {
  it('同键保存在重试中时，删除等保存结束后再发出', async () => {
    jest.useFakeTimers();
    const retried = deferredResponse();
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockReturnValueOnce(retried.response)
      .mockResolvedValue(ok);
    global.fetch = fetchMock;

    const save = savePlayRecord('s', '1', record);
    const removal = deletePlayRecord('s', '1');
    await flush();
    jest.advanceTimersByTime(600);
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(deleteCalls(fetchMock)).toHaveLength(0);

    retried.resolve();
    await save;
    await removal;
    expect(deleteCalls(fetchMock)).toHaveLength(1);
    expect(fetchMock.mock.calls.at(-1)?.[1]).toMatchObject({
      method: 'DELETE',
    });
  });

  it('其他键的在途保存不阻塞批量删除', async () => {
    const pending = deferredResponse();
    const fetchMock = jest
      .fn()
      .mockReturnValueOnce(pending.response)
      .mockResolvedValue(ok);
    global.fetch = fetchMock;

    const save = savePlayRecord('s', '2', record);
    await deletePlayRecords(['s+1']);

    expect(deleteCalls(fetchMock)).toHaveLength(1);
    pending.resolve();
    await save;
  });

  it('清空全部等待所有键的在途保存', async () => {
    const first = deferredResponse();
    const second = deferredResponse();
    const fetchMock = jest
      .fn()
      .mockReturnValueOnce(first.response)
      .mockReturnValueOnce(second.response)
      .mockResolvedValue(ok);
    global.fetch = fetchMock;

    const saves = [
      savePlayRecord('s', '1', record),
      savePlayRecord('s', '2', record),
    ];
    const removal = clearAllPlayRecords();
    first.resolve();
    await flush();
    expect(deleteCalls(fetchMock)).toHaveLength(0);

    second.resolve();
    await Promise.all([...saves, removal]);
    expect(deleteCalls(fetchMock)).toHaveLength(1);
  });

  it('保存长时间未结束时，超时后照常删除', async () => {
    jest.useFakeTimers();
    const pending = deferredResponse();
    const fetchMock = jest
      .fn()
      .mockReturnValueOnce(pending.response)
      .mockResolvedValue(ok);
    global.fetch = fetchMock;

    const save = savePlayRecord('s', '1', record);
    const removal = deletePlayRecord('s', '1');
    await flush();
    jest.advanceTimersByTime(4999);
    await flush();
    expect(deleteCalls(fetchMock)).toHaveLength(0);

    jest.advanceTimersByTime(1);
    await removal;
    expect(deleteCalls(fetchMock)).toHaveLength(1);
    pending.resolve();
    await save;
  });
});

it('去重等待在途保存并在服务端写入完成后通知列表', async () => {
  const pending = deferredResponse();
  const fetchMock = jest
    .fn()
    .mockReturnValueOnce(pending.response)
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ deletedKeys: ['s+1'] }),
    });
  global.fetch = fetchMock;
  const save = savePlayRecord('s', '1', record);
  const listener = jest.fn();
  window.addEventListener('userLibraryUpdated', listener);
  try {
    const dedupe = deduplicatePlayRecords('s+2', 's+3');
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    pending.resolve();
    await save;
    await dedupe;
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/playrecords',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          action: 'deduplicate',
          keepKey: 's+2',
          preserveKey: 's+3',
        }),
      }),
    );
    expect(listener).toHaveBeenCalledTimes(2);
  } finally {
    window.removeEventListener('userLibraryUpdated', listener);
  }
});

it('去重请求失败不重试', async () => {
  const fetchMock = jest.fn().mockResolvedValue({ ok: false, status: 401 });
  global.fetch = fetchMock;
  await expect(deduplicatePlayRecords('s+2')).rejects.toThrow('401');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  ['save', () => savePlayRecord('s', '1', record)],
  ['delete', () => deletePlayRecord('s', '1')],
  ['batch', () => deletePlayRecords(['s+1', 's+2'])],
  ['clear', clearAllPlayRecords],
] as const)('%s 成功和失败都发出写入完成信号', async (_name, run) => {
  const listener = jest.fn();
  window.addEventListener('userLibraryUpdated', listener);
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ deletedKeys: ['s+2'] }),
    });
    await run();
    expect(listener).toHaveBeenCalledTimes(1);
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 400 });
    await expect(run()).rejects.toThrow();
    expect(listener).toHaveBeenCalledTimes(2);
  } finally {
    window.removeEventListener('userLibraryUpdated', listener);
    log.mockRestore();
  }
});

it('保存请求保持无缓存时的基线规范化并省略逐集数组', async () => {
  global.fetch = jest.fn().mockResolvedValue(ok);
  await savePlayRecord('s', '1', {
    ...record,
    total_episodes: 12,
    update_baseline_episodes: 3,
    update_message_read_episodes: 3,
    update_detected_at: 99,
    episode_key: 'n:1',
    episode_progress: [{ k: 'n:1', t: 20, d: 100, at: 1 }],
  });
  const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
  expect(body.key).toBe('s+1');
  expect(body.record).toMatchObject({
    episode_key: 'n:1',
    update_baseline_episodes: 12,
  });
  expect(body.record).not.toHaveProperty('episode_progress');
  expect(body.record).not.toHaveProperty('update_message_read_episodes');
  expect(body.record).not.toHaveProperty('update_detected_at');
});

it.each(['deleted', 'empty', 'failure', 'scope'] as const)(
  '去重结果 %s 仅实际删除且账号未变时通知列表与消息',
  async (outcome) => {
    const library = jest.fn();
    const messages = jest.fn();
    window.addEventListener('userLibraryUpdated', library);
    window.addEventListener('messagesUpdated', messages);
    global.fetch = jest.fn().mockResolvedValue({
      ok: outcome !== 'failure',
      status: 500,
      json: async () => {
        if (outcome === 'scope') mockUsername = 'other';
        return { deletedKeys: outcome === 'empty' ? [] : ['s+2'] };
      },
    });
    try {
      const request = deduplicatePlayRecords('s+1');
      if (outcome === 'failure') await expect(request).rejects.toThrow('500');
      else await request;
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(library).toHaveBeenCalledTimes(outcome === 'deleted' ? 1 : 0);
      expect(messages).toHaveBeenCalledTimes(outcome === 'deleted' ? 1 : 0);
    } finally {
      window.removeEventListener('userLibraryUpdated', library);
      window.removeEventListener('messagesUpdated', messages);
    }
  },
);
