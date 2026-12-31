import { act, fireEvent, render, screen } from '@testing-library/react';

import type { CardAction } from '@/components/card-actions/actions';
import { CardInteractionProvider } from '@/components/CardInteractionProvider';
import VideoCard from '@/components/VideoCard';
import { WatchRecordContext } from '@/components/watch-record-context';
import {
  warmupDanmakuForNavigation,
  warmupDanmakuSearchForNavigation,
} from '@/features/play/lib/danmaku/navigation-warmup';
import {
  deleteFavorite,
  getFavoriteForWork,
  saveFavorite,
  setFavoriteTracking,
  setPlayRecordTracking,
} from '@/lib/db.client';
import { showToast } from '@/lib/toast';
import type { SearchResult } from '@/lib/types';

const mockPush = jest.fn();

jest.mock('@/lib/video-prefetch', () => ({
  ...jest.requireActual('@/lib/video-prefetch'),
  warmupForPlayback: jest.fn(),
  warmupSearchForTitle: jest.fn(),
}));

jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
  dismissToast: jest.fn(),
}));

jest.mock('@/components/card-actions/CardActionOverlay', () => ({
  __esModule: true,
  default: ({ isOpen, actions }: { isOpen: boolean; actions: CardAction[] }) =>
    isOpen ? (
      <div role='menu'>
        {actions.map((action) => (
          <button
            key={action.id}
            type='button'
            role='menuitem'
            disabled={action.disabled}
            onClick={() => void action.onClick()}
          >
            {action.label}
          </button>
        ))}
      </div>
    ) : null,
}));
jest.mock('@/components/CoverImage', () => ({
  __esModule: true,
  default: ({ alt }: { alt: string }) => <div aria-label={alt} />,
}));
jest.mock('@/components/modals/ConfirmModal', () => ({
  __esModule: true,
  default: ({
    isOpen,
    onConfirm,
  }: {
    isOpen: boolean;
    onConfirm: () => Promise<void>;
  }) =>
    isOpen ? (
      <button onClick={() => void onConfirm()}>确认取消收藏</button>
    ) : null,
}));
jest.mock('@/features/play/lib/danmaku/navigation-warmup', () => ({
  warmupDanmakuForNavigation: jest.fn(),
  warmupDanmakuSearchForNavigation: jest.fn(),
}));
jest.mock('@/hooks/useLongPress', () => ({
  useLongPress: () => ({}),
}));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ prefetch: jest.fn(), push: mockPush }),
}));
jest.mock('@/lib/db.client', () => ({
  ...jest.requireActual('@/lib/db.client'),
  getAllFavorites: jest.fn().mockResolvedValue({}),
  subscribeToDataUpdates: jest.fn(() => jest.fn()),
  getFavoriteForWork: jest.fn(),
  saveFavorite: jest.fn(),
  deleteFavorite: jest.fn(),
  setPlayRecordTracking: jest.fn(),
  setFavoriteTracking: jest.fn(),
}));

function result(source: string, id: string): SearchResult {
  return {
    id,
    source,
    source_name: `${source} 资源`,
    title: '三体',
    poster: `https://img.example/${source}.jpg`,
    episodes: ['1', '2', '3'],
    episodes_titles: ['1', '2', '3'],
    year: '2023',
  };
}

function renderAggregateCard(
  openWatchRecord = jest.fn(),
  lead = result('alpha', '1'),
) {
  render(
    <WatchRecordContext.Provider value={openWatchRecord}>
      <CardInteractionProvider>
        <VideoCard
          from='search'
          isAggregate
          title='三体'
          year='2023'
          poster='https://img.example/poster.jpg'
          episodes={3}
          source_names={['alpha 资源', 'beta 资源', 'alpha 资源']}
          aggregateGroup={[lead, result('beta', '2')]}
        />
      </CardInteractionProvider>
    </WatchRecordContext.Provider>,
  );
}

