import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

import { SourcesTab } from '@/features/play/components/EpisodeSelector/SourcesTab';
import {
  getOrProbe,
  getSnapshot,
  holdBackgroundSourceProbes,
  releaseBackgroundSourceProbes,
  resetProbes,
  writeSourcePlaybackFailure,
} from '@/features/play/lib/sourceProbeStore';
import { probeVodEpisodeUrl } from '@/features/play/lib/vodProbe';
import type { SearchResult } from '@/lib/types';

jest.mock('@/features/play/lib/vodProbe', () => ({
  probeVodEpisodeUrl: jest.fn(),
}));
jest.mock('@/lib/proxy-modes', () => ({
  getProxyModes: jest.fn().mockResolvedValue({}),
  getSourcePlaybackRoute: jest.fn().mockReturnValue({
    useServerProxy: false,
    directManifest: true,
    allowAutoFallback: false,
  }),
}));
jest.mock('@/lib/source-route-stats.client', () => ({
  reportSourcePlayOutcome: jest.fn(),
  reportSourceRouteStat: jest.fn(),
}));
jest.mock('@/features/play/lib/sourceSelectionContext', () => ({
  peekSourceSelectionContext: () => ({ proxyModes: {}, healthTiers: {} }),
}));

const source: SearchResult = {
  id: '1',
  source: 'candidate',
  source_name: '候选源',
  title: 'test',
  episodes: ['https://example.test/ep1.m3u8'],
  episodes_titles: ['1'],
  poster: '',
  year: '2026',
};
const info = { quality: '1080p', loadSpeed: '1 MB/s', pingTime: 20 };

function renderPanel() {
  return render(
    <SourcesTab
      availableSources={[source]}
      currentSource='playing'
      currentId='other'
      videoTitle='test'
      sourceSearchLoading={false}
      sourceSearchError={null}
      isActive
    />,
  );
}

const originalScrollTo = HTMLElement.prototype.scrollTo;
beforeAll(() => {
  HTMLElement.prototype.scrollTo = jest.fn();
});
afterAll(() => {
  HTMLElement.prototype.scrollTo = originalScrollTo;
});

beforeEach(() => {
  releaseBackgroundSourceProbes();
  resetProbes();
  jest.clearAllMocks();
  jest.mocked(probeVodEpisodeUrl).mockResolvedValue(info);
});
afterEach(() => releaseBackgroundSourceProbes());

it('起播期间打开面板只排队，放行后自动执行测速', async () => {
  holdBackgroundSourceProbes();
  renderPanel();
  expect(getSnapshot().get('candidate-1')?.source).toBe('queued');
  expect(screen.queryByText('检测中')).toBeNull();
  expect(probeVodEpisodeUrl).not.toHaveBeenCalled();
  await act(async () => {
    releaseBackgroundSourceProbes();
    await Promise.resolve();
  });
  expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(1);
  expect(getSnapshot().get('candidate-1')?.source).toBe('probe');
});

it('暂缓期间切到候选源后，排队测速不会再请求当前源', async () => {
  holdBackgroundSourceProbes();
  const view = renderPanel();
  view.rerender(
    <SourcesTab
      availableSources={[source]}
      currentSource={source.source}
      currentId={source.id}
      videoTitle='test'
      sourceSearchLoading={false}
      sourceSearchError={null}
      isActive
    />,
  );
  await act(async () => releaseBackgroundSourceProbes());
  expect(probeVodEpisodeUrl).not.toHaveBeenCalled();
});

it('初始化目标集在途时打开面板不重复下载，沿用源级测速', async () => {
  let finish!: (value: typeof info) => void;
  const probe = jest.fn(
    () =>
      new Promise<typeof info>((resolve) => {
        finish = resolve;
      }),
  );
  const task = getOrProbe(source, {
    foreground: true,
    probeIdentity: 'ep2',
    probe,
  });
  await Promise.resolve();
  renderPanel();
  expect(screen.getByText('检测中')).toBeInTheDocument();
  expect(probeVodEpisodeUrl).not.toHaveBeenCalled();
  await act(async () => {
    finish(info);
    await task;
  });
  expect(probe).toHaveBeenCalledTimes(1);
  expect(probeVodEpisodeUrl).not.toHaveBeenCalled();
  expect(screen.getByText('1 MB/s')).toBeInTheDocument();
});

it('离线打开面板不会反复触发测速，恢复联网后自动检测', async () => {
  const onLineSpy = jest
    .spyOn(navigator, 'onLine', 'get')
    .mockReturnValue(false);
  try {
    renderPanel();
    await act(async () => {
      await Promise.resolve();
    });
    expect(probeVodEpisodeUrl).not.toHaveBeenCalled();
    expect(getSnapshot().has('candidate-1')).toBe(false);

    onLineSpy.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(1);
  } finally {
    onLineSpy.mockRestore();
  }
});

