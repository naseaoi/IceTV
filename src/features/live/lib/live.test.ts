/** @jest-environment node */

import { gzipSync } from 'node:zlib';

import {
  deleteCachedLiveChannels,
  getCachedLiveChannels,
  parseEpgXmlForChannels,
  parseLivePlaylist,
  refreshLiveChannels,
  refreshLiveChannelSources,
} from '@/features/live/lib/live';
import { getConfigForRead, saveConfig } from '@/lib/config';
import { db } from '@/lib/db';
import * as urlGuard from '@/lib/url-guard';
import {
  clearUrlGuardDnsCacheForTests,
  resetUrlGuardDnsLookupForTests,
  setUrlGuardDnsLookupForTests,
  UrlValidationError,
} from '@/lib/url-guard';

jest.mock('@/lib/url-guard', () => {
  const actual = jest.requireActual('@/lib/url-guard');
  return { ...actual, fetchWithUrlGuard: jest.fn(actual.fetchWithUrlGuard) };
});

jest.mock('@/lib/http-proxy-json', () => ({
  getProxyUrlForTarget: () => undefined,
  fetchStreamThroughProxy: jest.fn(),
  fetchTextThroughProxy: jest.fn(),
}));

jest.mock('@/lib/db', () => ({
  db: { setLiveSourceChannelCount: jest.fn().mockResolvedValue(undefined) },
}));

jest.mock('@/lib/config', () => ({
  getConfig: jest.fn(),
  getConfigForRead: jest.fn(),
  saveConfig: jest.fn(),
}));