async function openMenu() {
  await act(async () => {
    fireEvent.contextMenu(screen.getByText('三体'));
  });
}

describe('VideoCard 多源聚合搜索结果', () => {
  beforeEach(() => {
    jest.mocked(showToast).mockClear();
    jest.mocked(getFavoriteForWork).mockReset();
    jest.mocked(saveFavorite).mockReset();
    jest.mocked(deleteFavorite).mockReset();
  });

  it('年份与去重后的来源数显示在标题下方', () => {
    jest.mocked(getFavoriteForWork).mockResolvedValue(null);
    renderAggregateCard();

    const subtitle = screen.getByText('2023 · 2 个源');
    expect(subtitle).toHaveAttribute('data-card-subtitle');
    expect(subtitle).toHaveAttribute('title', 'alpha 资源、beta 资源');
  });

  it('按作品身份查询收藏状态，收藏到排序第一的源', async () => {
    jest.mocked(getFavoriteForWork).mockResolvedValue(null);
    jest.mocked(saveFavorite).mockResolvedValue('alpha+1');
    renderAggregateCard();

    await openMenu();
    expect(getFavoriteForWork).toHaveBeenCalledWith({
      key: 'alpha+1',
      title: '三体',
      year: '2023',
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '加入收藏' }));
    });
    expect(saveFavorite).toHaveBeenCalledWith(
      'alpha',
      '1',
      expect.objectContaining({
        title: '三体',
        source_name: 'alpha 资源',
        year: '2023',
        cover: 'https://img.example/poster.jpg',
        total_episodes: 3,
      }),
    );
    expect(showToast).toHaveBeenCalledWith('已加入收藏', 'success');
  });

  it('首源集数未知时收藏传 0，不借用聚合卡片的集数', async () => {
    jest.mocked(getFavoriteForWork).mockResolvedValue(null);
    jest.mocked(saveFavorite).mockResolvedValue('alpha+1');
    renderAggregateCard(undefined, {
      ...result('alpha', '1'),
      episodes: [],
      episodes_titles: [],
    });
    await openMenu();
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '加入收藏' }));
    });
    expect(saveFavorite).toHaveBeenCalledWith(
      'alpha',
      '1',
      expect.objectContaining({ total_episodes: 0 }),
    );
  });

  it('作品已在其他源收藏时显示取消收藏，并删除实际收藏键', async () => {
    jest.mocked(getFavoriteForWork).mockResolvedValue({
      key: 'gamma+9',
    } as Awaited<ReturnType<typeof getFavoriteForWork>>);
    renderAggregateCard();

    await openMenu();
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '取消收藏' }));
    });
    expect(deleteFavorite).toHaveBeenCalledWith('gamma', '9');
    expect(showToast).toHaveBeenCalledWith('已取消收藏', 'success');
    expect(saveFavorite).not.toHaveBeenCalled();
  });

  it('标记评分以排序第一的源为目标', async () => {
    jest.mocked(getFavoriteForWork).mockResolvedValue(null);
    const openWatchRecord = jest.fn();
    renderAggregateCard(openWatchRecord);

    await openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: '标记评分' }));
    expect(openWatchRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'alpha',
        id: '1',
        sourceName: 'alpha 资源',
        title: '三体',
        year: '2023',
      }),
    );
  });
});

it('收藏列表取消收藏等待确认，移除后不重复提示', async () => {
  jest.clearAllMocks();
  render(
    <CardInteractionProvider>
      <VideoCard from='favorite' source='src' id='1' title='三体' />
    </CardInteractionProvider>,
  );
  await openMenu();
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: '取消收藏' }));
  });
  expect(showToast).not.toHaveBeenCalled();
  expect(deleteFavorite).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '确认取消收藏' }));
  });
  expect(deleteFavorite).toHaveBeenCalledWith('src', '1');
  expect(showToast).not.toHaveBeenCalled();
});

