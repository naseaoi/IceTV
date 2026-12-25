import { act, renderHook, waitFor } from '@testing-library/react';

import { useLiveSources } from '@/features/live/hooks/useLiveSources';
import { removeStorage } from '@/lib/browser-storage';
import {
  LAST_LIVE_CHANNEL_STORAGE_KEY,
  writeLastLiveChannel,
} from '@/lib/local-preferences';

const mockRouter = { replace: jest.fn() };
const mockSearchParams = new URLSearchParams();

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
}));

const source = {
  key: 'src',
  name: '测试源',
  url: 'https://example.com/list.m3u',
  from: 'config' as const,
};

const channels = [
  {
    id: 'ch1',
    lineId: 'line-1',
    tvgId: 'ch1',
    name: '频道一',
    logo: '',
    group: '央视',
    url: 'https://example.com/ch1.m3u8',
  },
  {
    id: 'ch2',
    lineId: 'line-2',
    tvgId: 'ch2',
    name: '频道二',
    logo: '',
    group: '央视',
    url: 'https://example.com/ch2.m3u8',
  },
];

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as Response;
}

describe('useLiveSources', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    removeStorage(LAST_LIVE_CHANNEL_STORAGE_KEY);
    mockSearchParams.delete('source');
    mockSearchParams.delete('id');
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/live/sources')) {
        return jsonResponse({ success: true, data: [source] });
      }
      if (url.startsWith('/api/live/channels')) {
        return jsonResponse({ success: true, data: channels });
      }
      return jsonResponse({ success: false });
    }) as typeof fetch;
  });

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  it('无 URL 参数时恢复上次频道组，新组收藏 URL 优先于本地记忆', async () => {
    writeLastLiveChannel({ sourceKey: 'src', groupKey: '二' });
    const first = renderHook(() =>
      useLiveSources({
        cleanupPlayer: jest.fn(),
        channelListRef: { current: null },
        groupContainerRef: { current: null },
      }),
    );
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    expect(first.result.current.currentChannel?.id).toBe('ch2');
    first.unmount();
    mockSearchParams.set('source', 'src');
    mockSearchParams.set('id', `group_${encodeURIComponent('一')}`);
    const second = renderHook(() =>
      useLiveSources({
        cleanupPlayer: jest.fn(),
        channelListRef: { current: null },
        groupContainerRef: { current: null },
      }),
    );
    await waitFor(() => expect(second.result.current.loading).toBe(false));
    expect(second.result.current.currentChannel?.id).toBe('ch1');
  });

  it('合并规则调整前保存的上次频道与收藏链接仍定位到合并后的组', async () => {
    const hookArgs = {
      cleanupPlayer: jest.fn(),
      channelListRef: { current: null },
      groupContainerRef: { current: null },
    };
    const saved = channels.map((channel) => channel.name);
    channels[1].name = 'CCTV6电影';
    try {
      writeLastLiveChannel({ sourceKey: 'src', groupKey: 'cctv6电影' });
      const last = renderHook(() => useLiveSources(hookArgs));
      await waitFor(() => expect(last.result.current.loading).toBe(false));
      expect(last.result.current.currentChannel?.id).toBe('ch2');
      last.unmount();

      window.localStorage.clear();
      mockSearchParams.set('source', 'src');
      mockSearchParams.set('id', `group_${encodeURIComponent('cctv6电影')}`);
      const link = renderHook(() => useLiveSources(hookArgs));
      await waitFor(() => expect(link.result.current.loading).toBe(false));
      expect(link.result.current.currentChannel?.id).toBe('ch2');
    } finally {
      channels[1].name = saved[1];
    }
  });

  it('ends loading as soon as sources and channels are ready without advancing timers', async () => {
    const { result } = renderHook(() =>
      useLiveSources({
        cleanupPlayer: jest.fn(),
        channelListRef: { current: null },
        groupContainerRef: { current: null },
      }),
    );
    await act(async () => {});
    expect(result.current.currentChannel?.id).toBe('ch1');
    expect(result.current.loadingStage).toBe('ready');
    expect(result.current.loading).toBe(false);
  });

  it('keeps the player when the active channel is selected again', async () => {
    const cleanupPlayer = jest.fn();
    const { result } = renderHook(() =>
      useLiveSources({
        cleanupPlayer,
        channelListRef: { current: null },
        groupContainerRef: { current: null },
      }),
    );

    await waitFor(() => expect(result.current.currentChannel?.id).toBe('ch1'));

    await act(async () => {
      await result.current.handleChannelChange(result.current.currentChannel!);
    });
    expect(cleanupPlayer).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleChannelChange(channels[1]);
    });
    expect(cleanupPlayer).toHaveBeenCalledTimes(1);
    expect(result.current.currentChannel?.id).toBe('ch2');
    expect(result.current.videoUrl).toBe(channels[1].url);
  });
  it('直播源读取失败与空列表区分', async () => {
    jest.mocked(global.fetch).mockRejectedValueOnce(new Error('failed'));
    const { result } = renderHook(() =>
      useLiveSources({
        cleanupPlayer: jest.fn(),
        channelListRef: { current: null },
        groupContainerRef: { current: null },
      }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeTruthy();
  });

  it('节目单失败可重试，换源在途阻止其他换源', async () => {
    const { result } = renderHook(() =>
      useLiveSources({
        cleanupPlayer: jest.fn(),
        channelListRef: { current: null },
        groupContainerRef: { current: null },
      }),
    );
    await waitFor(() => expect(result.current.epgError).toBeTruthy());
    jest
      .mocked(global.fetch)
      .mockResolvedValueOnce(
        jsonResponse({ success: true, data: { programs: [] } }),
      );
    await act(async () => result.current.retryEpg());
    expect(result.current.epgError).toBeNull();
    let finish!: (response: Response) => void;
    jest.mocked(global.fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const before = jest.mocked(global.fetch).mock.calls.length;
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.handleSourceChange({ ...source, key: 'second' });
    });
    await act(async () =>
      result.current.handleSourceChange({ ...source, key: 'third' }),
    );
    expect(global.fetch).toHaveBeenCalledTimes(before + 1);
    await act(async () => {
      finish(jsonResponse({ success: true, data: [] }));
      await pending;
    });
    expect(result.current.currentSource?.key).toBe('second');
  });
});
