import {
  checkM3u8PlaylistAvailable,
  detectTsVideoCodec,
  getVideoResolutionFromM3u8,
  takeProbeSegmentSample,
} from '@/features/play/lib/hls-utils';
import {
  writeBlockAdEnabled,
  writeSourcePreferredQualityHeight,
} from '@/lib/local-preferences';
import { reportSourceRouteStat } from '@/lib/source-route-stats.client';

jest.mock('@/lib/source-route-stats.client', () => ({
  reportSourceRouteStat: jest.fn(),
  reportSourcePlayOutcome: jest.fn(),
}));

function createHeaders(values: Record<string, string>) {
  return {
    get: (name: string) => values[name.toLowerCase()] ?? null,
  };
}

function createStreamBody(chunks: Uint8Array[]) {
  let index = 0;
  return {
    cancel: async () => undefined,
    getReader: () => ({
      read: async () =>
        index < chunks.length
          ? { done: false, value: chunks[index++] }
          : { done: true, value: undefined },
      cancel: async () => undefined,
    }),
  };
}

function playlistResponse(lines: string[]) {
  return { ok: true, status: 200, text: async () => lines.join('\n') };
}

function segmentResponse(
  chunks: Uint8Array[],
  headers: Record<string, string>,
  status = 206,
) {
  return {
    ok: true,
    status,
    headers: createHeaders(headers),
    body: createStreamBody(chunks),
  };
}