it('saveData 开启时不自动检测', async () => {
  const originalConnection = (navigator as Navigator & { connection?: unknown })
    .connection;
  Object.defineProperty(navigator, 'connection', {
    configurable: true,
    value: { saveData: true },
  });
  try {
    renderPanel();
    await act(async () => {
      await Promise.resolve();
    });
    expect(probeVodEpisodeUrl).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: originalConnection,
    });
  }
});

it('特殊源 episodes 为空在 currentEpisodeIndex=1 时拉详情并测第 2 集', async () => {
  const originalFetch = global.fetch;
  const detail: SearchResult = {
    id: '2',
    source: 'giri',
    source_name: 'Giri',
    title: 'test',
    episodes: [
      'https://example.test/giri-ep1.m3u8',
      'https://example.test/giri-ep2.m3u8',
    ],
    episodes_titles: ['第1集', '第2集'],
    poster: '',
    year: '2026',
  };
  const activeDetail: SearchResult = {
    ...detail,
    source: 'playing',
    id: 'other',
  };
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => detail,
  }) as unknown as typeof fetch;

  try {
    await act(async () => {
      render(
        <SourcesTab
          availableSources={[{ ...detail, episodes: [], episodes_titles: [] }]}
          activeDetail={activeDetail}
          currentSource='playing'
          currentId='other'
          currentEpisodeIndex={1}
          videoTitle='test'
          sourceSearchLoading={false}
          sourceSearchError={null}
          isActive
        />,
      );
      await Promise.resolve();
    });
    expect(probeVodEpisodeUrl).toHaveBeenCalledWith(
      'https://example.test/giri-ep2.m3u8',
      expect.anything(),
      'giri',
      expect.any(AbortSignal),
    );
    expect(screen.getByText('1 MB/s')).toBeInTheDocument();
  } finally {
    global.fetch = originalFetch;
  }
});

it('候选源缺当前集显示无此集且不上报 outcome', async () => {
  const { reportSourcePlayOutcome } = jest.requireMock(
    '@/lib/source-route-stats.client',
  ) as { reportSourcePlayOutcome: jest.Mock };
  const activeDetail: SearchResult = {
    ...source,
    source: 'playing',
    id: 'other',
    episodes: ['https://example.test/a1.m3u8', 'https://example.test/a2.m3u8'],
    episodes_titles: ['第1集', '第2集'],
  };

  await act(async () => {
    render(
      <SourcesTab
        availableSources={[source]}
        activeDetail={activeDetail}
        currentSource='playing'
        currentId='other'
        currentEpisodeIndex={1}
        videoTitle='test'
        sourceSearchLoading={false}
        sourceSearchError={null}
        isActive
      />,
    );
    await Promise.resolve();
  });

  expect(screen.getByText('无此集')).toBeInTheDocument();
  expect(screen.queryByText('检测失败')).toBeNull();
  expect(screen.queryByText('0.00s')).toBeNull();
  expect(reportSourcePlayOutcome).not.toHaveBeenCalled();
});