describe('refreshLiveChannels', () => {
  const originalFetch = global.fetch;
  const originalLiveRefreshConcurrency = process.env.LIVE_REFRESH_CONCURRENCY;
  const mockedGetConfigForRead = getConfigForRead as jest.MockedFunction<
    typeof getConfigForRead
  >;
  const cacheKeys = [
    'blocked-local',
    'large-playlist',
    'stale-source',
    'atomic-source',
    'epg-stream',
    'epg-yield',
    'limited-1',
    'limited-2',
    'limited-3',
  ];

  beforeEach(() => {
    clearUrlGuardDnsCacheForTests();
    setUrlGuardDnsLookupForTests((async (
      _hostname: string,
      options?: unknown,
    ) => {
      if (options && typeof options === 'object' && 'all' in options) {
        return [{ address: '93.184.216.34', family: 4 }];
      }

      return { address: '93.184.216.34', family: 4 };
    }) as unknown as Parameters<typeof setUrlGuardDnsLookupForTests>[0]);
    global.fetch = jest.fn();
    delete process.env.LIVE_REFRESH_CONCURRENCY;
    mockedGetConfigForRead.mockReset();
  });

  afterEach(() => {
    for (const key of cacheKeys) {
      deleteCachedLiveChannels(key);
    }
    global.fetch = originalFetch;
    resetUrlGuardDnsLookupForTests();
    clearUrlGuardDnsCacheForTests();
    jest.restoreAllMocks();
  });

  afterAll(() => {
    if (originalLiveRefreshConcurrency === undefined) {
      delete process.env.LIVE_REFRESH_CONCURRENCY;
    } else {
      process.env.LIVE_REFRESH_CONCURRENCY = originalLiveRefreshConcurrency;
    }
  });

  it('直播订阅与节目单回源关闭代理池', async () => {
    const guardedFetch = jest.mocked(urlGuard.fetchWithUrlGuard).mockClear();
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(
        createTextResponse('CCTV5,https://example.com/live.m3u8'),
      )
      .mockResolvedValueOnce(createTextResponse('<tv></tv>'));
    await refreshLiveChannels({
      key: 'epg-stream',
      name: 'EPG',
      from: 'custom',
      url: 'https://example.com/live.m3u',
      epg: 'https://example.com/epg.xml',
    });
    expect(guardedFetch).toHaveBeenCalledTimes(2);
    for (const url of [
      'https://example.com/live.m3u',
      'https://example.com/epg.xml',
    ]) {
      expect(guardedFetch).toHaveBeenCalledWith(
        url,
        expect.objectContaining({ useProxyPool: false }),
      );
    }
  });

  it('清理缓存后丢弃迟到刷新且保留新一轮在途请求', async () => {
    const source = {
      key: 'atomic-source',
      name: 'Atomic',
      url: 'https://example.com/live.m3u',
      from: 'custom' as const,
    };
    const pendingReads: Array<() => void> = [];
    (global.fetch as jest.Mock).mockImplementation(() =>
      Promise.resolve(
        createDeferredTextResponse(
          '频道,https://example.com/live.m3u8',
          (release) => pendingReads.push(release),
        ),
      ),
    );
    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [],
    } as unknown as Awaited<ReturnType<typeof getConfigForRead>>);
    const oldRefresh = refreshLiveChannels(source);
    await waitForCondition(() => pendingReads.length === 1);
    deleteCachedLiveChannels(source.key);
    const newRefresh = refreshLiveChannels(source);
    await waitForCondition(() => pendingReads.length === 2);
    pendingReads[0]();
    await oldRefresh;
    expect(await getCachedLiveChannels(source.key)).toBeNull();
    const coalesced = refreshLiveChannels(source);
    await flushAsyncWork();
    expect(global.fetch).toHaveBeenCalledTimes(2);
    pendingReads[1]();
    await Promise.all([newRefresh, coalesced]);
    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [source],
    } as Awaited<ReturnType<typeof getConfigForRead>>);
    expect((await getCachedLiveChannels(source.key))?.channelNumber).toBe(1);
    deleteCachedLiveChannels(source.key);
    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [],
    } as unknown as Awaited<ReturnType<typeof getConfigForRead>>);
    expect(await getCachedLiveChannels(source.key)).toBeNull();
  });

  it.each(['playlist', 'epg'])('上游 %s 错误时取消正文', async (kind) => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    const failure = { ok: false, status: 503, body: { cancel } };
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    if (kind === 'epg') {
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        createTextResponse('频道,https://example.com/a.m3u8'),
      );
    }
    (global.fetch as jest.Mock).mockResolvedValue(failure);
    const refresh = refreshLiveChannels({
      key: 'epg-stream',
      name: 'EPG',
      from: 'custom',
      url: 'https://example.com/live.m3u',
      epg: kind === 'epg' ? 'https://example.com/epg.xml' : '',
    });
    if (kind === 'epg') await refresh;
    else await expect(refresh).rejects.toThrow('直播源请求失败');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    'playlist-limit',
    'epg-first-limit',
    'epg-later-limit',
    'epg-gzip-error',
    'epg-read-error',
  ])('%s 取消上游并释放 reader', async (kind) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const reader = {
      read: jest.fn(),
      cancel: jest.fn().mockResolvedValue(undefined),
      releaseLock: jest.fn(),
    };
    const isPlaylist = kind === 'playlist-limit';
    if (isPlaylist) {
      reader.read.mockResolvedValueOnce({
        done: false,
        value: Buffer.alloc(5 * 1024 * 1024 + 1),
      });
    } else if (kind === 'epg-first-limit') {
      reader.read.mockResolvedValueOnce({
        done: false,
        value: Buffer.alloc(50 * 1024 * 1024 + 1),
      });
    } else if (kind === 'epg-later-limit') {
      const chunk = Buffer.alloc(26 * 1024 * 1024);
      reader.read.mockResolvedValue({ done: false, value: chunk });
    } else if (kind === 'epg-read-error') {
      reader.read.mockRejectedValueOnce(new Error('read failed'));
    } else {
      reader.read.mockResolvedValueOnce({
        done: false,
        value: Buffer.from([0x1f, 0x8b, 0, 0]),
      });
      let finishPendingRead: (() => void) | undefined;
      reader.read.mockImplementation(
        () =>
          new Promise((resolve) => {
            finishPendingRead = () => resolve({ done: true });
          }),
      );
      reader.cancel.mockImplementation(async () => finishPendingRead?.());
    }
    if (!isPlaylist) {
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        createTextResponse('频道,https://example.com/a.m3u8'),
      );
    }
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      headers: { get: () => null },
      body: { getReader: () => reader },
    });
    const refresh = refreshLiveChannels({
      key: 'epg-stream',
      name: 'EPG',
      from: 'custom',
      url: 'https://example.com/live.m3u',
      epg: isPlaylist ? '' : 'https://example.com/epg.xml',
    });
    if (isPlaylist) await expect(refresh).rejects.toThrow('直播源文件过大');
    else await expect(refresh).resolves.toBe(1);
    expect(reader.cancel).toHaveBeenCalledTimes(1);
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it('拒绝内网直播源地址', async () => {
    await expect(
      refreshLiveChannels({
        key: 'blocked-local',
        name: 'Blocked',
        url: 'http://127.0.0.1/live.m3u',
        from: 'custom',
      }),
    ).rejects.toThrow('Blocked destination');

    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('拒绝超大直播源响应', async () => {
    const body = 'x'.repeat(5 * 1024 * 1024 + 1);
    (global.fetch as jest.Mock).mockResolvedValue(createTextResponse(body));

    await expect(
      refreshLiveChannels({
        key: 'large-playlist',
        name: 'Large',
        url: 'https://example.com/live.m3u',
        from: 'custom',
      }),
    ).rejects.toThrow('直播源文件过大');
  });

  it('缓存过期时先返回旧频道并在刷新失败后保留缓存', async () => {
    let currentTime = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => currentTime);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const source = {
      key: 'stale-source',
      name: 'Stale',
      url: 'https://example.com/stale.m3u',
      from: 'custom' as const,
    };
    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [source],
    } as Awaited<ReturnType<typeof getConfigForRead>>);
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(
        createTextResponse(
          '#EXTM3U\n#EXTINF:-1,旧频道\nhttps://example.com/old.m3u8',
        ),
      )
      .mockRejectedValueOnce(new UrlValidationError('refresh failed'));

    await refreshLiveChannels(source);
    currentTime += 30 * 60 * 1000 + 1;

    const stale = await getCachedLiveChannels(source.key);
    await flushAsyncWork();
    currentTime = 1_000;
    const preserved = await getCachedLiveChannels(source.key);

    expect(stale?.channels.map((channel) => channel.name)).toEqual(['旧频道']);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(preserved).toBe(stale);
  });

  it('后台刷新成功后原子替换过期缓存', async () => {
    let currentTime = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => currentTime);
    const source = {
      key: 'atomic-source',
      name: 'Atomic',
      url: 'https://example.com/atomic.m3u',
      from: 'custom' as const,
    };
    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [source],
    } as Awaited<ReturnType<typeof getConfigForRead>>);
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(
        createTextResponse(
          '#EXTM3U\n#EXTINF:-1,旧频道\nhttps://example.com/old.m3u8',
        ),
      )
      .mockResolvedValueOnce(
        createTextResponse(
          [
            '#EXTM3U',
            '#EXTINF:-1,新频道一',
            'https://example.com/new-1.m3u8',
            '#EXTINF:-1,新频道二',
            'https://example.com/new-2.m3u8',
          ].join('\n'),
        ),
      );

    await refreshLiveChannels(source);
    currentTime += 30 * 60 * 1000 + 1;

    const stale = await getCachedLiveChannels(source.key);
    await flushAsyncWork();
    const fresh = await getCachedLiveChannels(source.key);

    expect(stale?.channels.map((channel) => channel.name)).toEqual(['旧频道']);
    expect(fresh?.channels.map((channel) => channel.name)).toEqual([
      '新频道一',
      '新频道二',
    ]);
  });

  it.each([
    { url: 'https://example.com/new.m3u' },
    { ua: 'NewPlayer/2' },
    { epg: 'https://example.com/new.xml' },
  ])('源配置变化后不复用新鲜缓存 %o', async (change) => {
    const source = {
      key: 'atomic-source',
      name: 'Atomic',
      url: 'https://example.com/old.m3u',
      from: 'custom' as const,
    };
    (global.fetch as jest.Mock).mockImplementation(async (url: string) =>
      createTextResponse(
        url.endsWith('.xml')
          ? '<tv></tv>'
          : '频道,https://example.com/live.m3u8',
      ),
    );
    await refreshLiveChannels(source);
    const changed = { ...source, ...change };
    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [changed],
    } as Awaited<ReturnType<typeof getConfigForRead>>);
    const results = await Promise.all([
      getCachedLiveChannels(source.key),
      getCachedLiveChannels(source.key),
    ]);
    expect(results[0]).toBe(results[1]);
    if ('epg' in change) {
      await getCachedLiveChannels(source.key, { includeEpg: true });
    }
    expect(global.fetch).toHaveBeenCalledTimes('epg' in change ? 3 : 2);
    expect(db.setLiveSourceChannelCount).toHaveBeenCalledWith(changed, 1);
  });

  it('最长保留两小时后拒绝持续失败的旧缓存', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000);
    const source = {
      key: 'stale-source',
      name: 'Stale',
      url: 'https://example.com/stale.m3u',
      from: 'custom' as const,
    };
    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [source],
    } as Awaited<ReturnType<typeof getConfigForRead>>);
    (global.fetch as jest.Mock).mockResolvedValueOnce(
      createTextResponse('频道,https://example.com/a.m3u8'),
    );
    await refreshLiveChannels(source);
    clock.mockReturnValue(1000 + 2 * 60 * 60 * 1000);
    (global.fetch as jest.Mock).mockRejectedValue(
      new UrlValidationError('origin failed'),
    );
    await expect(getCachedLiveChannels(source.key)).rejects.toThrow(
      'origin failed',
    );
  });

  it.each(['removed', 'disabled', 'closed'])(
    '缓存命中前检查当前直播配置 %s',
    async (state) => {
      const source = {
        key: 'atomic-source',
        name: 'Atomic',
        url: 'https://example.com/live.m3u',
        from: 'custom' as const,
      };
      (global.fetch as jest.Mock).mockResolvedValue(
        createTextResponse('频道,https://example.com/a.m3u8'),
      );
      await refreshLiveChannels(source);
      mockedGetConfigForRead.mockResolvedValue({
        SiteConfig: { EnableLiveEntry: state !== 'closed' },
        LiveConfig:
          state === 'removed'
            ? []
            : [{ ...source, disabled: state === 'disabled' }],
      } as Awaited<ReturnType<typeof getConfigForRead>>);
      await expect(getCachedLiveChannels(source.key)).resolves.toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('批量刷新最多同时处理两个直播源', async () => {
    const pendingReads: Array<() => void> = [];
    (global.fetch as jest.Mock).mockImplementation(() =>
      Promise.resolve(
        createDeferredTextResponse(
          '#EXTM3U\n#EXTINF:-1,频道\nhttps://example.com/live.m3u8',
          (release) => pendingReads.push(release),
        ),
      ),
    );
    const sources: Parameters<typeof refreshLiveChannelSources>[0] = [
      'limited-1',
      'limited-2',
      'limited-3',
    ].map((key) => ({
      key,
      name: key,
      url: `https://example.com/${key}.m3u`,
      from: 'custom' as const,
    }));

    const refreshPromise = refreshLiveChannelSources(sources);
    await waitForCondition(() => pendingReads.length === 2);
    expect(global.fetch).toHaveBeenCalledTimes(2);

    pendingReads.shift()?.();
    await waitForCondition(() => pendingReads.length === 2);
    expect(global.fetch).toHaveBeenCalledTimes(3);

    pendingReads.splice(0).forEach((release) => release());
    await refreshPromise;
    expect(sources.map((source) => source.channelNumber)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    for (const source of sources)
      expect(db.setLiveSourceChannelCount).toHaveBeenCalledWith(source, 1);
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('直播频道缓存未命中时不等待节目单正文', async () => {
    const source = {
      key: 'epg-stream',
      name: 'EPG',
      url: 'https://example.com/live.m3u',
      epg: 'https://example.com/epg.xml',
      from: 'custom' as const,
    };
    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [source],
    } as Awaited<ReturnType<typeof getConfigForRead>>);
    let releaseEpg: (() => void) | undefined;
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(
        createTextResponse('频道,https://example.com/live.m3u8'),
      )
      .mockResolvedValueOnce(
        createDeferredTextResponse('<tv></tv>', (release) => {
          releaseEpg = release;
        }),
      );
    const settled = jest.fn();
    const channels = getCachedLiveChannels(source.key).then((data) => {
      settled(data?.channelNumber);
      return data;
    });
    try {
      await waitForCondition(() => releaseEpg !== undefined);
      expect(releaseEpg).toBeDefined();
      expect(settled).toHaveBeenCalledWith(1);
      const epgSettled = jest.fn();
      const withEpg = getCachedLiveChannels(source.key, {
        includeEpg: true,
      }).then(epgSettled);
      await flushAsyncWork();
      expect(epgSettled).not.toHaveBeenCalled();
      releaseEpg?.();
      await withEpg;
      expect(epgSettled).toHaveBeenCalledWith(
        expect.objectContaining({ channelNumber: 1, epgs: {} }),
      );
      expect(global.fetch).toHaveBeenCalledTimes(2);
    } finally {
      releaseEpg?.();
      await channels;
      await flushAsyncWork();
    }
  });

  it('节目单刷新失败时保留旧值但不延长其有效期', async () => {
    const now = Date.UTC(2026, 6, 24, 12);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const source = {
      key: 'epg-stream',
      name: 'EPG',
      url: 'https://example.com/live.m3u',
      epg: 'https://example.com/epg.xml',
      from: 'custom' as const,
    };
    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [source],
    } as Awaited<ReturnType<typeof getConfigForRead>>);
    let epgAvailable = true;
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url === source.url)
        return createTextResponse(
          '#EXTM3U\n#EXTINF:-1 tvg-id="cctv1",CCTV1\nhttps://example.com/live.m3u8',
        );
      if (!epgAvailable) throw new UrlValidationError('EPG unavailable');
      const programme = createProgramme('原节目', now, now + 60 * 60 * 1000);
      return createTextResponse(
        `<tv><channel id="channel-1"><display-name>CCTV1</display-name></channel>${programme}</tv>`,
      );
    });
    await refreshLiveChannels(source);
    epgAvailable = false;
    clock.mockReturnValue(now + 30 * 60 * 1000 + 1);
    await getCachedLiveChannels(source.key);
    await flushAsyncWork();
    expect(
      (await getCachedLiveChannels(source.key))?.epgs.cctv1?.[0]?.title,
    ).toBe('原节目');
    clock.mockReturnValue(now + 115 * 60 * 1000);
    await refreshLiveChannels(source);
    clock.mockReturnValue(now + 2 * 60 * 60 * 1000);
    expect(
      (await getCachedLiveChannels(source.key, { includeEpg: true }))?.epgs,
    ).toEqual({});
  });

  it('流式解压 EPG 并只保留时间窗口内的节目', async () => {
    const now = Date.UTC(2026, 6, 24, 12, 0, 0);
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const source = {
      key: 'epg-stream',
      name: 'EPG Stream',
      url: 'https://example.com/epg-stream.m3u',
      epg: 'https://example.com/epg.xml.gz',
      from: 'custom' as const,
    };
    const epgXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<tv>',
      '<channel id="channel-1"><display-name>CCTV1</display-name></channel>',
      createProgramme(
        '过期节目',
        now - 10 * 60 * 60 * 1000,
        now - 9 * 60 * 60 * 1000,
      ),
      createProgramme('当前节目', now - 60 * 60 * 1000, now + 60 * 60 * 1000),
      createProgramme(
        '未来节目',
        now + 24 * 60 * 60 * 1000,
        now + 25 * 60 * 60 * 1000,
      ),
      createProgramme(
        '远期节目',
        now + 72 * 60 * 60 * 1000,
        now + 73 * 60 * 60 * 1000,
      ),
      '</tv>',
    ].join('');
    const compressed = gzipSync(Buffer.from(epgXml));
    const compressedChunks = Array.from(
      { length: Math.ceil(compressed.length / 7) },
      (_, index) => compressed.subarray(index * 7, index * 7 + 7),
    );
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(
        createTextResponse(
          '#EXTM3U\n#EXTINF:-1 tvg-id="cctv1",CCTV-1\nhttps://example.com/live.m3u8',
        ),
      )
      .mockResolvedValueOnce(
        createChunkedResponse(compressedChunks, {
          'content-encoding': 'gzip',
        }),
      );

    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [source],
    } as Awaited<ReturnType<typeof getConfigForRead>>);
    await refreshLiveChannels(source);
    const cached = await getCachedLiveChannels(source.key);

    expect(cached?.epgs.cctv1.map((program) => program.title)).toEqual([
      '当前节目',
      '未来节目',
    ]);
  });

  it('大块 EPG 解析会主动让出事件循环并限制频道节目数', async () => {
    const now = Date.UTC(2026, 6, 24, 12, 0, 0);
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const source = {
      key: 'epg-yield',
      name: 'EPG Yield',
      url: 'https://example.com/epg-yield.m3u',
      epg: 'https://example.com/epg.xml',
      from: 'custom' as const,
    };
    const programmes = Array.from({ length: 10_000 }, (_, index) =>
      createProgramme(
        `节目${index}`,
        now + index * 1000,
        now + index * 1000 + 30 * 60 * 1000,
      ),
    ).join('');
    const epgXml = `<tv><channel id="channel-1"><display-name>CCTV1</display-name></channel>${programmes}</tv>`;
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(
        createTextResponse(
          '#EXTM3U\n#EXTINF:-1 tvg-id="cctv1",CCTV-1\nhttps://example.com/live.m3u8',
        ),
      )
      .mockResolvedValueOnce(createChunkedResponse([Buffer.from(epgXml)], {}));

    mockedGetConfigForRead.mockResolvedValue({
      SiteConfig: { EnableLiveEntry: true },
      LiveConfig: [source],
    } as Awaited<ReturnType<typeof getConfigForRead>>);
    let refreshSettled = false;
    const refreshPromise = refreshLiveChannels(source).finally(() => {
      refreshSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(refreshSettled).toBe(false);
    await refreshPromise;
    const cached = await getCachedLiveChannels(source.key);
    expect(cached?.epgs.cctv1).toHaveLength(240);
  });
});