describe('takeProbeSegmentSample', () => {
  it('relay probes the relayed manifest and direct segment without fallback', async () => {
    const rawUrl = 'https://cdn.example/relay-probe.m3u8';
    const segment = 'https://ipfs.example/segment.ts';
    const route = {
      useServerProxy: false,
      directManifest: false,
      allowAutoFallback: false,
    };
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        playlistResponse(['#EXTM3U', '#EXTINF:6,', segment]),
      )
      .mockResolvedValueOnce(
        segmentResponse([new Uint8Array(100_000)], {
          'content-range': 'bytes 0-99999/100000',
        }),
      );
    await getVideoResolutionFromM3u8(rawUrl, route, 'relay');
    const first = new URL(
      (fetch as jest.Mock).mock.calls[0][0],
      'http://localhost',
    );
    expect(first.pathname).toBe('/api/proxy/m3u8');
    expect(first.searchParams.get('allowCORS')).toBe('true');
    expect((fetch as jest.Mock).mock.calls[1][0]).toBe(segment);
    expect(reportSourceRouteStat).toHaveBeenCalledWith(
      'relay',
      'browser',
      true,
      'primary',
    );
    global.fetch = jest.fn().mockRejectedValue(new TypeError('network'));
    await expect(
      getVideoResolutionFromM3u8(rawUrl, route, 'relay'),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  const originalFetch = global.fetch;
  const segmentUrl = 'https://cdn.example.test/video/seg-0.ts';

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('单码率清单保留测速读到的完整首分片', async () => {
    const chunks = [new Uint8Array(60_000), new Uint8Array(40_000)];
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        playlistResponse(['#EXTM3U', '#EXTINF:4.000000,', segmentUrl]),
      )
      .mockResolvedValueOnce(
        segmentResponse(chunks, { 'content-range': 'bytes 0-99999/100000' }),
      ) as unknown as typeof fetch;

    const result = await getVideoResolutionFromM3u8(
      'https://example.test/single.m3u8',
      { useServerProxy: false, directManifest: false, allowAutoFallback: true },
      'demo',
    );
    const sample = takeProbeSegmentSample(result);

    expect(sample?.url).toBe(segmentUrl);
    expect(sample?.entry).toMatchObject({
      complete: true,
      totalBytes: 100_000,
    });
    expect(sample?.entry.data.byteLength).toBe(100_000);
    expect(takeProbeSegmentSample(result)).toBeNull();
  });

  it('提前中断的样本按前缀保留并记录总长', async () => {
    const chunks = Array.from({ length: 3 }, () => new Uint8Array(200_000));
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        playlistResponse(['#EXTM3U', '#EXTINF:4.000000,', segmentUrl]),
      )
      .mockResolvedValueOnce(
        segmentResponse(chunks, {
          'content-range': 'bytes 0-1048575/3000000',
        }),
      ) as unknown as typeof fetch;

    const result = await getVideoResolutionFromM3u8(
      'https://example.test/prefix.m3u8',
      { useServerProxy: false, directManifest: false, allowAutoFallback: true },
      'demo',
    );

    expect(takeProbeSegmentSample(result)?.entry).toMatchObject({
      complete: false,
      totalBytes: 3_000_000,
    });
  });

  it.each([
    [
      '多码率清单',
      [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720',
        'https://example.test/720.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080',
        'https://example.test/1080.m3u8',
      ],
      segmentUrl,
    ],
  ])('%s不保留样本', async (_label, playlistLines, firstSegment) => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(playlistResponse(playlistLines));
    if (playlistLines.length > 3) {
      fetchMock.mockResolvedValueOnce(
        playlistResponse(['#EXTM3U', '#EXTINF:4.000000,', firstSegment]),
      );
    }
    fetchMock.mockResolvedValueOnce(
      segmentResponse([new Uint8Array(1_000)], {
        'content-range': 'bytes 0-999/1000',
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await getVideoResolutionFromM3u8(
      'https://example.test/other.m3u8',
      { useServerProxy: false, directManifest: false, allowAutoFallback: true },
      'demo',
    );

    expect(takeProbeSegmentSample(result)).toBeNull();
  });
});

describe('checkM3u8PlaylistAvailable', () => {
  const originalFetch = global.fetch;
  const playlistUrl =
    '/api/proxy/m3u8?url=https%3A%2F%2Fexample.test%2Findex.m3u8&icetv-source=demo';

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('只取一次清单，内容是 m3u8 即判可用', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(
        playlistResponse(['#EXTM3U', '#EXTINF:4.000000,', '/segment.ts']),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(checkM3u8PlaylistAvailable(playlistUrl, 3000)).resolves.toBe(
      true,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      playlistUrl,
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('非 2xx 判不可用并释放响应体', async () => {
    const cancel = jest.fn(async () => undefined);
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 404,
      body: { cancel },
    }) as unknown as typeof fetch;

    await expect(checkM3u8PlaylistAvailable(playlistUrl, 3000)).resolves.toBe(
      false,
    );
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('返回内容不是 m3u8 判不可用', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        playlistResponse(['<html>', 'blocked', '</html>']),
      ) as unknown as typeof fetch;

    await expect(checkM3u8PlaylistAvailable(playlistUrl, 3000)).resolves.toBe(
      false,
    );
  });

  it('到时限即判不可用并取消请求', async () => {
    jest.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    global.fetch = jest.fn(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          requestSignal = init?.signal ?? undefined;
          requestSignal?.addEventListener(
            'abort',
            () => reject(new Error('aborted')),
            { once: true },
          );
        }),
    ) as typeof fetch;

    const available = checkM3u8PlaylistAvailable(playlistUrl, 3000);
    jest.advanceTimersByTime(2999);
    expect(requestSignal?.aborted).toBe(false);
    jest.advanceTimersByTime(1);

    await expect(available).resolves.toBe(false);
    expect(requestSignal?.aborted).toBe(true);
  });
});

describe('getVideoResolutionFromM3u8', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it.each([false, true])(
    '直连测速逐层使用重定向最终地址解析相对 URI（master=%s）',
    async (master) => {
      const rawUrl = 'https://origin.example/start.m3u8';
      const mediaUrl = 'https://media.example/final/playlist.m3u8';
      const fetchMock = jest.fn();
      if (master) {
        fetchMock.mockResolvedValueOnce({
          ...playlistResponse([
            '#EXTM3U',
            '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720',
            '../variant/index.m3u8',
          ]),
          url: 'https://master.example/redirect/root/master.m3u8',
        });
      }
      fetchMock
        .mockResolvedValueOnce({
          ...playlistResponse([
            '#EXTM3U',
            '#EXTINF:4,',
            '../segments/first.ts',
          ]),
          url: mediaUrl,
        })
        .mockResolvedValueOnce(
          segmentResponse([new Uint8Array(1000)], {
            'content-range': 'bytes 0-999/1000',
          }),
        );
      global.fetch = fetchMock;
      const result = await getVideoResolutionFromM3u8(
        rawUrl,
        {
          useServerProxy: false,
          directManifest: true,
          allowAutoFallback: false,
        },
        'demo',
      );
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        rawUrl,
        ...(master
          ? ['https://master.example/redirect/variant/index.m3u8']
          : []),
        'https://media.example/segments/first.ts',
      ]);
      expect(takeProbeSegmentSample(result)?.url).toBe(
        'https://media.example/segments/first.ts',
      );
    },
  );

  it.each(['playlist', 'segment'])(
    '直连 %s 正文中断后只回落一次代理',
    async (phase) => {
      const playlist = playlistResponse(['#EXTM3U', '#EXTINF:4,', 'seg.ts']);
      const broken = {
        ok: true,
        headers: { get: () => null },
        text: async () => {
          throw new TypeError('terminated');
        },
        body: {
          getReader: () => ({
            read: async () => {
              throw new TypeError('terminated');
            },
            cancel: async () => {},
          }),
        },
      };
      const mock = jest.fn();
      if (phase === 'segment') mock.mockResolvedValueOnce(playlist);
      mock
        .mockResolvedValueOnce(broken)
        .mockResolvedValueOnce(playlist)
        .mockResolvedValueOnce(
          segmentResponse([new Uint8Array(1000)], {
            'content-range': 'bytes 0-999/1000',
          }),
        );
      global.fetch = mock;
      await expect(
        getVideoResolutionFromM3u8(
          'https://cdn.example/video.m3u8',
          {
            useServerProxy: false,
            directManifest: true,
            allowAutoFallback: true,
          },
          'demo',
        ),
      ).resolves.toBeDefined();
      expect(
        mock.mock.calls.filter(([url]) =>
          String(url).includes('forceServer=true'),
        ),
      ).toHaveLength(1);
    },
  );

  it('显式直连失败只请求源站，不回退代理', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new Error('CORS blocked'));
    global.fetch = fetchMock;
    await expect(
      getVideoResolutionFromM3u8(
        'https://origin.example/index.m3u8',
        {
          useServerProxy: false,
          directManifest: true,
          allowAutoFallback: false,
        },
        'demo',
      ),
    ).rejects.toThrow('CORS blocked');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('首分片加载失败时不返回 playlist 分辨率', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        text: async () =>
          [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=128,RESOLUTION=1920x1080',
            '/child.m3u8',
          ].join('\n'),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () =>
          ['#EXTM3U', '#EXTINF:2.000000,', '/segment.ts'].join('\n'),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
      });

    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      getVideoResolutionFromM3u8(
        'https://example.test/index.m3u8',
        {
          useServerProxy: true,
          directManifest: false,
          allowAutoFallback: false,
        },
        'zuid',
      ),
    ).rejects.toThrow('Failed to load first segment');
  });

  it('首分片样本较小时返回测速未知而非失败', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        text: async () =>
          [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=128,RESOLUTION=1920x1080',
            '/child.m3u8',
          ].join('\n'),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () =>
          ['#EXTM3U', '#EXTINF:2.000000,', '/segment.ts'].join('\n'),
      })
      .mockResolvedValueOnce({
        ok: true,
        arrayBuffer: async () => new Uint8Array(16 * 1024).buffer,
      });

    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      getVideoResolutionFromM3u8(
        'https://example.test/index.m3u8',
        {
          useServerProxy: true,
          directManifest: false,
          allowAutoFallback: false,
        },
        'giri',
      ),
    ).resolves.toMatchObject({
      quality: '1080p',
      loadSpeed: '未知',
    });
    expect(
      fetchMock.mock.calls.every(([, init]) => init?.method !== 'HEAD'),
    ).toBe(true);
  });

  it('清单超时会取消实际请求，不遗留后台回源', async () => {
    jest.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    global.fetch = jest.fn(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          requestSignal = init?.signal ?? undefined;
          requestSignal?.addEventListener(
            'abort',
            () => reject(new Error('timed out')),
            { once: true },
          );
        }),
    ) as typeof fetch;
    const assertion = expect(
      getVideoResolutionFromM3u8(
        'https://example.test/timeout.m3u8',
        {
          useServerProxy: true,
          directManifest: false,
          allowAutoFallback: false,
        },
        'giri',
      ),
    ).rejects.toThrow('timed out');
    jest.advanceTimersByTime(8000);
    await assertion;
    expect(requestSignal?.aborted).toBe(true);
  });

  it('额度繁忙不会被包装成源站失败或发起额外回退', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      status: 503,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'x-icetv-resource-limited' ? '1' : null,
      },
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    await expect(
      getVideoResolutionFromM3u8(
        'https://example.test/busy.m3u8',
        {
          useServerProxy: false,
          directManifest: false,
          allowAutoFallback: true,
        },
        'giri',
      ),
    ).rejects.toMatchObject({ name: 'SourceProbeDeferredError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('探测取消贯穿 fetch', () => {
  const originalFetch = global.fetch;
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it.each(['manifest', 'segment'])(
    '%s 请求取消不回落线路、不上报失败',
    async (stage) => {
      const controller = new AbortController();
      let requestSignal!: AbortSignal;
      global.fetch = jest.fn((url, init) => {
        if (stage === 'segment' && String(url).endsWith('.m3u8'))
          return Promise.resolve(
            playlistResponse([
              '#EXTM3U',
              '#EXTINF:4,',
              'https://cdn.test/segment.ts',
            ]) as Response,
          );
        requestSignal = init!.signal as AbortSignal;
        return new Promise<Response>((_, reject) => {
          requestSignal.addEventListener('abort', () =>
            reject(new DOMException('cancel', 'AbortError')),
          );
        });
      });
      const task = getVideoResolutionFromM3u8(
        'https://cdn.test/cancel.m3u8',
        {
          useServerProxy: false,
          directManifest: true,
          allowAutoFallback: true,
        },
        'cancel',
        controller.signal,
      );
      for (let i = 0; i < 20 && !requestSignal; i++) await Promise.resolve();
      const rejection = expect(task).rejects.toMatchObject({
        name: 'AbortError',
      });
      controller.abort();
      await rejection;
      expect(requestSignal.aborted).toBe(true);
      expect(global.fetch).toHaveBeenCalledTimes(stage === 'manifest' ? 1 : 2);
      expect(reportSourceRouteStat).not.toHaveBeenCalled();
    },
  );

  it('离线期间的请求失败不记线路失败', async () => {
    const online = jest.spyOn(navigator, 'onLine', 'get');
    online.mockReturnValue(true);
    global.fetch = jest.fn().mockImplementation(async () => {
      online.mockReturnValue(false);
      throw new TypeError('offline');
    });
    try {
      await expect(
        getVideoResolutionFromM3u8(
          'https://cdn.test/offline.m3u8',
          {
            useServerProxy: false,
            directManifest: true,
            allowAutoFallback: true,
          },
          'offline',
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(reportSourceRouteStat).not.toHaveBeenCalled();
      expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally {
      online.mockRestore();
    }
  });
});

function buildTsWithSps(width: number, height: number): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, count: number) => {
    for (let i = count - 1; i >= 0; i -= 1) {
      bits.push((val >> i) & 1);
    }
  };
  const pushUE = (val: number) => {
    const codeNum = val + 1;
    const bitLen = Math.floor(Math.log2(codeNum)) + 1;
    for (let i = 0; i < bitLen - 1; i += 1) bits.push(0);
    pushBits(codeNum, bitLen);
  };

  pushBits(66, 8); // profile_idc = Baseline
  pushBits(0, 8);
  pushBits(31, 8);
  pushUE(0); // seq_parameter_set_id
  pushUE(0); // log2_max_frame_num_minus4
  pushUE(0); // pic_order_cnt_type
  pushUE(0); // log2_max_pic_order_cnt_lsb_minus4
  pushUE(0); // max_num_ref_frames
  pushBits(0, 1); // gaps_in_frame_num_value_allowed_flag

  const mbsW = Math.ceil(width / 16);
  const mbsH = Math.ceil(height / 16);
  pushUE(mbsW - 1);
  pushUE(mbsH - 1);
  pushBits(1, 1); // frame_mbs_only_flag
  pushBits(0, 1); // direct_8x8_inference_flag

  const cropRight = (mbsW * 16 - width) / 2;
  const cropBottom = (mbsH * 16 - height) / 2;
  if (cropRight > 0 || cropBottom > 0) {
    pushBits(1, 1);
    pushUE(0);
    pushUE(cropRight);
    pushUE(0);
    pushUE(cropBottom);
  } else {
    pushBits(0, 1);
  }
  pushBits(1, 1);

  const rbsp: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) {
      byte = (byte << 1) | (bits[i + b] ?? 0);
    }
    rbsp.push(byte);
  }

  const nal: number[] = [0x67];
  for (let i = 0; i < rbsp.length; i += 1) {
    if (
      nal.length >= 2 &&
      nal[nal.length - 2] === 0 &&
      nal[nal.length - 1] === 0 &&
      rbsp[i] <= 3
    ) {
      nal.push(3);
    }
    nal.push(rbsp[i]);
  }

  const ts = new Uint8Array(188);
  ts[0] = 0x47;
  ts[1] = 0x41;
  ts[2] = 0x00;
  ts[3] = 0x10;
  ts.set([0, 0, 0, 1, ...nal], 4);
  return ts;
}

