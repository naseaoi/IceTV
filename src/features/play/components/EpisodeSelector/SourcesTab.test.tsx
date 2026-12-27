import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

import {
  getCompletedProbeInfo,
  isActivelyProbing,
  sortSourcesForDisplay,
  SourcesTab,
  VIDEO_INFO_BATCH_SIZE,
} from '@/features/play/components/EpisodeSelector/SourcesTab';
import {
  buildAutoSwitchSourceKey,
  rankAutoSwitchCandidates,
} from '@/features/play/lib/autoSourceSwitchPolicy';
import {
  type ProbeEntry,
  type VideoInfo,
  resetProbes,
} from '@/features/play/lib/sourceProbeStore';
import {
  type SourceSelectionContext,
  EMPTY_SOURCE_SELECTION_CONTEXT,
} from '@/features/play/lib/sourceRoutePreference';
import { removeStorage } from '@/lib/browser-storage';
import type { SourcePlaybackStat } from '@/lib/source-playback-stats';
import {
  recordSourceWorkFailure,
  SOURCE_WORK_FAILURES_STORAGE_KEY,
} from '@/lib/source-work-failures';
import type { SearchResult } from '@/lib/types';

let mockProbeSnapshot = new Map<string, ProbeEntry>();
const mockGetOrProbe = jest.fn();
let mockSelectionContext: SourceSelectionContext =
  EMPTY_SOURCE_SELECTION_CONTEXT;

jest.mock('@/features/play/lib/sourceProbeStore', () => ({
  ...jest.requireActual('@/features/play/lib/sourceProbeStore'),
  getSnapshot: () => mockProbeSnapshot,
  subscribe: () => () => {},
  getOrProbe: (...args: unknown[]) => mockGetOrProbe(...args),
}));

jest.mock('@/features/play/lib/sourceSelectionContext', () => ({
  peekSourceSelectionContext: () => mockSelectionContext,
}));

let mockSkin: 'spring' | null = null;
jest.mock('@/features/season-skin/components/SeasonSkinProvider', () => ({
  useSeasonSkin: () => ({ skin: mockSkin }),
}));

const mockEmptyHealthSummary = {};
jest.mock('@/features/play/lib/sourceHealthSummary', () => ({
  useSourceHealthSummary: () => ({
    summary: mockEmptyHealthSummary,
    status: 'ready',
    retry: jest.fn(),
  }),
}));

function createSource(partial: Partial<SearchResult>): SearchResult {
  return {
    id: '1',
    title: 'test',
    poster: '',
    episodes: ['ep1'],
    episodes_titles: ['1'],
    source: 'source-a',
    source_name: 'Source A',
    year: '2026',
    ...partial,
  };
}

function createEntry(
  info: VideoInfo,
  source: ProbeEntry['source'] = 'probe',
  previousInfo?: VideoInfo,
): ProbeEntry {
  return {
    info,
    source,
    previousInfo,
    ts: Date.now(),
  };
}