it('心形收藏按钮保持静默', async () => {
  jest.clearAllMocks();
  render(
    <CardInteractionProvider>
      <VideoCard from='playrecord' source='src' id='1' title='三体' />
    </CardInteractionProvider>,
  );
  await openMenu();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '收藏' }));
  });
  expect(saveFavorite).toHaveBeenCalled();
  expect(showToast).not.toHaveBeenCalled();
});

it.each([true, false])(
  '视频卡片菜单追更状态 %s 的成功反馈',
  async (trackingEnabled) => {
    jest.clearAllMocks();
    jest
      .mocked(setPlayRecordTracking)
      .mockResolvedValueOnce({ tracking_enabled: !trackingEnabled } as Awaited<
        ReturnType<typeof setPlayRecordTracking>
      >);
    render(
      <CardInteractionProvider>
        <VideoCard
          from='playrecord'
          source='src'
          id='1'
          title='三体'
          trackingEnabled={trackingEnabled}
        />
      </CardInteractionProvider>,
    );
    await openMenu();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('menuitem', {
          name: trackingEnabled ? '取消追更' : '开启追更',
        }),
      );
    });
    expect(showToast).toHaveBeenCalledWith(
      trackingEnabled ? '已取消追更' : '已开启追更',
      'success',
    );
  },
);

it.each([
  ['favorite', setFavoriteTracking, setPlayRecordTracking],
  ['record', setPlayRecordTracking, setFavoriteTracking],
] as const)(
  '收藏卡片按追更归属 %s 切换追更',
  async (trackingTarget, called, untouched) => {
    jest.clearAllMocks();
    jest
      .mocked(called)
      .mockResolvedValueOnce({ tracking_enabled: false } as never);
    render(
      <CardInteractionProvider>
        <VideoCard
          from='favorite'
          source='src'
          id='1'
          title='三体'
          trackingTarget={trackingTarget}
        />
      </CardInteractionProvider>,
    );
    await openMenu();
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '取消追更' }));
    });
    expect(called).toHaveBeenCalledWith('src', '1', false);
    expect(untouched).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('已取消追更', 'success');
    expect(screen.queryByRole('menuitem', { name: '开启追更' })).not.toBeNull();
  },
);

it('目录或直播收藏不提供追更', async () => {
  jest.clearAllMocks();
  render(
    <CardInteractionProvider>
      <VideoCard from='favorite' source='douban' id='1' title='三体' />
    </CardInteractionProvider>,
  );
  await openMenu();
  expect(screen.queryByRole('menuitem', { name: /追更/ })).toBeNull();
});