describe('HLS 测速准确性（D4-D7 / D9 / D23）', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
    // 前序 503 用例会写模块级 2s 冷却，推进逻辑时间避免测试间串扰
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('多码率选档按源画质策略（xigua 锁 720p）、用户本地偏好与无策略选最高档', async () => {
    const masterLines = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=352x240',
      'https://cdn.example/240.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720',
      'https://cdn.example/720.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080',
      'https://cdn.example/1080.m3u8',
    ];
    const directRoute = {
      useServerProxy: false,
      directManifest: true,
      allowAutoFallback: false,
    };

    const run = async (sourceKey: string) => {
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce(playlistResponse(masterLines))
        .mockResolvedValueOnce(
          playlistResponse([
            '#EXTM3U',
            '#EXTINF:4,',
            'https://cdn.example/seg.ts',
          ]),
        )
        .mockResolvedValueOnce(
          segmentResponse([new Uint8Array(1000)], {
            'content-type': 'video/mp2t',
          }),
        );
      global.fetch = fetchMock as unknown as typeof fetch;
      const result = await getVideoResolutionFromM3u8(
        'https://cdn.example/master.m3u8',
        directRoute,
        sourceKey,
      );
      return { result, childUrl: fetchMock.mock.calls[1][0] };
    };

    // xigua 默认策略 720p：选 720p 档而非升序首档 352x240
    const xiguaDefault = await run('xigua');
    expect(xiguaDefault.childUrl).toBe('https://cdn.example/720.m3u8');
    expect(xiguaDefault.result.quality).toBe('720p');

    // 用户手动偏好 1080p：覆盖 xigua 默认策略
    writeSourcePreferredQualityHeight('xigua', 1080);
    const xiguaManual = await run('xigua');
    expect(xiguaManual.childUrl).toBe('https://cdn.example/1080.m3u8');
    expect(xiguaManual.result.quality).toBe('1080p');

    // 无策略无偏好源：选最高分辨率档
    const plain = await run('plain');
    expect(plain.childUrl).toBe('https://cdn.example/1080.m3u8');
    expect(plain.result.quality).toBe('1080p');

    // 用户为普通源设 720p 偏好：选不高于目标高度的最接近档
    writeSourcePreferredQualityHeight('plain', 720);
    const plainPreferred = await run('plain');
    expect(plainPreferred.childUrl).toBe('https://cdn.example/720.m3u8');
    expect(plainPreferred.result.quality).toBe('720p');
  });

  it('SPS 尺寸优先于主清单声明，无 SPS 时取所测档位声明（含宽银幕与不可信分辨率）', async () => {
    const directRoute = {
      useServerProxy: false,
      directManifest: true,
      allowAutoFallback: false,
    };

    // 有 SPS：主清单标 1280x720，但所测首分片 SPS 为 1920x804 -> 以 SPS 为准判 1080p
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        playlistResponse([
          '#EXTM3U',
          '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720',
          'https://cdn.example/v.m3u8',
        ]),
      )
      .mockResolvedValueOnce(
        playlistResponse([
          '#EXTM3U',
          '#EXTINF:4,',
          'https://cdn.example/seg.ts',
        ]),
      )
      .mockResolvedValueOnce(
        segmentResponse([buildTsWithSps(1920, 804)], {}),
      ) as unknown as typeof fetch;

    const withSps = await getVideoResolutionFromM3u8(
      'https://cdn.example/master.m3u8',
      directRoute,
      'demo',
    );
    expect(withSps.quality).toBe('1080p');

    // 无 SPS 且主清单分辨率不可信（同分辨率带宽差 > 2x）：保持「未知」
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        playlistResponse([
          '#EXTM3U',
          '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=1920x1080',
          'https://cdn.example/low.m3u8',
          '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080',
          'https://cdn.example/high.m3u8',
        ]),
      )
      .mockResolvedValueOnce(
        playlistResponse([
          '#EXTM3U',
          '#EXTINF:4,',
          'https://cdn.example/seg.ts',
        ]),
      )
      .mockResolvedValueOnce(
        segmentResponse([new Uint8Array(1024)], {}),
      ) as unknown as typeof fetch;

    const untrusted = await getVideoResolutionFromM3u8(
      'https://cdn.example/fake.m3u8',
      directRoute,
      'demo',
    );
    expect(untrusted.quality).toBe('未知');
  });

  it('延迟按首个清单发起到首分片首字节，速度排除首块并在 cancel 之前打点', async () => {
    let now = 1000;
    jest.spyOn(performance, 'now').mockImplementation(() => now);

    const directRoute = {
      useServerProxy: false,
      directManifest: true,
      allowAutoFallback: false,
    };

    // 1. 单块流（排除首块后字节为 0）-> 速度记「未知」，延迟不含后续时间
    global.fetch = jest
      .fn()
      .mockImplementationOnce(async () => {
        now = 1150;
        return playlistResponse([
          '#EXTM3U',
          '#EXTINF:4,',
          'https://cdn.example/seg.ts',
        ]);
      })
      .mockImplementationOnce(async () => {
        now = 1280;
        return {
          ok: true,
          status: 206,
          headers: createHeaders({}),
          body: {
            getReader: () => {
              let readCount = 0;
              return {
                read: async () => {
                  readCount += 1;
                  if (readCount === 1) {
                    now = 1300;
                    return { done: false, value: new Uint8Array(600 * 1024) };
                  }
                  return { done: true, value: undefined };
                },
                cancel: async () => {
                  now += 5000;
                },
              };
            },
          },
        };
      }) as unknown as typeof fetch;

    const singleChunk = await getVideoResolutionFromM3u8(
      'https://cdn.example/single.m3u8',
      directRoute,
      'demo',
    );
    expect(singleChunk.pingTime).toBe(300);
    expect(singleChunk.loadSpeed).toBe('未知');

    // 2. 多块流：首块 128KB 被排除，后续两块合计 512KB 耗时 250ms -> 2.0 MB/s；cancel 延迟 5000ms 不影响速度
    now = 2000;
    const cancelSpy = jest.fn(async () => {
      now += 5000;
    });
    global.fetch = jest
      .fn()
      .mockImplementationOnce(async () => {
        now = 2120;
        return playlistResponse([
          '#EXTM3U',
          '#EXTINF:4,',
          'https://cdn.example/seg2.ts',
        ]);
      })
      .mockImplementationOnce(async () => {
        now = 2250;
        const chunks = [
          { at: 2260, size: 128 * 1024 },
          { at: 2385, size: 256 * 1024 },
          { at: 2510, size: 256 * 1024 },
        ];
        let idx = 0;
        return {
          ok: true,
          status: 206,
          headers: createHeaders({}),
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

    const multiChunk = await getVideoResolutionFromM3u8(
      'https://cdn.example/multi.m3u8',
      directRoute,
      'demo',
    );
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(multiChunk.pingTime).toBe(260);
    expect(multiChunk.loadSpeed).toBe('2.0 MB/s');
  });

  it('开启去广告时测速请求过滤后的正片首片，关闭时请求原始首片', async () => {
    const adPlaylist = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:5.0,',
      'https://cdn.example/preroll-ad/ad-0.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:6.0,',
      'https://cdn.example/content/ep1-0.ts',
      '#EXTINF:6.0,',
      'https://cdn.example/content/ep1-1.ts',
      '#EXT-X-ENDLIST',
    ];
    const directRoute = {
      useServerProxy: false,
      directManifest: true,
      allowAutoFallback: false,
    };

    const runWithAdBlock = async (enabled: boolean) => {
      writeBlockAdEnabled(enabled);
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({
          ...playlistResponse(adPlaylist),
          url: 'https://cdn.example/index.m3u8',
        })
        .mockResolvedValueOnce(
          segmentResponse([new Uint8Array(2048)], {
            'content-range': 'bytes 0-2047/2048',
          }),
        );
      global.fetch = fetchMock as unknown as typeof fetch;
      const result = await getVideoResolutionFromM3u8(
        'https://cdn.example/index.m3u8',
        directRoute,
        'demo',
      );
      return {
        requestedSegment: fetchMock.mock.calls[1][0],
        cachedSampleUrl: takeProbeSegmentSample(result)?.url,
      };
    };

    const blocked = await runWithAdBlock(true);
    expect(blocked.requestedSegment).toBe(
      'https://cdn.example/content/ep1-0.ts',
    );
    expect(blocked.cachedSampleUrl).toBe(
      'https://cdn.example/content/ep1-0.ts',
    );

    const unblocked = await runWithAdBlock(false);
    expect(unblocked.requestedSegment).toBe(
      'https://cdn.example/preroll-ad/ad-0.ts',
    );
  });

  it('AES-128 密钥 403 时 auto 模式回落代理；METHOD=NONE 不请求密钥', async () => {
    // 1. 直连密钥 403 -> auto 回落服务端代理并成功
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ...playlistResponse([
          '#EXTM3U',
          '#EXT-X-KEY:METHOD=AES-128,URI="keys/enc.key"',
          '#EXTINF:4,',
          'seg0.ts',
        ]),
        url: 'https://cdn.example/hls/index.m3u8',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        body: { cancel: async () => undefined },
      })
      // 回落代理后的清单（服务端已改写 key 与 segment 地址）
      .mockResolvedValueOnce({
        ...playlistResponse([
          '#EXTM3U',
          '#EXT-X-KEY:METHOD=AES-128,URI="/api/proxy/key?url=https%3A%2F%2Fcdn.example%2Fhls%2Fkeys%2Fenc.key"',
          '#EXTINF:4,',
          '/api/proxy/segment?url=https%3A%2F%2Fcdn.example%2Fhls%2Fseg0.ts',
        ]),
        url: 'http://localhost/api/proxy/m3u8?url=https%3A%2F%2Fcdn.example%2Fhls%2Findex.m3u8&forceServer=true',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: createHeaders({ 'content-type': 'application/octet-stream' }),
        arrayBuffer: async () => new Uint8Array(16).buffer,
      })
      .mockResolvedValueOnce(
        segmentResponse([new Uint8Array(1024)], {
          'content-type': 'video/mp2t',
        }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      getVideoResolutionFromM3u8(
        'https://cdn.example/hls/index.m3u8',
        {
          useServerProxy: false,
          directManifest: true,
          allowAutoFallback: true,
        },
        'demo',
      ),
    ).resolves.toBeDefined();

    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://cdn.example/hls/keys/enc.key',
    );
    expect(String(fetchMock.mock.calls[2][0])).toContain('forceServer=true');
    expect(String(fetchMock.mock.calls[3][0])).toContain('/api/proxy/key?');
    expect(reportSourceRouteStat).toHaveBeenCalledWith(
      'demo',
      'browser',
      false,
      'primary',
    );
    expect(reportSourceRouteStat).toHaveBeenCalledWith(
      'demo',
      'server',
      true,
      'fallback',
    );

    // 2. METHOD=NONE 不请求密钥
    const noKeyFetch = jest
      .fn()
      .mockResolvedValueOnce(
        playlistResponse([
          '#EXTM3U',
          '#EXT-X-KEY:METHOD=NONE,URI="ignored.key"',
          '#EXTINF:4,',
          'https://cdn.example/seg.ts',
        ]),
      )
      .mockResolvedValueOnce(segmentResponse([new Uint8Array(1024)], {}));
    global.fetch = noKeyFetch as unknown as typeof fetch;

    await getVideoResolutionFromM3u8(
      'https://cdn.example/plain.m3u8',
      {
        useServerProxy: false,
        directManifest: true,
        allowAutoFallback: false,
      },
      'demo',
    );
    expect(noKeyFetch).toHaveBeenCalledTimes(2);
  });

  it('非 #EXTM3U 清单、text/html 或 0 字节分片均判失败', async () => {
    const directRoute = {
      useServerProxy: false,
      directManifest: true,
      allowAutoFallback: false,
    };

    // 非 #EXTM3U 清单
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        playlistResponse(['<html>blocked</html>']),
      ) as unknown as typeof fetch;
    await expect(
      getVideoResolutionFromM3u8(
        'https://cdn.example/not-m3u8.m3u8',
        directRoute,
        'demo',
      ),
    ).rejects.toThrow('Invalid m3u8 playlist');

    // text/html 分片
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        playlistResponse([
          '#EXTM3U',
          '#EXTINF:4,',
          'https://cdn.example/seg.ts',
        ]),
      )
      .mockResolvedValueOnce(
        segmentResponse([new Uint8Array(1024)], {
          'content-type': 'text/html; charset=utf-8',
        }),
      ) as unknown as typeof fetch;
    await expect(
      getVideoResolutionFromM3u8(
        'https://cdn.example/html-seg.m3u8',
        directRoute,
        'demo',
      ),
    ).rejects.toThrow('Invalid segment content type');

    // 0 字节分片
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        playlistResponse([
          '#EXTM3U',
          '#EXTINF:4,',
          'https://cdn.example/seg.ts',
        ]),
      )
      .mockResolvedValueOnce(
        segmentResponse([], { 'content-type': 'video/mp2t' }),
      ) as unknown as typeof fetch;
    await expect(
      getVideoResolutionFromM3u8(
        'https://cdn.example/empty-seg.m3u8',
        directRoute,
        'demo',
      ),
    ).rejects.toThrow('Empty segment response');
  });
});

