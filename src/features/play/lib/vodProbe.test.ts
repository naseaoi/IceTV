import { getVideoResolutionFromM3u8 } from '@/features/play/lib/hls-utils';
import { probeVodEpisodeUrl } from '@/features/play/lib/vodProbe';
import {
  type SourcePlaybackRoute,
  clearSourceProxyOverride,
  rememberSourceServerProxy,
} from '@/lib/proxy-modes';

const browserRoute: SourcePlaybackRoute = {
  useServerProxy: false,
  directManifest: true,
  allowAutoFallback: false,
};
const serverRoute: SourcePlaybackRoute = {
  useServerProxy: true,
  directManifest: false,
  allowAutoFallback: false,
};

jest.mock('@/features/play/lib/hls-utils', () => ({
  getVideoResolutionFromM3u8: jest.fn(),
}));

jest.mock('@/lib/proxy-modes', () => ({
  getSourcePlaybackRoute: jest.fn(() => ({
    useServerProxy: false,
    directManifest: true,
    allowAutoFallback: false,
  })),
  clearSourceProxyOverride: jest.fn(),
  rememberSourceServerProxy: jest.fn(),
  shouldAutoFallbackToServer: jest.fn(() => false),
}));

function createSampleResponse(size: number, ok = true, status = 206) {
  return {
    ok,
    status,
    arrayBuffer: async () => new Uint8Array(size).buffer,
  } as Response;
}