function createTextResponse(body: string): Response {
  const data = Buffer.from(body);
  let consumed = false;

  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: {
      getReader: () => ({
        cancel: async () => {},
        releaseLock: () => {},
        read: async () => {
          if (consumed) {
            return { done: true, value: undefined };
          }

          consumed = true;
          return { done: false, value: data };
        },
      }),
    },
  } as unknown as Response;
}

function createDeferredTextResponse(
  body: string,
  onPending: (release: () => void) => void,
): Response {
  const data = Buffer.from(body);
  let consumed = false;

  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: {
      getReader: () => ({
        cancel: async () => {},
        releaseLock: () => {},
        read: async () => {
          if (consumed) {
            return { done: true, value: undefined };
          }

          consumed = true;
          await new Promise<void>((resolve) => onPending(resolve));
          return { done: false, value: data };
        },
      }),
    },
  } as unknown as Response;
}

function createChunkedResponse(
  chunks: Buffer[],
  headers: Record<string, string>,
): Response {
  let index = 0;
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] || null,
    },
    body: {
      getReader: () => ({
        cancel: async () => {},
        releaseLock: () => {},
        read: async () => {
          if (index >= chunks.length) {
            return { done: true, value: undefined };
          }
          const value = chunks[index];
          index += 1;
          return { done: false, value };
        },
      }),
    },
  } as unknown as Response;
}