it('面板卸载后中止其发起的在途测速', async () => {
  let observedSignal: AbortSignal | undefined;
  jest
    .mocked(probeVodEpisodeUrl)
    .mockImplementation((_url, _route, _source, signal) => {
      observedSignal = signal;
      return new Promise((_, reject) => {
        signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    });

  const view = renderPanel();
  await act(async () => {
    for (let i = 0; i < 10 && !observedSignal; i += 1) {
      await Promise.resolve();
    }
  });
  expect(observedSignal).toBeDefined();
  expect(observedSignal?.aborted).toBe(false);

  view.unmount();
  await act(async () => {
    await Promise.resolve();
  });
  expect(observedSignal?.aborted).toBe(true);
});

it('单源手动重试排队中的条目显示排队中', async () => {
  const releases: Array<() => void> = [];
  jest.mocked(probeVodEpisodeUrl).mockImplementation(
    () =>
      new Promise((resolve) => {
        releases.push(() => resolve(info));
      }),
  );
  const sources = ['s1', 's2', 's3'].map((id) => ({
    ...source,
    id,
    source: id,
    source_name: `源 ${id}`,
  }));
  writeSourcePlaybackFailure('s3', 's3', 'network');

  await act(async () => {
    render(
      <SourcesTab
        availableSources={sources}
        currentSource='playing'
        currentId='other'
        videoTitle='test'
        sourceSearchLoading={false}
        sourceSearchError={null}
        isActive
      />,
    );
    await Promise.resolve();
  });
  await act(async () => {
    fireEvent.click(screen.getByText('重试'));
    await Promise.resolve();
  });
  expect(screen.getByText('排队中')).toBeInTheDocument();
  await act(async () => {
    for (let round = 0; round < 5; round += 1) {
      while (releases.length > 0) {
        releases.splice(0).forEach((fn) => fn());
      }
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
  });
});

it('切集时普通源自动非 force 重测新集，懒解析源保持第 1 集不重测', async () => {
  const normalSource: SearchResult = {
    ...source,
    id: 'norm',
    source: 'normal-src',
    source_name: '普通源',
    episodes: ['https://example.test/n1.m3u8', 'https://example.test/n2.m3u8'],
    episodes_titles: ['第1集', '第2集'],
  };
  const lazySource: SearchResult = {
    ...source,
    id: 'lazy',
    source: 'lazy-src',
    source_name: '懒解析源',
    episodes: [
      'icetv-lazy://giri/playGV1-1-1/',
      'icetv-lazy://giri/playGV1-1-2/',
    ],
    episodes_titles: ['第1集', '第2集'],
  };
  const activeDetail: SearchResult = {
    ...normalSource,
    id: 'other',
    source: 'playing',
  };

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <SourcesTab
        availableSources={[normalSource, lazySource]}
        activeDetail={activeDetail}
        currentSource='playing'
        currentId='other'
        currentEpisodeIndex={0}
        videoTitle='test'
        sourceSearchLoading={false}
        sourceSearchError={null}
        isActive
      />,
    );
    await Promise.resolve();
  });
  expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(2);
  expect(probeVodEpisodeUrl).toHaveBeenCalledWith(
    'https://example.test/n1.m3u8',
    expect.anything(),
    'normal-src',
    expect.any(AbortSignal),
  );
  expect(probeVodEpisodeUrl).toHaveBeenCalledWith(
    'icetv-lazy://giri/playGV1-1-1/',
    expect.anything(),
    'lazy-src',
    expect.any(AbortSignal),
  );

  jest.mocked(probeVodEpisodeUrl).mockClear();
  await act(async () => {
    view.rerender(
      <SourcesTab
        availableSources={[normalSource, lazySource]}
        activeDetail={activeDetail}
        currentSource='playing'
        currentId='other'
        currentEpisodeIndex={1}
        videoTitle='test'
        sourceSearchLoading={false}
        sourceSearchError={null}
        isActive
      />,
    );
    await Promise.resolve();
  });
  expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(1);
  expect(probeVodEpisodeUrl).toHaveBeenCalledWith(
    'https://example.test/n2.m3u8',
    expect.anything(),
    'normal-src',
    expect.any(AbortSignal),
  );
});

it('StrictMode 挂载清理再重挂载后仍完成自动检测，条目不被删', async () => {
  await act(async () => {
    render(
      <React.StrictMode>
        <SourcesTab
          availableSources={[source]}
          currentSource='playing'
          currentId='other'
          videoTitle='test'
          sourceSearchLoading={false}
          sourceSearchError={null}
          isActive
        />
      </React.StrictMode>,
    );
    await Promise.resolve();
  });
  expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(1);
  expect(getSnapshot().get('candidate-1')?.source).toBe('probe');
  expect(screen.getByText('1 MB/s')).toBeInTheDocument();
});