describe('probeVodEpisodeUrl', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('m3u8 地址沿用 HLS 探测', async () => {
    (getVideoResolutionFromM3u8 as jest.Mock).mockResolvedValue({
      quality: '1080p',
      loadSpeed: '1.0 MB/s',
      pingTime: 100,
    });

    await expect(
      probeVodEpisodeUrl(
        'https://example.test/index.m3u8',
        browserRoute,
        'giri',
      ),
    ).resolves.toEqual({
      quality: '1080p',
      loadSpeed: '1.0 MB/s',
      pingTime: 100,
    });
    expect(getVideoResolutionFromM3u8).toHaveBeenCalledWith(
      'https://example.test/index.m3u8',
      browserRoute,
      'giri',
      undefined,
    );
  });

  it('懒地址先解析再按 m3u8 探测', async () => {
    const lazyUrl = 'icetv-lazy://giri/playGV9-1-1/';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ url: 'https://cdn.example/lazy.m3u8' }),
    } as Response);
    global.fetch = fetchMock as unknown as typeof fetch;
    (getVideoResolutionFromM3u8 as jest.Mock).mockResolvedValue({
      quality: '720p',
      loadSpeed: '2.0 MB/s',
      pingTime: 50,
    });

    await expect(
      probeVodEpisodeUrl(lazyUrl, browserRoute, 'giri'),
    ).resolves.toEqual({
      quality: '720p',
      loadSpeed: '2.0 MB/s',
      pingTime: 50,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/episode-url?source=giri&url=${encodeURIComponent(lazyUrl)}`,
      { headers: { 'X-IceTV-Probe': '1' }, signal: expect.any(AbortSignal) },
    );
    expect(getVideoResolutionFromM3u8).toHaveBeenCalledWith(
      'https://cdn.example/lazy.m3u8',
      browserRoute,
      'giri',
      undefined,
    );
  });

  it('MP4 正文中断触发一次代理回落', async () => {
    const mock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        arrayBuffer: async () => {
          throw new TypeError('terminated');
        },
      })
      .mockResolvedValueOnce(createSampleResponse(65536));
    global.fetch = mock;
    await expect(
      probeVodEpisodeUrl(
        'https://cdn.example/a.mp4',
        { ...browserRoute, allowAutoFallback: true },
        'demo',
      ),
    ).resolves.toBeDefined();
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('mp4 地址使用 Range 样本探测', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(createSampleResponse(64 * 1024));
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await probeVodEpisodeUrl(
      'https://example.test/video.mp4?token=abc',
      browserRoute,
      'giri',
    );

    expect(result).toMatchObject({
      quality: 'MP4',
      pingTime: expect.any(Number),
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.test/video.mp4?token=abc',
      expect.objectContaining({
        headers: { Range: 'bytes=0-262143' },
      }),
    );
  });

  it('mp4 自动代理模式直连失败且离屏 video 也失败后回退到 segment 代理', async () => {
    const originalCreateElement = document.createElement.bind(document);
    const createElementSpy = jest
      .spyOn(document, 'createElement')
      .mockImplementation(((tagName: string) => {
        const el = originalCreateElement(tagName);
        if (tagName.toLowerCase() === 'video') {
          const video = el as HTMLVideoElement;
          video.pause = jest.fn();
          video.load = jest.fn();
          Object.defineProperty(video, 'src', {
            configurable: true,
            set() {
              queueMicrotask(() => video.dispatchEvent(new Event('error')));
            },
          });
        }
        return el;
      }) as typeof document.createElement);

    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('direct failed'))
      .mockResolvedValueOnce(createSampleResponse(64 * 1024));
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      await expect(
        probeVodEpisodeUrl(
          'https://example.test/video.mp4',
          {
            useServerProxy: false,
            directManifest: false,
            allowAutoFallback: true,
          },
          'giri',
        ),
      ).resolves.toMatchObject({
        quality: 'MP4',
      });
      expect(String(fetchMock.mock.calls[1][0])).toContain(
        '/api/proxy/segment?',
      );
      expect(String(fetchMock.mock.calls[1][0])).toContain('icetv-source=giri');
      expect(rememberSourceServerProxy).toHaveBeenCalledWith(
        'giri',
        'https://example.test/video.mp4',
      );
    } finally {
      createElementSpy.mockRestore();
    }
  });

  it('直连 MP4 fetch 跨域失败但离屏 video loadedmetadata 成功时判直连成功且不写代理记忆', async () => {
    const createdVideos: HTMLVideoElement[] = [];
    const originalCreateElement = document.createElement.bind(document);
    const createElementSpy = jest
      .spyOn(document, 'createElement')
      .mockImplementation(((tagName: string) => {
        const el = originalCreateElement(tagName);
        if (tagName.toLowerCase() === 'video') {
          const video = el as HTMLVideoElement;
          createdVideos.push(video);
          video.pause = jest.fn();
          video.load = jest.fn();
          Object.defineProperties(video, {
            videoWidth: { configurable: true, get: () => 1920 },
            videoHeight: { configurable: true, get: () => 804 },
          });
          let currentSrc = '';
          Object.defineProperty(video, 'src', {
            configurable: true,
            get: () => currentSrc,
            set(value: string) {
              currentSrc = value;
              if (value) {
                video.setAttribute('src', value);
                queueMicrotask(() =>
                  video.dispatchEvent(new Event('loadedmetadata')),
                );
              }
            },
          });
        }
        return el;
      }) as typeof document.createElement);

    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      const result = await probeVodEpisodeUrl(
        'https://example.test/no-cors.mp4',
        {
          useServerProxy: false,
          directManifest: true,
          allowAutoFallback: true,
        },
        'giri',
      );
      expect(result).toMatchObject({
        quality: '1080p',
        loadSpeed: '未知',
        pingTime: expect.any(Number),
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rememberSourceServerProxy).not.toHaveBeenCalled();
      expect(clearSourceProxyOverride).toHaveBeenCalledWith(
        'giri',
        'https://example.test/no-cors.mp4',
      );
      const createdVideo = createdVideos[0];
      expect(createdVideo?.preload).toBe('metadata');
      expect(createdVideo?.getAttribute('crossorigin')).toBeNull();
      expect(createdVideo?.hasAttribute('src')).toBe(false);
    } finally {
      createElementSpy.mockRestore();
    }
  });

  it('MP4 延迟仅计到响应首字节，速度排除首块并在 cancel 前打点', async () => {
    let now = 5000;
    const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => now);
    const cancelSpy = jest.fn(async () => {
      now += 4000;
    });

    try {
      global.fetch = jest.fn().mockImplementationOnce(async () => {
        now = 5110;
        const chunks = [
          { at: 5120, size: 128 * 1024 },
          { at: 5370, size: 128 * 1024 },
        ];
        let idx = 0;
        return {
          ok: true,
          status: 206,
          headers: { get: () => 'video/mp4' },
          body: {
            getReader: () => ({
              read: async () => {
                if (idx >= chunks.length)
                  return { done: true, value: undefined };
                const item = chunks[idx++];
                now = item.at;
                return { done: false, value: new Uint8Array(item.size) };
              },
              cancel: cancelSpy,
            }),
          },
        };
      }) as unknown as typeof fetch;

      const result = await probeVodEpisodeUrl(
        'https://example.test/stream.mp4',
        browserRoute,
        'giri',
      );
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      // 延迟为 Range 发起(5000) -> 首字节到达(5120) = 120ms，不含后续读完 256KB 的耗时
      expect(result.pingTime).toBe(120);
      // 速度为排除首块后的 128KB / 250ms = 512.0 KB/s，不受 cancel 4000ms 影响
      expect(result.loadSpeed).toBe('512.0 KB/s');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('MP4 响应为 text/html、application/json 或 0 字节时判失败', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html; charset=utf-8' },
      body: { cancel: async () => undefined },
    }) as unknown as typeof fetch;
    await expect(
      probeVodEpisodeUrl('https://example.test/html.mp4', browserRoute, 'giri'),
    ).rejects.toThrow('Invalid mp4 content type');

    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      body: { cancel: async () => undefined },
    }) as unknown as typeof fetch;
    await expect(
      probeVodEpisodeUrl('https://example.test/json.mp4', browserRoute, 'giri'),
    ).rejects.toThrow('Invalid mp4 content type');

    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 206,
      headers: { get: () => 'video/mp4' },
      arrayBuffer: async () => new Uint8Array(0).buffer,
    }) as unknown as typeof fetch;
    await expect(
      probeVodEpisodeUrl(
        'https://example.test/empty.mp4',
        browserRoute,
        'giri',
      ),
    ).rejects.toThrow('Empty mp4 response');
  });

  it('服务端额度繁忙时返回暂缓而非普通播放错误', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      status: 503,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'x-icetv-resource-limited' ? '1' : null,
      },
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    await expect(
      probeVodEpisodeUrl('https://example.test/busy.mp4', serverRoute, 'giri'),
    ).rejects.toMatchObject({ name: 'SourceProbeDeferredError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