function createProgramme(title: string, start: number, end: number) {
  return `<programme start="${formatXmlTvTime(start)}" stop="${formatXmlTvTime(end)}" channel="channel-1"><title>${title}</title></programme>`;
}

function formatXmlTvTime(timestamp: number) {
  const date = new Date(timestamp);
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}${String(date.getUTCSeconds()).padStart(2, '0')} +0000`;
}

async function flushAsyncWork() {
  for (let index = 0; index < 6; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function waitForCondition(condition: () => boolean) {
  for (let index = 0; index < 20; index += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('Condition was not met');
}

describe('parseLivePlaylist', () => {
  it('解析文本 IPTV 分组清单', () => {
    const result = parseLivePlaylist(
      'iptv',
      [
        '央视频道,#genre#',
        'CCTV-1 综合,http://example.test/cctv1.m3u8',
        '卫视频道,#genre#',
        '湖南卫视,http://example.test/hunan.m3u8',
      ].join('\n'),
    );

    expect(result.tvgUrl).toBe('');
    expect(result.channels).toEqual([
      {
        id: 'iptv-0',
        tvgId: 'CCTV-1 综合',
        name: 'CCTV-1 综合',
        logo: '',
        group: '央视频道',
        url: 'http://example.test/cctv1.m3u8',
      },
      {
        id: 'iptv-1',
        tvgId: '湖南卫视',
        name: '湖南卫视',
        logo: '',
        group: '卫视频道',
        url: 'http://example.test/hunan.m3u8',
      },
    ]);
  });

  it('将 M3U 中的 myTVlogo 台标解析为 jsDelivr 地址', () => {
    const result = parseLivePlaylist(
      'm3u',
      [
        '#EXTM3U',
        '#EXTINF:-1 tvg-logo="https://gitee.com/mytv-android/myTVlogo/raw/main/img/央视.png",CCTV-1',
        'https://example.test/cctv1.m3u8',
      ].join('\n'),
    );
    expect(result.channels[0].logo).toBe(
      'https://cdn.jsdelivr.net/gh/mytv-android/myTVlogo@main/img/央视.png',
    );
  });

  it('保留标准 M3U 解析', () => {
    const result = parseLivePlaylist(
      'm3u',
      [
        '#EXTM3U x-tvg-url="https://example.test/epg.xml"',
        '#EXTINF:-1 tvg-id="cctv1" tvg-name="CCTV1" tvg-logo="https://example.test/logo.png" group-title="央视",CCTV-1',
        'https://example.test/cctv1.m3u8',
      ].join('\n'),
    );

    expect(result.tvgUrl).toBe('https://example.test/epg.xml');
    expect(result.channels).toEqual([
      {
        id: 'm3u-0',
        tvgId: 'cctv1',
        name: 'CCTV-1',
        logo: 'https://example.test/logo.png',
        group: '央视',
        url: 'https://example.test/cctv1.m3u8',
      },
    ]);
  });
});

describe('parseEpgXmlForChannels', () => {
  const now = Date.parse('2026-06-27T00:15:00+08:00');
  const programme = (id: string, title: string) =>
    `<programme start="20260627000000 +0800" stop="20260627003000 +0800" channel="${id}"><title>${title}</title></programme>`;

  it.each(['CCTV-5', 'CCTV5 高清'])(
    '区分 CCTV5 与 CCTV5+，保留 %s 别名匹配',
    (name) => {
      const result = parseEpgXmlForChannels(
        `<tv><channel id="sports"><display-name>CCTV5</display-name></channel><channel id="sports-plus"><display-name>CCTV5+</display-name></channel>${programme('sports', '体育新闻')}${programme('sports-plus', '赛事直播')}</tv>`,
        [
          { tvgId: 'five', name },
          { tvgId: 'five-plus', name: 'CCTV5＋ 高清' },
        ],
        { now },
      );
      expect(result.five?.map((program) => program.title)).toEqual([
        '体育新闻',
      ]);
      expect(result['five-plus']?.map((program) => program.title)).toEqual([
        '赛事直播',
      ]);
    },
  );

  it('精确 tvg-id 命中优先于其他频道的名称与模糊别名', () => {
    const result = parseEpgXmlForChannels(
      `<tv><channel id="CCTV5+"><display-name>CCTV5</display-name></channel>${programme('CCTV5+', '赛事直播')}</tv>`,
      [
        { tvgId: 'CCTV5', name: '体育' },
        { tvgId: 'CCTV5+', name: '体育赛事' },
      ],
      { now },
    );
    expect(result['CCTV5+']?.map((program) => program.title)).toEqual([
      '赛事直播',
    ]);
    expect(result.CCTV5).toBeUndefined();
  });

  it('精确名称命中优先于频道 ID 的模糊匹配', () => {
    const result = parseEpgXmlForChannels(
      `<tv><channel id="CCTV-5"><display-name>CCTV5+</display-name></channel>${programme('CCTV-5', '赛事直播')}</tv>`,
      [
        { tvgId: 'five', name: 'CCTV5' },
        { tvgId: 'plus', name: 'CCTV5+' },
      ],
      { now },
    );
    expect(result.plus?.map((program) => program.title)).toEqual(['赛事直播']);
    expect(result.five).toBeUndefined();
  });

  it('通过 display-name 匹配第三方 EPG 频道', () => {
    const result = parseEpgXmlForChannels(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<tv>',
        '<channel id="1">',
        '<display-name lang="zh">CCTV1</display-name>',
        '</channel>',
        '<programme start="20260627000000 +0800" stop="20260627003000 +0800" channel="1">',
        '<title lang="zh">新闻联播</title>',
        '</programme>',
        '</tv>',
      ].join('\n'),
      [
        { tvgId: 'CCTV1.cn@HD', name: 'CCTV-1 (1080p)' },
        { tvgId: '', name: 'CCTV1 HD' },
      ],
      { now: Date.parse('2026-06-27T00:15:00+08:00') },
    );

    expect(result['CCTV1.cn@HD']).toEqual([
      {
        start: '20260627000000 +0800',
        end: '20260627003000 +0800',
        title: '新闻联播',
      },
    ]);
    expect(result['CCTV-1 (1080p)']).toEqual(result['CCTV1.cn@HD']);
    expect(result['CCTV1 HD']).toEqual(result['CCTV1.cn@HD']);
  });
});