describe('SourcesTab source sorting', () => {
  beforeEach(() => {
    resetProbes();
    removeStorage(SOURCE_WORK_FAILURES_STORAGE_KEY);
    mockSelectionContext = EMPTY_SOURCE_SELECTION_CONTEXT;
  });

  afterEach(() => {
    resetProbes();
    removeStorage(SOURCE_WORK_FAILURES_STORAGE_KEY);
  });

  it('换源查找先显示状态提示，完成后显示空状态', () => {
    const props = { availableSources: [], sourceSearchError: null };
    const { rerender } = render(<SourcesTab {...props} sourceSearchLoading />);
    expect(
      screen.getByRole('status', { name: '搜索中...' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('暂无可用的换源')).toBeNull();
    rerender(<SourcesTab {...props} sourceSearchLoading={false} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('暂无可用的换源')).toBeInTheDocument();
  });

  it('搜索进行中已有可展示源时显示列表并在末尾展示进行中状态，新源到达不打断滚动', () => {
    const first = createSource({
      id: '1',
      source: 'source-a',
      source_name: 'Source A',
    });
    const second = createSource({
      id: '2',
      source: 'source-b',
      source_name: 'Source B',
    });
    const scrollTo = jest.fn();
    const originalScrollTo = HTMLElement.prototype.scrollTo;
    const originalRaf = window.requestAnimationFrame;
    HTMLElement.prototype.scrollTo = scrollTo;
    window.requestAnimationFrame = (cb) => {
      cb(0);
      return 0;
    };
    try {
      const { rerender } = render(
        <SourcesTab
          availableSources={[first]}
          currentSource={first.source}
          currentId={first.id}
          sourceSearchLoading
          sourceSearchError={null}
          isActive
        />,
      );

      expect(screen.getByText('Source A')).toBeInTheDocument();
      expect(screen.queryByRole('status', { name: '搜索中...' })).toBeNull();
      expect(
        screen.getByRole('status', { name: '正在搜索更多源站' }),
      ).toBeInTheDocument();
      const initialScrollCalls = scrollTo.mock.calls.length;

      // 新批次源站到达：追加展示且不再调用 scrollTo 打断用户滚动
      rerender(
        <SourcesTab
          availableSources={[first, second]}
          currentSource={first.source}
          currentId={first.id}
          sourceSearchLoading
          sourceSearchError={null}
          isActive
        />,
      );
      expect(screen.getByText('Source B')).toBeInTheDocument();
      expect(scrollTo).toHaveBeenCalledTimes(initialScrollCalls);

      // 搜索结束后末尾加载态消失
      rerender(
        <SourcesTab
          availableSources={[first, second]}
          currentSource={first.source}
          currentId={first.id}
          sourceSearchLoading={false}
          sourceSearchError={null}
          isActive
        />,
      );
      expect(
        screen.queryByRole('status', { name: '正在搜索更多源站' }),
      ).toBeNull();
    } finally {
      HTMLElement.prototype.scrollTo = originalScrollTo;
      window.requestAnimationFrame = originalRaf;
    }
  });

  it('多线路电影隐藏集数，剧集按最长线路显示集数', () => {
    const movie = createSource({
      episodes: ['a', 'b'],
      episodes_titles: ['正片', '正片'],
      episode_groups: [
        { label: 'A', count: 1 },
        { label: 'B', count: 1 },
      ],
      episode_group_kind: 'lines',
    });
    const props = { sourceSearchLoading: false, sourceSearchError: null };
    const { rerender } = render(
      <SourcesTab {...props} availableSources={[movie]} />,
    );
    expect(screen.getByText(movie.source_name)).toBeInTheDocument();
    expect(screen.queryByText(/\d+ 集/)).toBeNull();
    const series = {
      ...movie,
      episodes: ['a', 'b', 'c'],
      episodes_titles: ['1', '1', '2'],
      episode_groups: [
        { label: 'A', count: 1 },
        { label: 'B', count: 2 },
      ],
    };
    rerender(<SourcesTab {...props} availableSources={[series]} />);
    expect(screen.getByText(/\b2 集/)).toBeInTheDocument();
  });

  it('换源测速一次并发 2 个源站', () => {
    expect(VIDEO_INFO_BATCH_SIZE).toBe(2);
  });

  it('pending 条目使用上一次完成结果参与排序', () => {
    const previousFailure: VideoInfo = {
      quality: '错误',
      loadSpeed: '未知',
      pingTime: 0,
      hasError: true,
    };
    const entry = createEntry(
      { quality: '未知', loadSpeed: '测量中...', pingTime: 0 },
      'pending',
      previousFailure,
    );

    expect(getCompletedProbeInfo(entry)).toBe(previousFailure);
  });

  it('只有拿到并发槽位的条目才处于检测中', () => {
    const queued = createEntry(
      { quality: '未知', loadSpeed: '测量中...', pingTime: 0 },
      'queued',
    );
    const active = createEntry(
      { quality: '未知', loadSpeed: '测量中...', pingTime: 0 },
      'pending',
    );

    expect(isActivelyProbing(queued)).toBe(false);
    expect(isActivelyProbing(active)).toBe(true);
    expect(getCompletedProbeInfo(queued)).toBeUndefined();
  });

  it('失败源重测时保持在成功源之后', () => {
    const failedSource = createSource({
      id: 'failed',
      source: 'source-failed',
      source_name: 'Failed',
    });
    const successSource = createSource({
      id: 'success',
      source: 'source-success',
      source_name: 'Success',
    });
    const failedInfo: VideoInfo = {
      quality: '错误',
      loadSpeed: '未知',
      pingTime: 0,
      hasError: true,
    };
    const successInfo: VideoInfo = {
      quality: '1080p',
      loadSpeed: '1 MB/s',
      pingTime: 40,
    };
    const snapshot = new Map<string, ProbeEntry>([
      [
        'source-failed-failed',
        createEntry(
          { quality: '未知', loadSpeed: '测量中...', pingTime: 0 },
          'pending',
          failedInfo,
        ),
      ],
      ['source-success-success', createEntry(successInfo)],
    ]);

    const sorted = sortSourcesForDisplay(
      [failedSource, successSource],
      snapshot,
    );

    expect(sorted.map((source) => source.id)).toEqual(['success', 'failed']);
  });

  it('速度同档时 1080p 排在 SD 前，同档同画质时低延迟在前', () => {
    const sdFaster = createSource({ id: 'sd', source: 'src-sd' });
    const hdHighPing = createSource({ id: 'hd-slow', source: 'src-hd-slow' });
    const hdLowPing = createSource({ id: 'hd-fast', source: 'src-hd-fast' });
    const hdNoPing = createSource({ id: 'hd-noping', source: 'src-hd-noping' });

    const snapshot = new Map<string, ProbeEntry>([
      [
        'src-sd-sd',
        createEntry({ quality: 'SD', loadSpeed: '1.8 MB/s', pingTime: 100 }),
      ],
      [
        'src-hd-slow-hd-slow',
        createEntry({
          quality: '1080p',
          loadSpeed: '1.7 MB/s',
          pingTime: 3200,
        }),
      ],
      [
        'src-hd-fast-hd-fast',
        createEntry({ quality: '1080p', loadSpeed: '1.1 MB/s', pingTime: 300 }),
      ],
      [
        'src-hd-noping-hd-noping',
        createEntry({
          quality: '1080p',
          loadSpeed: '1.9 MB/s',
          pingTime: Number.NaN,
        }),
      ],
    ]);

    const sorted = sortSourcesForDisplay(
      [sdFaster, hdNoPing, hdHighPing, hdLowPing],
      snapshot,
    );

    expect(sorted.map((item) => item.id)).toEqual([
      'hd-fast',
      'hd-slow',
      'hd-noping',
      'sd',
    ]);
  });

  it('作品近期失败的源即使测速最快也排在同组后面', () => {
    const failedWork = createSource({ id: 'w1', source: 'src-fast-failed' });
    const healthy = createSource({ id: 'w1', source: 'src-slower-ok' });
    recordSourceWorkFailure(failedWork.source, failedWork.id);

    const snapshot = new Map<string, ProbeEntry>([
      [
        'src-fast-failed-w1',
        createEntry({ quality: '4K', loadSpeed: '12 MB/s', pingTime: 50 }),
      ],
      [
        'src-slower-ok-w1',
        createEntry({ quality: '720p', loadSpeed: '512 KB/s', pingTime: 900 }),
      ],
    ]);

    const sorted = sortSourcesForDisplay([failedWork, healthy], snapshot);
    expect(sorted.map((item) => item.source)).toEqual([
      'src-slower-ok',
      'src-fast-failed',
    ]);
  });

  it('本机可靠性档高的源排在更快但档低的源前', () => {
    const now = Date.now();
    const reliable = createSource({ id: '1', source: 'reliable' });
    const neutralFast = createSource({ id: '1', source: 'neutral-fast' });
    const unreliableFast = createSource({ id: '1', source: 'unreliable-fast' });
    const baseStat = {
      startupMs: 400,
      manualSelections: 0,
      lastUsedAt: now,
    };
    const playbackStats = new Map<string, SourcePlaybackStat>([
      ['reliable', { ...baseStat, successes: 4, failures: 0 }],
      ['unreliable-fast', { ...baseStat, successes: 0, failures: 3 }],
    ]);
    const snapshot = new Map<string, ProbeEntry>([
      [
        'reliable-1',
        createEntry({ quality: '720p', loadSpeed: '300 KB/s', pingTime: 900 }),
      ],
      [
        'neutral-fast-1',
        createEntry({ quality: '1080p', loadSpeed: '5 MB/s', pingTime: 120 }),
      ],
      [
        'unreliable-fast-1',
        createEntry({ quality: '4K', loadSpeed: '10 MB/s', pingTime: 50 }),
      ],
    ]);

    const sorted = sortSourcesForDisplay(
      [unreliableFast, neutralFast, reliable],
      snapshot,
      playbackStats,
      EMPTY_SOURCE_SELECTION_CONTEXT,
      now,
    );

    expect(sorted.map((item) => item.source)).toEqual([
      'reliable',
      'neutral-fast',
      'unreliable-fast',
    ]);
  });

  it('面板与自动换源对同一组已测源给出相同相对顺序', () => {
    const sources = [
      createSource({ id: 'w', source: 'work-failed' }),
      createSource({ id: 'w', source: 'unreliable-fast' }),
      createSource({ id: 'w', source: 'sd-same-tier' }),
      createSource({ id: 'w', source: 'hd-high-ping' }),
      createSource({ id: 'w', source: 'hd-low-ping' }),
      createSource({ id: 'w', source: 'server-route' }),
      createSource({ id: 'w', source: 'good-health' }),
      createSource({ id: 'w', source: 'trusted-slow' }),
    ];
    recordSourceWorkFailure('work-failed', 'w');
    // 晚于失败记录取时间，否则跨毫秒时失败落在未来而不生效
    const now = Date.now();

    const infos = new Map<string, VideoInfo>([
      [
        buildAutoSwitchSourceKey('work-failed', 'w'),
        { quality: '4K', loadSpeed: '16 MB/s', pingTime: 20 },
      ],
      [
        buildAutoSwitchSourceKey('unreliable-fast', 'w'),
        { quality: '4K', loadSpeed: '12 MB/s', pingTime: 30 },
      ],
      [
        buildAutoSwitchSourceKey('sd-same-tier', 'w'),
        { quality: 'SD', loadSpeed: '1.8 MB/s', pingTime: 80 },
      ],
      [
        buildAutoSwitchSourceKey('hd-high-ping', 'w'),
        { quality: '1080p', loadSpeed: '1.6 MB/s', pingTime: 2600 },
      ],
      [
        buildAutoSwitchSourceKey('hd-low-ping', 'w'),
        { quality: '1080p', loadSpeed: '1.1 MB/s', pingTime: 220 },
      ],
      [
        buildAutoSwitchSourceKey('server-route', 'w'),
        { quality: '1080p', loadSpeed: '8 MB/s', pingTime: 60 },
      ],
      [
        buildAutoSwitchSourceKey('good-health', 'w'),
        { quality: '720p', loadSpeed: '600 KB/s', pingTime: 800 },
      ],
      [
        buildAutoSwitchSourceKey('trusted-slow', 'w'),
        { quality: '480p', loadSpeed: '200 KB/s', pingTime: 1500 },
      ],
    ]);

    const snapshot = new Map<string, ProbeEntry>(
      Array.from(infos.entries(), ([key, info]) => [
        key,
        { info, source: 'probe', ts: now },
      ]),
    );
    const playbackStats = new Map<string, SourcePlaybackStat>([
      [
        'trusted-slow',
        {
          startupMs: 500,
          successes: 4,
          failures: 0,
          manualSelections: 0,
          lastUsedAt: now,
        },
      ],
      [
        'unreliable-fast',
        {
          startupMs: 500,
          successes: 0,
          failures: 2,
          manualSelections: 0,
          lastUsedAt: now,
        },
      ],
    ]);
    const selectionContext: SourceSelectionContext = {
      proxyModes: { 'server-route': 'server' },
      healthTiers: {
        'good-health': 'good',
        'hd-low-ping': 'normal',
        'hd-high-ping': 'normal',
        'sd-same-tier': 'normal',
        'server-route': 'normal',
      },
    };

    const panelOrder = sortSourcesForDisplay(
      sources,
      snapshot,
      playbackStats,
      selectionContext,
      now,
    ).map((item) => item.source);
    const autoSwitchOrder = rankAutoSwitchCandidates(
      sources,
      infos,
      playbackStats,
      now,
      selectionContext,
    ).map((item) => item.source);

    expect(panelOrder).toEqual(autoSwitchOrder);
    expect(panelOrder).toEqual([
      'trusted-slow',
      'good-health',
      'hd-low-ping',
      'hd-high-ping',
      'sd-same-tier',
      'server-route',
      'unreliable-fast',
      'work-failed',
    ]);
  });
});

describe('SourcesTab probe status', () => {
  const source = createSource({});
  const failure: VideoInfo = {
    quality: '错误',
    loadSpeed: '未知',
    pingTime: 0,
    hasError: true,
  };

  beforeEach(() => {
    mockProbeSnapshot = new Map();
    mockGetOrProbe.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    mockProbeSnapshot = new Map();
  });

  it('添加源站通过 Portal 显示，退出保留选择并在重新打开时重置', async () => {
    const originalFetch = global.fetch;
    const originalResizeObserver = global.ResizeObserver;
    global.ResizeObserver = jest.fn().mockImplementation(() => ({
      observe: jest.fn(),
      unobserve: jest.fn(),
      disconnect: jest.fn(),
    }));
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [source, createSource({ id: '2', source_name: 'Source B' })],
      }),
    });
    try {
      const { container } = render(
        <SourcesTab
          availableSources={[source]}
          currentSource={source.source}
          currentId={source.id}
          onSourceChange={jest.fn()}
          videoTitle='test'
          sourceSearchLoading={false}
          sourceSearchError={null}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: '搜索更多源站' }));
      await screen.findByRole('heading', { name: '选择要添加的源站' });
      expect(container.querySelector('.motion-dialog')).toBeNull();
      expect(
        screen.getByRole('button', { name: /Source A.*已添加/ }),
      ).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: /Source B/ }));
      fireEvent.click(screen.getByRole('button', { name: '取消' }));
      expect(
        screen
          .getByRole('button', { name: '添加 1 个源站' })
          .closest('.motion-dialog'),
      ).toHaveAttribute('data-open', 'false');
      await waitFor(() =>
        expect(
          screen.queryByRole('heading', { name: '选择要添加的源站' }),
        ).toBeNull(),
      );
      fireEvent.click(screen.getByRole('button', { name: '搜索完成' }));
      expect(
        await screen.findByRole('button', { name: '请选择源站' }),
      ).toBeDisabled();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(
        screen
          .getByRole('button', { name: '请选择源站' })
          .closest('.motion-dialog'),
      ).toHaveAttribute('data-open', 'false');
    } finally {
      global.fetch = originalFetch;
      global.ResizeObserver = originalResizeObserver;
    }
  });

  it('标题栏操作统一为靠右小号按钮，搜索更多时原位转圈且保留名称', async () => {
    const originalFetch = global.fetch;
    let finish!: (res: { ok: boolean; json: () => Promise<unknown> }) => void;
    global.fetch = jest.fn().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    try {
      render(
        <SourcesTab
          availableSources={[source]}
          sourceSearchLoading={false}
          sourceSearchError={null}
          videoTitle='test'
          isActive
        />,
      );
      const healthButton = screen.getByRole('button', { name: '源站近况' });
      const searchButton = screen.getByRole('button', { name: '搜索更多源站' });
      expect(healthButton.parentElement).toBe(searchButton.parentElement);
      expect(healthButton.parentElement).toHaveClass(
        'flex',
        'justify-end',
        'gap-1',
      );
      expect(healthButton).toHaveClass(
        'h-7',
        'text-xs',
        'bg-transparent',
        '!px-1.5',
      );
      expect(searchButton).toHaveClass(
        'h-7',
        'text-xs',
        'bg-transparent',
        '!px-1.5',
        '-mr-1.5',
      );
      fireEvent.click(searchButton);
      expect(searchButton).toBeDisabled();
      expect(searchButton).toHaveAttribute('aria-busy', 'true');
      expect(searchButton.querySelector('span')).toHaveClass('opacity-0');
      expect(searchButton.querySelector('svg.ice-spinner')).not.toBeNull();
      expect(screen.getByRole('button', { name: '搜索更多源站' })).toBe(
        searchButton,
      );
      fireEvent.click(searchButton);
      expect(global.fetch).toHaveBeenCalledTimes(1);
      await act(async () => {
        finish({ ok: true, json: async () => ({ results: [] }) });
      });
      expect(searchButton).toBeEnabled();
      expect(searchButton).toHaveAttribute('aria-busy', 'false');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('检测失败时显示红字，并保留不会触发换源的重试入口', () => {
    mockProbeSnapshot.set('source-a-1', createEntry(failure));
    const onSourceChange = jest.fn();
    render(
      <SourcesTab
        availableSources={[source]}
        sourceSearchLoading={false}
        sourceSearchError={null}
        onSourceChange={onSourceChange}
      />,
    );

    expect(screen.getByText('检测失败')).toHaveClass(
      'text-red-600',
      'dark:text-red-400',
    );
    expect(screen.queryByTitle('分辨率')).not.toBeInTheDocument();
    expect(screen.queryByText('0.00s')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('重试'));
    expect(mockGetOrProbe).toHaveBeenCalledWith(
      source,
      expect.objectContaining({ force: true }),
    );
    expect(onSourceChange).not.toHaveBeenCalled();
  });

  it('红色皮肤下检测失败改用灰字加图标，避免与当前线路混淆', () => {
    mockSkin = 'spring';
    mockProbeSnapshot.set('source-a-1', createEntry(failure));
    render(
      <SourcesTab
        availableSources={[source]}
        sourceSearchLoading={false}
        sourceSearchError={null}
      />,
    );
    mockSkin = null;

    const label = screen.getByText('检测失败');
    expect(label.className).not.toMatch(/red|brand/);
    expect(label.querySelector('svg')).not.toBeNull();
  });

  it('繁忙显示检测暂缓而非失败，并允许稍后重试', () => {
    mockProbeSnapshot.set(
      'source-a-1',
      createEntry(
        { quality: '未知', loadSpeed: '未知', pingTime: 0 },
        'deferred',
      ),
    );
    const onSourceChange = jest.fn();
    render(
      <SourcesTab
        availableSources={[source]}
        sourceSearchLoading={false}
        sourceSearchError={null}
        onSourceChange={onSourceChange}
      />,
    );
    expect(screen.getByText('检测暂缓')).toBeInTheDocument();
    expect(screen.queryByText('检测失败')).not.toBeInTheDocument();
    expect(screen.queryByText('0.00s')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('重试'));
    expect(mockGetOrProbe).toHaveBeenCalledWith(
      source,
      expect.objectContaining({ force: true }),
    );
    expect(onSourceChange).not.toHaveBeenCalled();
  });

  it('换源标签不可见时不自动启动检测', () => {
    const { rerender } = render(
      <SourcesTab
        availableSources={[source]}
        sourceSearchLoading={false}
        sourceSearchError={null}
        isActive={false}
      />,
    );
    expect(mockGetOrProbe).not.toHaveBeenCalled();
    rerender(
      <SourcesTab
        availableSources={[source]}
        sourceSearchLoading={false}
        sourceSearchError={null}
        isActive
      />,
    );
    expect(mockGetOrProbe).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      '检测中',
      createEntry(
        { quality: '未知', loadSpeed: '测量中...', pingTime: 0 },
        'pending',
        failure,
      ),
    ],
    [
      '1080p',
      createEntry({ quality: '1080p', loadSpeed: '1 MB/s', pingTime: 40 }),
    ],
  ])('%s 状态不显示失败标识', (status, entry) => {
    mockProbeSnapshot.set('source-a-1', entry);
    render(
      <SourcesTab
        availableSources={[source]}
        sourceSearchLoading={false}
        sourceSearchError={null}
      />,
    );

    expect(screen.getByText(status)).toBeInTheDocument();
    expect(screen.queryByText('检测失败')).not.toBeInTheDocument();
    expect(screen.queryByText('重试')).not.toBeInTheDocument();
  });

  it('尚无检测结果的源站不误标失败', () => {
    render(
      <SourcesTab
        availableSources={[source]}
        sourceSearchLoading={false}
        sourceSearchError={null}
      />,
    );

    expect(screen.queryByText('检测失败')).not.toBeInTheDocument();
    expect(screen.queryByText('重试')).not.toBeInTheDocument();
    expect(screen.queryByTitle('分辨率')).not.toBeInTheDocument();
  });

  it.each(['未知', '', '  ', '错误', 'MP4'])(
    '检测结果 %s 没有分辨率时隐藏分辨率，保留速度和耗时',
    (quality) => {
      mockProbeSnapshot.set(
        'source-a-1',
        createEntry({
          quality,
          loadSpeed: '1 MB/s',
          pingTime: 1422,
        }),
      );
      render(
        <SourcesTab
          availableSources={[source]}
          sourceSearchLoading={false}
          sourceSearchError={null}
        />,
      );

      expect(screen.queryByTitle('分辨率')).not.toBeInTheDocument();
      expect(screen.getByText('1 MB/s')).toBeInTheDocument();
      expect(screen.getByText('1.42s')).toBeInTheDocument();
      expect(screen.queryByText('检测失败')).not.toBeInTheDocument();
    },
  );

  it.each([
    [40, '0.04s'],
    [160, '0.16s'],
    [2503, '2.50s'],
  ])('%i 毫秒以 %s 展示，分辨率保持不变', (pingTime, expected) => {
    mockProbeSnapshot.set(
      'source-a-1',
      createEntry({
        quality: '1080p',
        loadSpeed: '1 MB/s',
        pingTime,
      }),
    );
    render(
      <SourcesTab
        availableSources={[source]}
        sourceSearchLoading={false}
        sourceSearchError={null}
      />,
    );

    expect(screen.getByTitle('分辨率')).toHaveTextContent('1080p');
    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(`${pingTime}ms`)).not.toBeInTheDocument();
    expect(mockProbeSnapshot.get('source-a-1')?.info.pingTime).toBe(pingTime);
  });

  it('检测中不把初始 0 当成已测得的耗时', () => {
    mockProbeSnapshot.set(
      'source-a-1',
      createEntry(
        { quality: '未知', loadSpeed: '测量中...', pingTime: 0 },
        'pending',
      ),
    );
    render(
      <SourcesTab
        availableSources={[source]}
        sourceSearchLoading={false}
        sourceSearchError={null}
      />,
    );

    expect(screen.queryByTitle('分辨率')).not.toBeInTheDocument();
    expect(screen.getByText('检测中')).toBeInTheDocument();
    expect(screen.queryByText('0.00s')).not.toBeInTheDocument();
  });

  it('暂缓未到 retryAt 前重试不可点，到期后恢复可点；后台定时器节流时点击实时放行且回前台立即刷新状态', () => {
    jest.useFakeTimers();
    const visibilitySpy = jest
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');
    try {
      const start = Date.now();
      const retryAt = start + 8000;
      mockProbeSnapshot.set('source-a-1', {
        ...createEntry(
          { quality: '未知', loadSpeed: '未知', pingTime: 0 },
          'deferred',
        ),
        retryAt,
      });
      render(
        <SourcesTab
          availableSources={[source]}
          sourceSearchLoading={false}
          sourceSearchError={null}
        />,
      );
      const retry = screen.getByText('重试');
      expect(retry).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(retry);
      expect(mockGetOrProbe).not.toHaveBeenCalled();

      // 模拟后台标签页定时器被节流未触发，但系统时间已过 retryAt 90 秒
      jest.setSystemTime(retryAt + 90_000);
      expect(retry).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(retry);
      expect(mockGetOrProbe).toHaveBeenCalledTimes(1);
      expect(mockGetOrProbe).toHaveBeenCalledWith(
        source,
        expect.objectContaining({ force: true }),
      );

      // 切回前台触发 visibilitychange，aria-disabled 立即解除
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(retry).not.toHaveAttribute('aria-disabled', 'true');
    } finally {
      visibilitySpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('暂缓到期时定时器自动恢复重试可点状态', () => {
    jest.useFakeTimers();
    try {
      const retryAt = Date.now() + 8000;
      mockProbeSnapshot.set('source-a-1', {
        ...createEntry(
          { quality: '未知', loadSpeed: '未知', pingTime: 0 },
          'deferred',
        ),
        retryAt,
      });
      render(
        <SourcesTab
          availableSources={[source]}
          sourceSearchLoading={false}
          sourceSearchError={null}
        />,
      );
      const retry = screen.getByText('重试');
      expect(retry).toHaveAttribute('aria-disabled', 'true');

      act(() => {
        jest.advanceTimersByTime(8000);
      });
      expect(retry).not.toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(retry);
      expect(mockGetOrProbe).toHaveBeenCalledWith(
        source,
        expect.objectContaining({ force: true }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('当前播放源行不显示无此集，且暂缓状态优先于残留 missingEpisode 显示检测暂缓', () => {
    mockProbeSnapshot.set(
      'source-a-1',
      createEntry(
        {
          quality: '未知',
          loadSpeed: '未知',
          pingTime: 0,
          missingEpisode: true,
        },
        'probe',
      ),
    );
    const second = createSource({
      id: '2',
      source: 'source-b',
      source_name: 'Source B',
    });
    mockProbeSnapshot.set('source-b-2', {
      ...createEntry(
        {
          quality: '未知',
          loadSpeed: '未知',
          pingTime: 0,
          missingEpisode: true,
        },
        'deferred',
        {
          quality: '未知',
          loadSpeed: '未知',
          pingTime: 0,
          missingEpisode: true,
        },
      ),
      retryAt: Date.now() + 5000,
    });

    render(
      <SourcesTab
        availableSources={[source, second]}
        currentSource={source.source}
        currentId={source.id}
        sourceSearchLoading={false}
        sourceSearchError={null}
      />,
    );

    expect(screen.queryByText('无此集')).not.toBeInTheDocument();
    expect(screen.getByText('检测暂缓')).toBeInTheDocument();
  });

  it('重测进行中保留旧分辨率与耗时展示', () => {
    mockProbeSnapshot.set(
      'source-a-1',
      createEntry(
        { quality: '未知', loadSpeed: '测量中...', pingTime: 0 },
        'pending',
        { quality: '1080p', loadSpeed: '2 MB/s', pingTime: 320 },
      ),
    );
    render(
      <SourcesTab
        availableSources={[source]}
        sourceSearchLoading={false}
        sourceSearchError={null}
      />,
    );

    expect(screen.getByText('检测中')).toBeInTheDocument();
    expect(screen.getByTitle('分辨率')).toHaveTextContent('1080p');
    expect(screen.getByText('0.32s')).toBeInTheDocument();
  });
});

it('搜索更多失败就地重试，已有源站保留', async () => {
  const original = global.fetch;
  global.fetch = jest
    .fn()
    .mockRejectedValueOnce(new Error('failed'))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [] }) });
  try {
    render(
      <SourcesTab
        availableSources={[createSource({})]}
        sourceSearchLoading={false}
        sourceSearchError={null}
        isActive
        videoTitle='作品'
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '搜索更多源站' }));
    fireEvent.click(await screen.findByRole('button', { name: '重试' }));
    await screen.findByRole('button', { name: '搜索完成' });
    expect(global.fetch).toHaveBeenCalledTimes(2);
  } finally {
    global.fetch = original;
  }
});