describe('点击播放交接竖版提示', () => {
  beforeEach(() => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: true });
    mockPush.mockClear();
  });

  it.each([true, false])('聚合卡片通过 URL 传递提示 %s', (portraitHint) => {
    render(
      <CardInteractionProvider>
        <VideoCard
          from='search'
          isAggregate
          title='三体'
          aggregateGroup={[result('short', '1'), result('manju', '2')]}
          portraitHint={portraitHint}
        />
      </CardInteractionProvider>,
    );
    fireEvent.mouseEnter(screen.getByText('三体'));
    fireEvent.focus(screen.getByText('三体'));
    expect(mockPush).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('三体'));
    const url = new URL(mockPush.mock.calls[0][0], 'http://localhost');
    expect(url.searchParams.get('portrait')).toBe(portraitHint ? '1' : null);
  });

  it.each([true, false])('固定源卡片通过 URL 传递提示 %s', (portraitHint) => {
    render(
      <CardInteractionProvider>
        <VideoCard
          from='search'
          source='src'
          id='1'
          title='三体'
          portraitHint={portraitHint}
        />
      </CardInteractionProvider>,
    );
    fireEvent.click(screen.getByText('三体'));
    const url = new URL(mockPush.mock.calls[0][0], 'http://localhost');
    expect(url.searchParams.get('source')).toBe('src');
    expect(url.searchParams.get('portrait')).toBe(portraitHint ? '1' : null);
  });

  it('标题入口传递提示', () => {
    render(
      <CardInteractionProvider>
        <VideoCard from='douban' title='三体' portraitHint />
      </CardInteractionProvider>,
    );
    fireEvent.click(screen.getByText('三体'));
    const url = new URL(mockPush.mock.calls[0][0], 'http://localhost');
    expect(url.searchParams.get('portrait')).toBe('1');
    expect(url.searchParams.get('source')).toBeNull();
  });

  it('直播入口保持直播 URL', () => {
    render(
      <CardInteractionProvider>
        <VideoCard
          from='favorite'
          origin='live'
          source='live_src'
          id='live_1'
          title='三体'
          portraitHint
        />
      </CardInteractionProvider>,
    );
    fireEvent.click(screen.getByText('三体'));
    const url = new URL(mockPush.mock.calls[0][0], 'http://localhost');
    expect(url.pathname).toBe('/live');
    expect(url.searchParams.has('portrait')).toBe(false);
  });

  it('分类信息晚到后更新 URL，菜单播放同样传递提示', async () => {
    const card = (hint: boolean) => (
      <CardInteractionProvider>
        <VideoCard
          from='search'
          source='short'
          id='1'
          title='三体'
          portraitHint={hint}
        />
      </CardInteractionProvider>
    );
    const { rerender } = render(card(false));
    rerender(card(true));
    await openMenu();
    expect(mockPush).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: '立即播放' }));
    const url = new URL(mockPush.mock.calls[0][0], 'http://localhost');
    expect(url.searchParams.get('portrait')).toBe('1');
  });
});

describe('已知分类的弹幕入口预热', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    window.matchMedia = jest.fn().mockReturnValue({ matches: true });
    document.cookie =
      'auth_meta=' + encodeURIComponent(JSON.stringify({ username: 'tester' }));
    jest.mocked(warmupDanmakuForNavigation).mockClear();
    jest.mocked(warmupDanmakuSearchForNavigation).mockClear();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    document.cookie = 'auth_meta=; Max-Age=0';
  });

  it.each([
    { aggregate: false, labels: ['短剧'], expected: false },
    { aggregate: false, labels: ['AI漫剧'], expected: false },
    { aggregate: false, labels: ['国产剧'], expected: true },
    { aggregate: false, labels: [''], expected: true },
    { aggregate: true, labels: ['短剧', '漫剧'], expected: false },
    { aggregate: true, labels: ['短剧', '国产剧'], expected: true },
    { aggregate: true, labels: ['短剧', ''], expected: true },
  ])(
    '聚合=$aggregate 分类=$labels 时预热=$expected',
    ({ aggregate, labels, expected }) => {
      const group = labels.map((type_name, i) => ({
        ...result('src', String(i + 1)),
        type_name,
        episodes: [],
      }));
      render(
        <CardInteractionProvider>
          <VideoCard
            from='search'
            source={aggregate ? undefined : 'src'}
            id={aggregate ? undefined : '1'}
            title='三体'
            isAggregate={aggregate}
            aggregateGroup={group}
            portraitHint
          />
        </CardInteractionProvider>,
      );
      const title = screen.getByText('三体');
      fireEvent.mouseEnter(title);
      act(() => jest.advanceTimersByTime(200));
      fireEvent.click(title);
      expect(warmupDanmakuSearchForNavigation).toHaveBeenCalledTimes(
        expected ? 1 : 0,
      );
      expect(warmupDanmakuForNavigation).toHaveBeenCalledTimes(
        expected ? 1 : 0,
      );
    },
  );

  it('分类频道标签晚到后重新判断预热，竖版提示保持独立', () => {
    const card = (categoryLabels: string) => (
      <CardInteractionProvider>
        <VideoCard
          from='search'
          source='src'
          id='1'
          title='三体'
          categoryLabels={categoryLabels}
        />
      </CardInteractionProvider>
    );
    const { rerender } = render(card(''));
    rerender(card('电视剧,短剧'));
    const title = screen.getByText('三体');
    fireEvent.mouseEnter(title);
    act(() => jest.advanceTimersByTime(200));
    fireEvent.click(title);
    expect(warmupDanmakuSearchForNavigation).not.toHaveBeenCalled();
    expect(warmupDanmakuForNavigation).not.toHaveBeenCalled();
  });

  it('同一候选的分类晚到后重新判断预热', () => {
    const card = (type_name: string) => (
      <CardInteractionProvider>
        <VideoCard
          from='search'
          source='src'
          id='1'
          title='三体'
          aggregateGroup={[{ ...result('src', '1'), type_name, episodes: [] }]}
        />
      </CardInteractionProvider>
    );
    const { rerender } = render(card(''));
    rerender(card('短剧'));
    const title = screen.getByText('三体');
    fireEvent.mouseEnter(title);
    act(() => jest.advanceTimersByTime(200));
    fireEvent.click(title);
    expect(warmupDanmakuSearchForNavigation).not.toHaveBeenCalled();
    expect(warmupDanmakuForNavigation).not.toHaveBeenCalled();
  });
});