describe('HLS 测速错误包装保留失败类别', () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.now() + 61_000);
  });
  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
  });
  it.each([408, 504])(
    'HTTP %s 经过真实测速错误包装后显示超时',
    async (status) => {
      const { classifySourceProbeFailure, getSourceProbeFailureLabel } =
        await import('@/features/play/lib/sourceProbeRequestPolicy');
      global.fetch = jest.fn().mockResolvedValue({ ok: false, status });
      const error = await getVideoResolutionFromM3u8(
        'https://cause.example/timeout.m3u8',
        {
          useServerProxy: false,
          directManifest: true,
          allowAutoFallback: false,
        },
        'http-timeout',
      ).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(Error);
      const kind = classifySourceProbeFailure(error);
      expect(kind).toBe('timeout');
      expect(getSourceProbeFailureLabel(kind)).toBe('超时');
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it.each([false, true])(
    '自动回落 %s 时 socket 错误经过真实包装仍为 network',
    async (allowAutoFallback) => {
      const { classifySourceProbeFailure } =
        await import('@/features/play/lib/sourceProbeRequestPolicy');
      global.fetch = jest
        .fn()
        .mockRejectedValue(new TypeError('socket closed'));
      const error = await getVideoResolutionFromM3u8(
        'https://cause.example/test.m3u8',
        {
          useServerProxy: false,
          directManifest: true,
          allowAutoFallback,
        },
        'cause-chain',
      ).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(Error);
      expect(classifySourceProbeFailure(error)).toBe('network');
      expect(fetch).toHaveBeenCalledTimes(allowAutoFallback ? 2 : 1);
    },
  );
});

