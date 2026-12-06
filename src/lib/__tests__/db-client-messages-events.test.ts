jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
  dismissToast: jest.fn(),
}));

jest.mock('@/lib/auth.client', () => ({
  AUTH_SESSION_LOST_EVENT: 'auth:session-lost',
  getAuthInfoFromBrowserCookie: () => ({ username: 'tester' }),
}));

const okResponse = () =>
  ({
    ok: true,
    status: 200,
    json: async () => ({}),
  }) as unknown as Response;

const errorResponse = () =>
  ({
    ok: false,
    status: 500,
    json: async () => ({}),
  }) as unknown as Response;

describe('messagesUpdated 派发点', () => {
  const listener = jest.fn();
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.resetModules();
    listener.mockReset();
    jest.clearAllMocks();
    localStorage.clear();
    fetchMock = jest.fn().mockResolvedValue(okResponse());
    global.fetch = fetchMock as unknown as typeof fetch;
    window.addEventListener('messagesUpdated', listener);
  });

  afterEach(() => {
    window.removeEventListener('messagesUpdated', listener);
    jest.restoreAllMocks();
  });

  it('删除播放记录后派发', async () => {
    const { deletePlayRecord } = await import('@/lib/db.client');

    await deletePlayRecord('src', '1');

    expect(listener).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/playrecords?key=src%2B1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('批量删除按 200 条分批请求和广播', async () => {
    const { deletePlayRecords } = await import('@/lib/db.client');
    const updated = jest.fn();
    window.addEventListener('userLibraryUpdated', updated);
    try {
      await deletePlayRecords([
        ...Array.from({ length: 401 }, (_, i) => `src+${i}`),
        'src+1',
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(
        fetchMock.mock.calls.map(
          ([, init]) => JSON.parse(init.body).keys.length,
        ),
      ).toEqual([200, 200, 1]);
      expect(updated).toHaveBeenCalledTimes(3);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('userLibraryUpdated', updated);
    }
  });

  it('空批量不发送请求或消息事件', async () => {
    const { deletePlayRecords } = await import('@/lib/db.client');
    await deletePlayRecords([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
  });

  it('后续批次失败时抛错并停止派发消息事件', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { deletePlayRecords } = await import('@/lib/db.client');
    fetchMock
      .mockResolvedValueOnce(okResponse())
      .mockResolvedValueOnce(errorResponse());
    await expect(
      deletePlayRecords(Array.from({ length: 401 }, (_, i) => `src+${i}`)),
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(listener).not.toHaveBeenCalled();
  });

  it('筛选分页返回服务端结果并携带筛选与游标', async () => {
    const { getPlayRecordPage } = await import('@/lib/db.client');
    const record = { title: '剧集', index: 1, total_episodes: 12 };
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        items: { 'src+2': record },
        total: 1,
        nextCursor: null,
      }),
    });
    const controller = new AbortController();
    const page = await getPlayRecordPage(2, '100|src+3', {
      filter: 'updated',
      signal: controller.signal,
    });
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
    const url = new URL(fetchMock.mock.calls[0][0], 'http://localhost');
    expect(url.searchParams.get('filter')).toBe('updated');
    expect(url.searchParams.get('cursor')).toBe('100|src+3');
    expect(page.items).toEqual({ 'src+2': record });
  });

  it('标记追更已读后派发', async () => {
    const { markPlayRecordUpdateRead } = await import('@/lib/db.client');

    await markPlayRecordUpdateRead('src', '1');

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('卡片已读广播单键状态', async () => {
    const { markPlayRecordUpdateRead } = await import('@/lib/db.client');
    const { cacheManager: currentCache } =
      await import('@/lib/db.client.cache');
    currentCache.clearUserCache();
    const record = {
      index: 1,
      total_episodes: 12,
      update_baseline_episodes: 12,
    };
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => record,
    });
    const updated = jest.fn();
    window.addEventListener('playRecordStatesUpdated', updated);
    try {
      await markPlayRecordUpdateRead('src', '1');
      expect(updated).toHaveBeenCalledTimes(1);
      expect(updated.mock.calls[0][0].detail).toEqual({ 'src+1': record });
    } finally {
      window.removeEventListener('playRecordStatesUpdated', updated);
    }
  });

  it('切换追更开关后派发', async () => {
    const { setPlayRecordTracking } = await import('@/lib/db.client');

    await setPlayRecordTracking('src', '1', false);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('清空播放记录后派发', async () => {
    const { clearAllPlayRecords } = await import('@/lib/db.client');

    await clearAllPlayRecords();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('清空播放记录失败时不派发', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchMock.mockResolvedValue(errorResponse());
    const { clearAllPlayRecords } = await import('@/lib/db.client');

    await expect(clearAllPlayRecords()).rejects.toThrow();

    expect(listener).not.toHaveBeenCalled();
  });

  it('删除播放记录失败只派发写入完成信号，不派发消息更新', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const playRecordsListener = jest.fn();
    window.addEventListener('userLibraryUpdated', playRecordsListener);
    fetchMock.mockResolvedValue(errorResponse());
    const { deletePlayRecord } = await import('@/lib/db.client');

    await expect(deletePlayRecord('src', '1')).rejects.toThrow();

    expect(playRecordsListener).toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();

    window.removeEventListener('userLibraryUpdated', playRecordsListener);
  });
});

describe('播放记录操作失败文案', () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it.each(['network', 'http'] as const)(
    '%s 失败按实际操作提示且不重复',
    async (failure) => {
      global.fetch =
        failure === 'network'
          ? jest.fn().mockRejectedValue(new TypeError('offline'))
          : jest.fn().mockResolvedValue(errorResponse());
      const {
        deletePlayRecord,
        deletePlayRecords,
        clearAllPlayRecords,
        setPlayRecordTracking,
        markPlayRecordUpdateRead,
      } = await import('@/lib/db.client');
      const { showToast } = await import('@/lib/toast');
      const operations = [
        {
          run: () => deletePlayRecord('src', '1'),
          message: '删除播放记录失败，请重试',
        },
        {
          run: () => deletePlayRecords(['src+1', 'src+2']),
          message: '删除播放记录失败，请重试',
        },
        {
          run: () => clearAllPlayRecords(),
          message: '删除播放记录失败，请重试',
        },
        {
          run: () => setPlayRecordTracking('src', '1', false),
          message: '追更设置保存失败，请重试',
        },
        {
          run: () => markPlayRecordUpdateRead('src', '1'),
          message: '标记已读失败，请重试',
        },
      ];
      for (const { run, message } of operations) {
        jest.mocked(showToast).mockClear();
        await expect(run()).rejects.toThrow();
        expect(showToast).toHaveBeenCalledTimes(1);
        expect(showToast).toHaveBeenCalledWith(message, 'error');
      }
    },
  );
});