describe('单搜索结果交接详情', () => {
  it.each([false, true])('懒解析=%s 时仅普通源写起播快照', async (lazy) => {
    const { readDetailSnapshot } =
      await import('@/features/play/lib/detailSnapshot');
    localStorage.clear();
    const detail = result('single-source', 'single-id');
    if (lazy) detail.episodes = ['icetv-lazy://giri/playGV1-1-1/'];
    render(
      <CardInteractionProvider>
        <VideoCard
          from='search'
          source={detail.source}
          id={detail.id}
          title={detail.title}
          year={detail.year}
          aggregateGroup={[detail]}
        />
      </CardInteractionProvider>,
    );
    fireEvent.click(screen.getByText('三体'));
    expect(readDetailSnapshot(detail.source, detail.id)).toEqual(
      lazy ? null : detail,
    );
  });
});

it('搜索卡片默认带入场动画，关闭入场动画时不加 animate-fade-in', () => {
  const { container: withAnim, rerender } = render(
    <CardInteractionProvider>
      <VideoCard
        from='search'
        source='src'
        id='1'
        title='默认搜索卡片'
        episodes={1}
      />
    </CardInteractionProvider>,
  );
  expect(withAnim.firstElementChild).toHaveClass('animate-fade-in');

  // 挂载后重渲染并关闭 animateEntrance，不移除已有动画类名，避免打断播到一半的入场动画
  rerender(
    <CardInteractionProvider>
      <VideoCard
        from='search'
        animateEntrance={false}
        source='src'
        id='1'
        title='默认搜索卡片'
        episodes={2}
      />
    </CardInteractionProvider>,
  );
  expect(withAnim.firstElementChild).toHaveClass('animate-fade-in');

  const { container: withoutAnim } = render(
    <CardInteractionProvider>
      <VideoCard
        from='search'
        animateEntrance={false}
        source='src'
        id='2'
        title='分类源站卡片'
      />
    </CardInteractionProvider>,
  );
  expect(withoutAnim.firstElementChild).not.toHaveClass('animate-fade-in');
});

it('聚合卡片冷读收藏失败保留未知，重新打开菜单重读', async () => {
  jest.clearAllMocks();
  jest
    .mocked(getFavoriteForWork)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(null);
  renderAggregateCard();
  await openMenu();
  const action = screen.getByRole('menuitem', { name: '加入收藏' });
  expect(action).toBeDisabled();
  fireEvent.click(action);
  expect(saveFavorite).not.toHaveBeenCalled();
  expect(deleteFavorite).not.toHaveBeenCalled();
  await openMenu();
  expect(getFavoriteForWork).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('menuitem', { name: '加入收藏' })).toBeEnabled();
});