function tsPacket(pid: number, section: number[]): Uint8Array {
  const packet = new Uint8Array(188).fill(0xff);
  packet.set([0x47, 0x40 | (pid >> 8), pid & 0xff, 0x10, 0x00, ...section]);
  return packet;
}

// PAT 指向 PMT PID 0x100，PMT 声明一个视频流。
function tsSample(streamType: number): Uint8Array {
  const pat = tsPacket(
    0,
    [
      0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00, 0x00, 0x01, 0xe1, 0x00, 0,
      0, 0, 0,
    ],
  );
  const pmt = tsPacket(0x100, [
    0x02,
    0xb0,
    0x12,
    0x00,
    0x01,
    0xc1,
    0x00,
    0x00,
    0xe1,
    0x01,
    0xf0,
    0x00,
    streamType,
    0xe1,
    0x01,
    0xf0,
    0x00,
    0,
    0,
    0,
    0,
  ]);
  const sample = new Uint8Array(188 * 3);
  sample.set(tsPacket(0x11, [0x42]));
  sample.set(pat, 188);
  sample.set(pmt, 376);
  return sample;
}

describe('TS 首片视频编码', () => {
  it.each([
    [0x1b, 'avc'],
    [0x24, 'hevc'],
  ])('PMT 流类型 %s 识别为 %s', (streamType, codec) => {
    expect(detectTsVideoCodec(tsSample(streamType))).toBe(codec);
  });

  it('加密或非 TS 分片不判断编码', () => {
    expect(detectTsVideoCodec(new Uint8Array(188 * 3).fill(0x19))).toBeNull();
  });

  describe('测速按设备能力校验 HEVC', () => {
    const originalFetch = global.fetch;
    afterEach(() => {
      global.fetch = originalFetch;
      delete (window as { MediaSource?: unknown }).MediaSource;
    });

    it.each([
      [false, 'decode'],
      [true, null],
    ])('设备支持 HEVC=%s 时失败类别为 %s', async (supported, kind) => {
      const { classifySourceProbeFailure } =
        await import('@/features/play/lib/sourceProbeRequestPolicy');
      (window as { MediaSource?: unknown }).MediaSource = {
        isTypeSupported: jest.fn(() => supported),
      };
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
          playlistResponse(['#EXTM3U', '#EXTINF:10,', 'seg-0.ts']),
        )
        .mockResolvedValueOnce(
          segmentResponse([tsSample(0x24)], { 'content-type': 'video/mp2t' }),
        );
      const outcome = await getVideoResolutionFromM3u8(
        'https://hevc.example/index.m3u8',
        {
          useServerProxy: false,
          directManifest: true,
          allowAutoFallback: false,
        },
        'hevc-source',
      ).then(
        () => null,
        (error: unknown) => classifySourceProbeFailure(error),
      );
      expect(outcome).toBe(kind);
    });
  });
});