it('切到第06集后仅含第06-28集的源自动重测成功，切到该源播放时不显示无此集', async () => {
  const giri: SearchResult = {
    ...source,
    id: '25524',
    source: 'giri',
    source_name: 'Giri资源',
    episodes: Array.from(
      { length: 28 },
      (_, i) => `https://example.test/g-${i + 1}.m3u8`,
    ),
    episodes_titles: Array.from({ length: 28 }, (_, i) =>
      String(i + 1).padStart(2, '0'),
    ),
  };
  const bdzy: SearchResult = {
    ...source,
    id: '1111',
    source: 'bdzy',
    source_name: '百度资源',
    episodes: Array.from(
      { length: 23 },
      (_, i) => `https://example.test/bd-${i + 6}.m3u8`,
    ),
    episodes_titles: Array.from(
      { length: 23 },
      (_, i) => `第${String(i + 6).padStart(2, '0')}集`,
    ),
  };

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <SourcesTab
        availableSources={[giri, bdzy]}
        activeDetail={giri}
        currentSource='giri'
        currentId='25524'
        currentEpisodeIndex={1}
        videoTitle='葬送的芙莉莲'
        sourceSearchLoading={false}
        sourceSearchError={null}
        isActive
      />,
    );
    await Promise.resolve();
  });
  expect(screen.getByText('无此集')).toBeInTheDocument();
  expect(probeVodEpisodeUrl).not.toHaveBeenCalled();

  // 切到第 06 集（下标 5）-> 自动重测 bdzy 第06集（下标 0）并成功
  await act(async () => {
    view.rerender(
      <SourcesTab
        availableSources={[giri, bdzy]}
        activeDetail={giri}
        currentSource='giri'
        currentId='25524'
        currentEpisodeIndex={5}
        videoTitle='葬送的芙莉莲'
        sourceSearchLoading={false}
        sourceSearchError={null}
        isActive
      />,
    );
    await Promise.resolve();
  });
  expect(probeVodEpisodeUrl).toHaveBeenCalledWith(
    'https://example.test/bd-6.m3u8',
    expect.anything(),
    'bdzy',
    expect.any(AbortSignal),
  );
  expect(screen.queryByText('无此集')).toBeNull();
  expect(screen.getByText('1 MB/s')).toBeInTheDocument();

  // 若 bdzy 在第 02 集被标 missingEpisode 后直接切到 bdzy 播放，当前源行不得显示「无此集」且清除条目
  resetProbes();
  await getOrProbe(bdzy, { resolveEpisodeIndex: () => null });
  expect(getSnapshot().get('bdzy-1111')?.info.missingEpisode).toBe(true);
  await act(async () => {
    view.rerender(
      <SourcesTab
        availableSources={[giri, bdzy]}
        activeDetail={bdzy}
        currentSource='bdzy'
        currentId='1111'
        currentEpisodeIndex={0}
        videoTitle='葬送的芙莉莲'
        sourceSearchLoading={false}
        sourceSearchError={null}
        isActive
      />,
    );
    await Promise.resolve();
  });
  expect(screen.queryByText('无此集')).toBeNull();
  expect(getSnapshot().has('bdzy-1111')).toBe(false);
});

it('流式分批到达时不重复测速已在途或已测源，仅测新到达的源', async () => {
  const first: SearchResult = {
    ...source,
    id: '1',
    source: 'fast',
    source_name: '快源',
    episodes: ['https://example.test/fast.m3u8'],
  };
  const second: SearchResult = {
    ...source,
    id: '2',
    source: 'slow',
    source_name: '慢源',
    episodes: ['https://example.test/slow.m3u8'],
  };
  let releaseFirst!: () => void;
  jest.mocked(probeVodEpisodeUrl).mockImplementation((url) => {
    if (url === first.episodes[0]) {
      return new Promise((resolve) => {
        releaseFirst = () => resolve(info);
      });
    }
    return Promise.resolve(info);
  });

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <SourcesTab
        availableSources={[first]}
        currentSource='playing'
        currentId='other'
        videoTitle='test'
        sourceSearchLoading
        sourceSearchError={null}
        isActive
      />,
    );
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(1);
  expect(probeVodEpisodeUrl).toHaveBeenCalledWith(
    first.episodes[0],
    expect.anything(),
    'fast',
    expect.any(AbortSignal),
  );

  // 第二批到达时，已在途的 fast 不重复测速，仅新增测 slow
  await act(async () => {
    view.rerender(
      <SourcesTab
        availableSources={[first, second]}
        currentSource='playing'
        currentId='other'
        videoTitle='test'
        sourceSearchLoading
        sourceSearchError={null}
        isActive
      />,
    );
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(2);
  expect(probeVodEpisodeUrl).toHaveBeenLastCalledWith(
    second.episodes[0],
    expect.anything(),
    'slow',
    expect.any(AbortSignal),
  );

  await act(async () => {
    releaseFirst();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(2);
  view.unmount();
});

it('普通源测速进行中切集，旧请求完成后只补测最终目标集', async () => {
  const series = {
    ...source,
    episodes: [
      'https://example.test/1.m3u8',
      'https://example.test/2.m3u8',
      'https://example.test/3.m3u8',
    ],
    episodes_titles: ['1', '2', '3'],
  };
  let finish!: () => void;
  jest.mocked(probeVodEpisodeUrl).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(info);
      }),
  );
  const panel = (index: number) => (
    <SourcesTab
      availableSources={[series]}
      currentSource='playing'
      currentId='other'
      currentEpisodeIndex={index}
      sourceSearchLoading
      sourceSearchError={null}
      isActive
    />
  );
  const view = render(panel(0));
  await act(async () => undefined);
  view.rerender(panel(1));
  view.rerender(panel(2));
  expect(probeVodEpisodeUrl).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(
    jest.mocked(probeVodEpisodeUrl).mock.calls.map(([url]) => url),
  ).toEqual([series.episodes[0], series.episodes[2]]);
  expect(getSnapshot().get('candidate-1')?.episodeIndex).toBe(2);
});
