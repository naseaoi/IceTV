import type { DragEndEvent } from '@dnd-kit/core';
import { useSortable } from '@dnd-kit/sortable';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import type { AdminAlert } from '@/features/admin/lib/admin-alerts';
import { adminGet, adminPost } from '@/features/admin/lib/api';
import { showToast } from '@/lib/toast';
import type { AdminConfig } from '@/types/admin';

import CategoryConfig from './CategoryConfigTab';
import LiveSourceConfig from './LiveSourceConfigTab';
import { SOURCE_ROW_COLUMNS } from './video-source/sourceRowColumns';
import VideoSourceConfig from './VideoSourceConfigTab';

let mockOnDragEnd: (event: DragEndEvent) => void;

const mockRouter = { push: jest.fn(), replace: jest.fn() };
let mockSearchParams = new URLSearchParams();
let mockAlerts: AdminAlert[] = [];
const mockRefreshAlerts = jest.fn();
jest.mock('@/features/admin/components/AdminAlertsProvider', () => ({
  useAdminAlerts: () => mockAlerts,
  useRefreshAdminAlerts: () => mockRefreshAlerts,
}));
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  usePathname: () => '/admin',
  useSearchParams: () => mockSearchParams,
}));
jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
  dismissToast: jest.fn(),
}));

jest.mock('@dnd-kit/core', () => ({
  ...jest.requireActual('@dnd-kit/core'),
  DndContext: ({
    children,
    onDragEnd,
  }: {
    children: ReactNode;
    onDragEnd: typeof mockOnDragEnd;
  }) => {
    mockOnDragEnd = onDragEnd;
    return <>{children}</>;
  },
  closestCenter: jest.fn(),
  PointerSensor: jest.fn(),
  TouchSensor: jest.fn(),
  useSensor: jest.fn(),
  useSensors: jest.fn(),
}));

jest.mock('@dnd-kit/sortable', () => ({
  arrayMove: jest.requireActual('@dnd-kit/sortable').arrayMove,
  SortableContext: ({ children }: { children: ReactNode }) => <>{children}</>,
  verticalListSortingStrategy: jest.fn(),
  useSortable: jest.fn(() => ({
    attributes: { role: 'button', tabIndex: 0 },
    listeners: {},
    setNodeRef: jest.fn(),
    transform: null,
    transition: undefined,
  })),
}));

jest.mock('@/features/admin/lib/api', () => ({
  adminGet: jest.fn(),
  adminPost: jest.fn(),
}));

const config = {
  SourceConfig: [
    {
      name: 'Alpha 视频',
      key: 'video-first',
      api: 'https://first.test/api',
      detail: 'https://detail.test/catalog',
      from: 'custom',
    },
    {
      name: 'Beta 视频',
      key: 'video-second',
      api: 'https://second.test/api',
      from: 'custom',
    },
  ],
  LiveConfig: [
    {
      name: 'Alpha 直播',
      key: 'live-first',
      url: 'https://first.test/playlist.m3u',
      from: 'custom',
    },
    {
      name: 'Beta 直播',
      key: 'live-second',
      url: 'https://second.test/playlist.m3u',
      from: 'custom',
    },
  ],
  CustomCategories: [
    { name: 'Alpha 分类', query: 'Popular', type: 'movie', from: 'custom' },
    { query: 'Classic', type: 'tv', from: 'custom' },
  ],
} as AdminConfig;

const cases = [
  {
    label: '视频源',
    Component: VideoSourceConfig,
    first: 'Alpha 视频',
    second: 'Beta 视频',
    firstId: 'video-first',
    secondId: 'video-second',
    queries: [' ALPHA ', ' VIDEO-FIRST ', ' FIRST.TEST ', ' DETAIL.TEST '],
    sharedQuery: 'video-',
  },
  {
    label: '直播源',
    Component: LiveSourceConfig,
    first: 'Alpha 直播',
    second: 'Beta 直播',
    firstId: 'live-first',
    secondId: 'live-second',
    queries: [' ALPHA ', ' LIVE-FIRST ', ' FIRST.TEST '],
    sharedQuery: 'live-',
  },
  {
    label: '分类',
    Component: CategoryConfig,
    first: 'Alpha 分类',
    second: 'Classic',
    firstId: 'Popular:movie',
    secondId: 'Classic:tv',
    queries: [' ALPHA ', ' POPULAR '],
    sharedQuery: 'a',
  },
];

beforeEach(() => {
  jest.clearAllMocks();
  (adminGet as jest.Mock).mockResolvedValue({ stats: [], days: 7, items: [] });
});

it('视频源表头与每个源行共用固定列和断点', async () => {
  let container: HTMLElement;
  await act(async () => {
    ({ container } = render(
      <VideoSourceConfig config={config} refreshConfig={jest.fn()} />,
    ));
  });
  const list = container!.querySelector('[data-list="source-list"]')!;
  for (const key of [
    'quality',
    'usage',
    'routes',
    'mode',
    'enabled',
    'more',
  ] as const) {
    const columns = list.querySelectorAll(`[data-source-column="${key}"]`);
    expect(columns).toHaveLength(config.SourceConfig.length + 1);
    columns.forEach((column) =>
      expect(column).toHaveClass(...SOURCE_ROW_COLUMNS[key].split(' ')),
    );
  }
});

it('视频源检测完成后重新读取质量并刷新告警', async () => {
  const originalEventSource = global.EventSource;
  let connection: {
    onmessage: ((event: { data: string }) => void) | null;
    close: jest.Mock;
  };
  global.EventSource = jest.fn().mockImplementation(() => {
    connection = { onmessage: null, close: jest.fn() };
    return connection;
  }) as unknown as typeof EventSource;
  try {
    await act(async () => {
      render(<VideoSourceConfig config={config} refreshConfig={jest.fn()} />);
    });
    const healthCalls = () =>
      (adminGet as jest.Mock).mock.calls.filter(([url]) =>
        url.includes('/source-health'),
      ).length;
    expect(healthCalls()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Alpha 视频 的操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '检测' }));
    fireEvent.change(screen.getByPlaceholderText('请输入搜索关键词'), {
      target: { value: '动画' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '开始检测' }));
    });
    await act(async () => {
      connection!.onmessage!({ data: JSON.stringify({ type: 'complete' }) });
    });
    expect(healthCalls()).toBe(2);
    expect(mockRefreshAlerts).toHaveBeenCalledTimes(1);
    expect(connection!.close).toHaveBeenCalledTimes(1);
  } finally {
    global.EventSource = originalEventSource;
  }
});

it('分类报告失败可重试，待处理筛选包含停用源站分类且不影响管理入口', async () => {
  const categoryConfig: AdminConfig = {
    ...config,
    CustomCategories: [
      ...config.CustomCategories,
      {
        name: '异常短剧',
        type: 'source',
        query: 'a:1',
        from: 'custom',
        disabled: true,
      },
      { name: '正常短剧', type: 'source', query: 'a:2', from: 'custom' },
    ],
  };
  (adminGet as jest.Mock).mockRejectedValueOnce(
    new Error('backend unavailable'),
  );
  await act(async () => {
    render(
      <CategoryConfig config={categoryConfig} refreshConfig={jest.fn()} />,
    );
  });
  expect(screen.getByRole('alert')).toHaveTextContent('读取分类运行状态失败');
  expect(screen.getByRole('button', { name: '添加分类' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '异常短剧 的操作' })).toBeEnabled();
  (adminGet as jest.Mock).mockResolvedValueOnce({
    days: 7,
    items: [
      {
        query: 'a:1',
        level: 'empty',
        score: 20,
        total: 3,
        okCount: 0,
        emptyCount: 3,
        errorCount: 0,
        availability: 1,
        avgLatencyMs: 20,
        lastContentDate: null,
        daily: [],
      },
      {
        query: 'a:2',
        level: 'normal',
        score: 70,
        total: 3,
        okCount: 3,
        emptyCount: 0,
        errorCount: 0,
        availability: 1,
        avgLatencyMs: 20,
        lastContentDate: null,
        daily: [],
      },
    ],
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
  });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '筛选分类状态' }));
  fireEvent.click(screen.getByRole('option', { name: '待处理' }));
  const list = within(screen.getByRole('list', { name: '分类列表' }));
  expect(list.getByText('异常短剧')).toBeInTheDocument();
  expect(list.getAllByRole('listitem')).toHaveLength(1);
  expect(list.getByRole('switch')).not.toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: '全选当前分类' }));
  expect(list.getByRole('checkbox', { name: '选择 异常短剧' })).toBeChecked();
  expect(screen.getByText('已选 1 个分类')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
  fireEvent.click(screen.getByRole('menuitem', { name: '启用' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
  });
  expect(adminPost).toHaveBeenCalledWith(
    '/api/admin/category',
    {
      action: 'batch_enable',
      categories: [{ type: 'source', query: 'a:1' }],
    },
    '操作失败',
  );
});

it('待处理首次失败在列表内重试，加载与空结果使用相同槽位', async () => {
  (adminGet as jest.Mock).mockRejectedValueOnce(new Error('unavailable'));
  await act(async () => {
    render(<CategoryConfig config={config} refreshConfig={jest.fn()} />);
  });
  fireEvent.click(screen.getByRole('button', { name: '筛选分类状态' }));
  fireEvent.click(screen.getByRole('option', { name: '待处理' }));
  const list = within(screen.getByRole('list', { name: '分类列表' }));
  const failure = list.getByRole('alert');
  expect(failure).toHaveTextContent('读取分类运行状态失败');
  expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(1);
  let resolve!: (report: unknown) => void;
  (adminGet as jest.Mock).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  fireEvent.click(list.getByRole('button', { name: '重试' }));
  const loading = list.getByRole('status', { name: '加载中' });
  expect(
    screen.queryByRole('button', { name: '重试' }),
  ).not.toBeInTheDocument();
  await act(async () => {
    resolve({ days: 7, items: [] });
  });
  const empty = list.getByText('没有匹配的分类').parentElement!;
  for (const token of ['min-h-64', 'px-4', 'py-8']) {
    expect(failure).toHaveClass(token);
    expect(loading).toHaveClass(token);
    expect(empty).toHaveClass(token);
  }
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

describe.each(cases)('$label列表搜索', (testCase) => {
  const { Component, label, first, second, firstId, secondId } = testCase;

  async function renderTab() {
    await act(async () => {
      render(<Component config={config} refreshConfig={jest.fn()} />);
    });
    return screen.getByRole('searchbox', { name: `搜索${label}` });
  }

  it.each(testCase.queries)(
    '按字段匹配并忽略大小写和首尾空格：%s',
    async (query) => {
      const search = await renderTab();
      expect(screen.getByText(first)).toBeInTheDocument();
      expect(screen.getByText(second)).toBeInTheDocument();

      fireEvent.change(search, { target: { value: query } });

      expect(screen.getByText(first)).toBeInTheDocument();
      expect(screen.queryByText(second)).not.toBeInTheDocument();
      expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    },
  );

  it('在列表内展示空状态，清除搜索恢复全部行', async () => {
    const search = await renderTab();
    fireEvent.change(search, { target: { value: 'no-match' } });

    const list = screen.getByRole('list', { name: `${label}列表` });
    expect(within(list).getByText(`没有匹配的${label}`)).toBeInTheDocument();
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    if (label === '视频源') {
      expect(
        screen.getByRole('checkbox', { name: '全选当前视频源' }),
      ).toBeDisabled();
    }

    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(screen.getByText(first)).toBeInTheDocument();
    expect(screen.getByText(second)).toBeInTheDocument();
  });

  it('筛选期间禁用手柄且忽略排序事件，清除后恢复排序', async () => {
    const search = await renderTab();
    fireEvent.change(search, { target: { value: testCase.sharedQuery } });

    for (const handle of screen.getAllByRole('button', { name: /拖动排序/ })) {
      expect(handle).toHaveAttribute('aria-disabled', 'true');
      expect(handle).toHaveAttribute('tabindex', '-1');
      expect(handle).toHaveClass('cursor-not-allowed');
    }
    expect(useSortable).toHaveBeenCalledWith({ id: firstId, disabled: true });
    expect(useSortable).toHaveBeenCalledWith({ id: secondId, disabled: true });

    const event = {
      active: { id: firstId },
      over: { id: secondId },
    } as DragEndEvent;
    act(() => mockOnDragEnd(event));
    expect(
      screen.queryByRole('button', { name: '保存排序' }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(first);

    fireEvent.change(search, { target: { value: '   ' } });
    expect(useSortable).toHaveBeenCalledWith({ id: firstId, disabled: false });
    expect(
      screen.getByRole('button', { name: `拖动排序 ${first}` }),
    ).toHaveAttribute('aria-disabled', 'false');
    act(() => mockOnDragEnd(event));
    expect(
      screen.getByRole('button', { name: '保存排序' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(second);
  });
});

describe.each(cases.filter(({ label }) => label !== '视频源'))(
  '$label状态筛选',
  ({ Component, label, first, second, firstId, secondId }) => {
    const filteredConfig = {
      ...config,
      LiveConfig: config.LiveConfig!.map((item, index) => ({
        ...item,
        disabled: index === 1,
      })),
      CustomCategories: config.CustomCategories.map((item, index) => ({
        ...item,
        disabled: index === 1,
      })),
    };
    const choose = (value: string) => {
      fireEvent.click(screen.getByRole('button', { name: `筛选${label}状态` }));
      fireEvent.click(screen.getByRole('option', { name: value }));
    };
    const visible = () =>
      within(screen.getByRole('list', { name: `${label}列表` }));

    it('启停状态与关键词取交集，清除搜索保留状态', async () => {
      await act(async () => {
        render(<Component config={filteredConfig} refreshConfig={jest.fn()} />);
      });
      const initialReadCount = (adminGet as jest.Mock).mock.calls.length;
      expect(visible().getAllByRole('listitem')).toHaveLength(2);
      choose('已启用');
      expect(visible().getByText(first)).toBeInTheDocument();
      expect(visible().queryByText(second)).not.toBeInTheDocument();
      expect(screen.getByText('共 1 个')).toBeInTheDocument();
      choose('已禁用');
      expect(visible().getByText(second)).toBeInTheDocument();
      expect(visible().queryByText(first)).not.toBeInTheDocument();

      const search = screen.getByRole('searchbox', { name: `搜索${label}` });
      fireEvent.change(search, { target: { value: second.toUpperCase() } });
      expect(visible().getByText(second)).toBeInTheDocument();
      fireEvent.change(search, { target: { value: first } });
      expect(visible().getByText(`没有匹配的${label}`)).toBeInTheDocument();
      expect(screen.getByText('共 0 个')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
      expect(visible().getByText(second)).toBeInTheDocument();
      expect(visible().queryByText(first)).not.toBeInTheDocument();
      choose('全部状态');
      expect(visible().getAllByRole('listitem')).toHaveLength(2);
      expect(adminGet).toHaveBeenCalledTimes(initialReadCount);
      expect(adminPost).not.toHaveBeenCalled();
    });

    it('缺省状态视为启用，仅状态筛选无结果时显示查找空状态', async () => {
      await act(async () => {
        render(<Component config={config} refreshConfig={jest.fn()} />);
      });
      choose('已启用');
      expect(visible().getAllByRole('listitem')).toHaveLength(2);
      choose('已禁用');
      expect(visible().getByText(`没有匹配的${label}`)).toBeInTheDocument();
    });

    it('状态筛选禁用拖拽并忽略排序事件，全部状态恢复排序', async () => {
      await act(async () => {
        render(<Component config={config} refreshConfig={jest.fn()} />);
      });
      choose('已启用');
      for (const handle of visible().getAllByRole('button', {
        name: /拖动排序/,
      })) {
        expect(handle).toHaveAttribute('aria-disabled', 'true');
        expect(handle).toHaveAttribute('tabindex', '-1');
      }
      expect(useSortable).toHaveBeenCalledWith({ id: firstId, disabled: true });
      expect(useSortable).toHaveBeenCalledWith({
        id: secondId,
        disabled: true,
      });
      const event = {
        active: { id: firstId },
        over: { id: secondId },
      } as DragEndEvent;
      act(() => mockOnDragEnd(event));
      expect(visible().getAllByRole('listitem')[0]).toHaveTextContent(first);
      expect(
        screen.queryByRole('button', { name: '保存排序' }),
      ).not.toBeInTheDocument();

      const search = screen.getByRole('searchbox', { name: `搜索${label}` });
      fireEvent.change(search, { target: { value: 'a' } });
      choose('全部状态');
      expect(
        visible().getByRole('button', { name: `拖动排序 ${first}` }),
      ).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
      expect(
        visible().getByRole('button', { name: `拖动排序 ${first}` }),
      ).toHaveAttribute('aria-disabled', 'false');
      act(() => mockOnDragEnd(event));
      expect(visible().getAllByRole('listitem')[0]).toHaveTextContent(second);
      expect(
        screen.getByRole('button', { name: '保存排序' }),
      ).toBeInTheDocument();
    });
  },
);

describe('视频源状态与线路组合筛选', () => {
  const filteredConfig = {
    ...config,
    SourceConfig: [
      ...config.SourceConfig,
      {
        name: '自动源',
        key: 'auto',
        api: 'https://auto.test',
        from: 'custom',
        proxyMode: 'auto',
      },
      {
        name: '直连源',
        key: 'browser',
        api: 'https://browser.test',
        from: 'custom',
        proxyMode: 'browser',
        disabled: true,
      },
      {
        name: '代理源',
        key: 'server',
        api: 'https://server.test',
        from: 'custom',
        proxyMode: 'server',
        disabled: true,
      },
    ],
  } as AdminConfig;
  const choose = (dimension: string, label: string) => {
    fireEvent.click(screen.getByRole('button', { name: dimension }));
    fireEvent.click(screen.getByRole('option', { name: label }));
  };
  const visible = () =>
    within(screen.getByRole('list', { name: '视频源列表' }));

  it.each([
    ['自动', ['Alpha 视频', 'Beta 视频', '自动源']],
    ['直连', ['直连源']],
    ['代理', ['代理源']],
  ])('按%s线路匹配，缺省线路视为自动', async (label, names) => {
    await act(async () => {
      render(
        <VideoSourceConfig config={filteredConfig} refreshConfig={jest.fn()} />,
      );
    });
    choose('筛选视频源线路', label as string);
    expect(visible().getAllByRole('listitem')).toHaveLength(names.length);
    for (const name of names)
      expect(visible().getByText(name)).toBeInTheDocument();
    expect(screen.getByText(`共 ${names.length} 个`)).toBeInTheDocument();
    for (const handle of visible().getAllByRole('button', {
      name: /拖动排序/,
    })) {
      expect(handle).toHaveAttribute('aria-disabled', 'true');
    }
    choose('筛选视频源线路', '全部线路');
    expect(visible().getAllByRole('listitem')).toHaveLength(5);
    expect(
      visible().getByRole('button', { name: '拖动排序 Alpha 视频' }),
    ).toHaveAttribute('aria-disabled', 'false');
  });

  it('状态与线路取交集，清除搜索保留条件并锁定拖拽', async () => {
    await act(async () => {
      render(
        <VideoSourceConfig config={filteredConfig} refreshConfig={jest.fn()} />,
      );
    });
    choose('筛选视频源状态', '已禁用');
    expect(visible().getAllByRole('listitem')).toHaveLength(2);
    choose('筛选视频源线路', '代理');
    expect(visible().getAllByRole('listitem')).toHaveLength(1);
    expect(visible().getByText('代理源')).toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: '搜索视频源' });
    fireEvent.change(search, { target: { value: 'nothing' } });
    expect(visible().getByText('没有匹配的视频源')).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: '全选当前视频源' }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(visible().getByText('代理源')).toBeInTheDocument();
    choose('筛选视频源线路', '全部线路');
    act(() =>
      mockOnDragEnd({
        active: { id: 'browser' },
        over: { id: 'server' },
      } as DragEndEvent),
    );
    expect(visible().getAllByRole('listitem')[0]).toHaveTextContent('直连源');
    expect(
      screen.queryByRole('button', { name: '保存排序' }),
    ).not.toBeInTheDocument();
    choose('筛选视频源状态', '全部状态');
    expect(
      visible().getByRole('button', { name: '拖动排序 直连源' }),
    ).toHaveAttribute('aria-disabled', 'false');
  });

  it('待清理沿用健康等级并与线路取交集', async () => {
    jest.mocked(adminGet).mockImplementation(async (url) =>
      url.includes('source-health')
        ? {
            items: ['browser', 'server'].map((source) => ({
              source,
              tier: 'poor',
              score: 20,
              searchAttempts: 0,
              searchAvailability: null,
              avgSearchLatencyMs: null,
              playReporterDays: 0,
              playSuccessRate: null,
              smoothReporterDays: 0,
              smoothAccounts: 0,
              smoothRate: null,
              stallRatio: null,
              stallsPer10Min: null,
              smoothWatchMs: 0,
              smoothBreakdown: [],
              lastOkDate: null,
              daily: [],
            })),
          }
        : { stats: [] },
    );
    await act(async () => {
      render(
        <VideoSourceConfig config={filteredConfig} refreshConfig={jest.fn()} />,
      );
    });
    choose('筛选视频源状态', '待清理');
    choose('筛选视频源线路', '直连');
    expect(visible().getAllByRole('listitem')).toHaveLength(1);
    expect(visible().getByText('直连源')).toBeInTheDocument();
    choose('筛选视频源线路', '自动');
    expect(visible().getByText('没有匹配的视频源')).toBeInTheDocument();
  });
});

it('视频源全选和取消全选只影响可见行，并保留隐藏行的选择', async () => {
  await act(async () => {
    render(<VideoSourceConfig config={config} refreshConfig={jest.fn()} />);
  });
  const search = screen.getByRole('searchbox', { name: '搜索视频源' });
  const selectAll = screen.getByRole('checkbox', { name: '全选当前视频源' });

  fireEvent.change(search, { target: { value: 'Alpha' } });
  fireEvent.click(selectAll);
  fireEvent.change(search, { target: { value: '' } });
  expect(selectAll).not.toBeChecked();
  expect(screen.getAllByRole('checkbox')[1]).toBeChecked();
  expect(screen.getAllByRole('checkbox')[2]).not.toBeChecked();

  fireEvent.change(search, { target: { value: 'Beta' } });
  fireEvent.click(selectAll);
  expect(selectAll).toBeChecked();
  expect(screen.getByText('已选 2 个视频源')).toBeVisible();
  fireEvent.click(selectAll);
  fireEvent.change(search, { target: { value: '' } });
  expect(screen.getAllByRole('checkbox')[1]).toBeChecked();
  expect(screen.getAllByRole('checkbox')[2]).not.toBeChecked();
  expect(screen.getByText('已选 1 个视频源')).toBeVisible();

  const batchBar = screen.getByRole('region', { name: '批量操作' });
  fireEvent.click(within(batchBar).getByRole('button', { name: '取消选择' }));
  expect(screen.getAllByRole('checkbox')[1]).not.toBeChecked();
  expect(
    screen.queryByRole('region', { name: '批量操作' }),
  ).not.toBeInTheDocument();
});

it('直播源刷新完成后通过轻提示反馈', async () => {
  jest.mocked(adminPost).mockResolvedValueOnce({ refreshed: 2, failed: [] });
  const refreshConfig = jest.fn().mockResolvedValue(undefined);
  render(<LiveSourceConfig config={config} refreshConfig={refreshConfig} />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '刷新直播源' }));
  });
  expect(adminPost).toHaveBeenCalledWith(
    '/api/admin/live/refresh',
    {},
    '刷新失败',
  );
  expect(refreshConfig).toHaveBeenCalledTimes(1);
  expect(showToast).toHaveBeenCalledWith('直播源已刷新', 'success');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it.each([
  [
    { refreshed: 1, failed: [{ key: 'b', name: '乙' }] },
    '已刷新 1 个直播源，1 个失败：乙',
    'error',
  ],
  [
    { refreshed: 0, failed: [{ key: 'b', name: '乙' }] },
    '已刷新 0 个直播源，1 个失败：乙',
    'error',
  ],
  [
    { refreshed: 0, failed: [], liveDisabled: true },
    '直播未开启，已跳过刷新',
    'info',
  ],
])('直播刷新按结果反馈 %#', async (result, message, type) => {
  jest.mocked(adminPost).mockResolvedValueOnce(result);
  render(<LiveSourceConfig config={config} refreshConfig={jest.fn()} />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '刷新直播源' }));
  });
  expect(showToast).toHaveBeenCalledTimes(1);
  expect(showToast).toHaveBeenCalledWith(message, type);
});

describe('视频源批量拖动排序', () => {
  const groupConfig = {
    ...config,
    SourceConfig: ['a', 'b', 'c', 'd'].map((key) => ({
      key,
      name: `源${key.toUpperCase()}`,
      api: `https://${key}.test/api`,
      disabled: false,
      from: 'config',
    })),
  } as AdminConfig;
  const order = () =>
    screen
      .getAllByRole('listitem')
      .map((row) => row.getAttribute('data-source-key'));
  const drag = (active: string, over: string) =>
    act(() =>
      mockOnDragEnd({
        active: { id: active },
        over: { id: over },
      } as DragEndEvent),
    );

  beforeEach(async () => {
    await act(async () => {
      render(
        <VideoSourceConfig config={groupConfig} refreshConfig={jest.fn()} />,
      );
    });
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 源A' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 源C' }));
  });

  it('拖动任一勾选行时其余勾选行按原顺序跟随到落点', () => {
    drag('a', 'd');
    expect(order()).toEqual(['b', 'd', 'a', 'c']);
    drag('c', 'b');
    expect(order()).toEqual(['a', 'c', 'b', 'd']);
  });

  it('拖动未勾选行只移动该行', () => {
    drag('d', 'a');
    expect(order()).toEqual(['d', 'a', 'b', 'c']);
  });
});

describe.each(cases)(
  '$label排序草稿',
  ({ Component, label, first, firstId, secondId }) => {
    const drag = (active: string, over: string) =>
      act(() =>
        mockOnDragEnd({
          active: { id: active },
          over: { id: over },
        } as DragEndEvent),
      );
    const firstRow = () =>
      within(screen.getByRole('list', { name: `${label}列表` })).getAllByRole(
        'listitem',
      )[0];

    it('拖回原顺序后不再提示保存', async () => {
      await act(async () => {
        render(<Component config={config} refreshConfig={jest.fn()} />);
      });
      drag(firstId, secondId);
      expect(
        screen.getByRole('button', { name: '保存排序' }),
      ).toBeInTheDocument();
      drag(firstId, secondId);
      expect(firstRow()).toHaveTextContent(first);
      expect(
        screen.queryByRole('button', { name: '保存排序' }),
      ).not.toBeInTheDocument();
    });

    it('配置刷新后保留未保存的排序', async () => {
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(<Component config={config} refreshConfig={jest.fn()} />);
      });
      drag(firstId, secondId);
      await act(async () => {
        view.rerender(
          <Component config={{ ...config }} refreshConfig={jest.fn()} />,
        );
      });
      expect(firstRow()).not.toHaveTextContent(first);
      expect(
        screen.getByRole('button', { name: '保存排序' }),
      ).toBeInTheDocument();
    });

    it('拖动已不存在的项时保持原顺序', async () => {
      await act(async () => {
        render(<Component config={config} refreshConfig={jest.fn()} />);
      });
      drag('missing-key', secondId);
      drag(firstId, 'missing-key');
      expect(firstRow()).toHaveTextContent(first);
      expect(
        screen.queryByRole('button', { name: '保存排序' }),
      ).not.toBeInTheDocument();
    });

    it('Ctrl+S 保存排序', async () => {
      jest.mocked(adminPost).mockResolvedValueOnce({});
      await act(async () => {
        render(<Component config={config} refreshConfig={jest.fn()} />);
      });
      drag(firstId, secondId);
      await act(async () => {
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
      });
      expect(jest.mocked(adminPost).mock.calls[0][1]).toMatchObject({
        action: 'sort',
      });
    });
  },
);

it.each(cases)(
  '$label放弃排序恢复原顺序',
  async ({ Component, label, first, firstId, secondId }) => {
    await act(async () => {
      render(<Component config={config} refreshConfig={jest.fn()} />);
    });
    act(() =>
      mockOnDragEnd({
        active: { id: firstId },
        over: { id: secondId },
      } as DragEndEvent),
    );
    const list = screen.getByRole('list', { name: `${label}列表` });
    expect(within(list).getAllByRole('listitem')[0]).not.toHaveTextContent(
      first,
    );

    fireEvent.click(screen.getByRole('button', { name: '放弃' }));
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(first);
    expect(
      screen.queryByRole('button', { name: '保存排序' }),
    ).not.toBeInTheDocument();
    expect(adminPost).not.toHaveBeenCalled();
  },
);

it.each(cases)(
  '$label排序保存中禁用拖拽并忽略拖动',
  async ({ Component, label, firstId, secondId }) => {
    let resolve!: (value: Record<string, unknown>) => void;
    jest.mocked(adminPost).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await act(async () => {
      render(<Component config={config} refreshConfig={jest.fn()} />);
    });
    act(() =>
      mockOnDragEnd({
        active: { id: firstId },
        over: { id: secondId },
      } as DragEndEvent),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存排序' }));
    });
    expect(screen.getByRole('button', { name: '保存中' })).toBeDisabled();
    expect(useSortable).toHaveBeenLastCalledWith(
      expect.objectContaining({ disabled: true }),
    );
    const list = screen.getByRole('list', { name: `${label}列表` });
    const before = list.textContent;
    act(() =>
      mockOnDragEnd({
        active: { id: secondId },
        over: { id: firstId },
      } as DragEndEvent),
    );
    expect(list.textContent).toBe(before);
    await act(async () => {
      resolve({});
    });
  },
);

describe('视频源告警定位', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = jest.fn();
    mockAlerts = [
      {
        key: 'source-offline:video-second',
        type: 'source-offline',
        message: '视频源「Beta 视频」持续失效，最后成功于 11-18',
        startedAt: 1,
        count: 1,
        sourceDetail: {
          source: 'video-second',
          failureDays: 2,
          failureCount: 21,
          lastSuccessDate: null,
        },
      },
    ];
  });
  afterEach(() => {
    mockAlerts = [];
    mockSearchParams = new URLSearchParams();
  });

  it('告警源标出持续失效，可按告警中筛选', async () => {
    await act(async () => {
      render(<VideoSourceConfig config={config} refreshConfig={jest.fn()} />);
    });
    const alerted = screen.getByText('Beta 视频').closest('li')!;
    expect(within(alerted).getByText(/持续失效/)).toBeInTheDocument();
    expect(
      within(screen.getByText('Alpha 视频').closest('li')!).queryByText(
        /持续失效/,
      ),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '筛选视频源状态' }));
    fireEvent.click(screen.getByRole('option', { name: '告警中' }));
    expect(screen.getByText('Beta 视频')).toBeInTheDocument();
    expect(screen.queryByText('Alpha 视频')).not.toBeInTheDocument();
  });

  it('告警消失时保留已选条件，退出后隐藏告警选项', async () => {
    const view = render(
      <VideoSourceConfig config={config} refreshConfig={jest.fn()} />,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: '筛选视频源状态' }));
    fireEvent.click(screen.getByRole('option', { name: '告警中' }));
    mockAlerts = [];
    view.rerender(
      <VideoSourceConfig config={config} refreshConfig={jest.fn()} />,
    );
    expect(screen.getByText('没有匹配的视频源')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '筛选视频源状态' }));
    expect(screen.getByRole('option', { name: '告警中' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: '全部状态' }));
    fireEvent.click(screen.getByRole('button', { name: '筛选视频源状态' }));
    expect(
      screen.queryByRole('option', { name: '告警中' }),
    ).not.toBeInTheDocument();
  });

  it('从告警跳转来时清掉筛选、滚到该源并移除定位参数', async () => {
    const view = render(
      <VideoSourceConfig config={config} refreshConfig={jest.fn()} />,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: '筛选视频源状态' }));
    fireEvent.click(screen.getByRole('option', { name: '已禁用' }));
    fireEvent.click(screen.getByRole('button', { name: '筛选视频源线路' }));
    fireEvent.click(screen.getByRole('option', { name: '代理' }));
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索视频源' }), {
      target: { value: 'missing' },
    });
    mockSearchParams = new URLSearchParams(
      'tab=video-source&source=video-second',
    );
    view.rerender(
      <VideoSourceConfig config={config} refreshConfig={jest.fn()} />,
    );
    expect(screen.getByRole('searchbox', { name: '搜索视频源' })).toHaveValue(
      '',
    );
    expect(
      screen.getByRole('button', { name: '筛选视频源状态' }),
    ).toHaveTextContent('全部状态');
    expect(
      screen.getByRole('button', { name: '筛选视频源线路' }),
    ).toHaveTextContent('全部线路');
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(mockRouter.replace).toHaveBeenCalledWith('/admin?tab=video-source', {
      scroll: false,
    });
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(screen.getByText('Beta 视频').closest('li')).toHaveAttribute(
      'data-source-key',
      'video-second',
    );
  });
});

it('分类全选只影响可见行，隐藏选择保留并支持取消', async () => {
  await act(async () => {
    render(<CategoryConfig config={config} refreshConfig={jest.fn()} />);
  });
  const search = screen.getByRole('searchbox', { name: '搜索分类' });
  const selectAll = screen.getByRole('checkbox', { name: '全选当前分类' });
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 Alpha 分类' }));
  fireEvent.change(search, { target: { value: 'Classic' } });
  expect(selectAll).not.toBeChecked();
  fireEvent.click(selectAll);
  expect(screen.getByText('已选 2 个分类')).toBeVisible();
  fireEvent.click(selectAll);
  fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
  expect(
    screen.getByRole('checkbox', { name: '选择 Alpha 分类' }),
  ).toBeChecked();
  expect(
    screen.getByRole('checkbox', { name: '选择 Classic' }),
  ).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: '取消选择' }));
  expect(
    screen.queryByRole('region', { name: '批量操作' }),
  ).not.toBeInTheDocument();
});

it.each([
  ['启用', 'batch_enable'],
  ['禁用', 'batch_disable'],
  ['删除', 'batch_delete'],
])('分类批量%s确认后提交完整身份、刷新并清空选择', async (label, action) => {
  const refreshConfig = jest.fn().mockResolvedValue(undefined);
  const batchConfig = {
    ...config,
    CustomCategories: [
      {
        name: '临时分类',
        type: 'source' as const,
        query: 'cms:part:2',
        from: 'custom' as const,
      },
      ...config.CustomCategories,
    ],
  };
  jest.mocked(adminPost).mockResolvedValueOnce({});
  await act(async () => {
    render(
      <CategoryConfig config={batchConfig} refreshConfig={refreshConfig} />,
    );
  });
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 临时分类' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 Classic' }));
  fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
  fireEvent.click(screen.getByRole('menuitem', { name: label }));
  expect(
    screen.getByText(new RegExp(`确定要${label}选中的 2 个分类`)),
  ).toBeInTheDocument();
  expect(adminPost).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
  });
  expect(adminPost).toHaveBeenCalledWith(
    '/api/admin/category',
    {
      action,
      categories: [
        { type: 'source', query: 'cms:part:2' },
        { type: 'tv', query: 'Classic' },
      ],
    },
    '操作失败',
  );
  expect(refreshConfig).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByRole('region', { name: '批量操作' }),
  ).not.toBeInTheDocument();
  expect(showToast).toHaveBeenCalledWith(`已批量${label}分类`, 'success');
});

describe('所属源站停用的分类', () => {
  const sourceDisabledConfig = {
    ...config,
    SourceConfig: [
      {
        key: 'off',
        name: '停用源',
        api: 'https://off.example/api',
        from: 'custom' as const,
        disabled: true,
      },
    ],
    CustomCategories: [
      {
        name: '停用源分类',
        type: 'source' as const,
        query: 'off:1',
        from: 'custom' as const,
        disabled: false,
      },
      {
        name: '普通分类',
        type: 'movie' as const,
        query: '普通',
        from: 'custom' as const,
        disabled: false,
      },
    ],
  };
  const select = (name: string) =>
    fireEvent.click(screen.getByRole('checkbox', { name: `选择 ${name}` }));
  const runBatch = (label: string) => {
    fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
  };
  beforeEach(async () => {
    jest.mocked(adminPost).mockResolvedValue({});
    await act(async () => {
      render(
        <CategoryConfig
          config={sourceDisabledConfig}
          refreshConfig={jest.fn()}
        />,
      );
    });
  });

  it('开关锁定并归入已禁用筛选', () => {
    expect(
      screen.getByRole('switch', { name: '停用源分类状态' }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '筛选分类状态' }));
    fireEvent.click(screen.getByRole('option', { name: '已禁用' }));
    expect(screen.getByText('停用源分类')).toBeInTheDocument();
    expect(screen.queryByText('普通分类')).not.toBeInTheDocument();
  });

  it.each([
    ['启用', 'batch_enable'],
    ['禁用', 'batch_disable'],
  ])('批量%s跳过该分类并说明数量', async (label, action) => {
    select('停用源分类');
    runBatch(label);
    expect(showToast).toHaveBeenLastCalledWith(
      '所选分类的源站均已停用，请先启用源站',
      'error',
    );
    expect(
      screen.queryByRole('button', { name: '确认' }),
    ).not.toBeInTheDocument();

    select('普通分类');
    runBatch(label);
    expect(
      screen.getByText(/选中的 1 个分类.*另有 1 个分类因源站已停用而跳过/),
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '确认' }));
    });
    expect(adminPost).toHaveBeenCalledTimes(1);
    expect(adminPost).toHaveBeenCalledWith(
      '/api/admin/category',
      { action, categories: [{ type: 'movie', query: '普通' }] },
      '操作失败',
    );
  });

  it('批量删除仍包含该分类', async () => {
    select('停用源分类');
    runBatch('删除');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '确认' }));
    });
    expect(adminPost).toHaveBeenCalledWith(
      '/api/admin/category',
      {
        action: 'batch_delete',
        categories: [{ type: 'source', query: 'off:1' }],
      },
      '操作失败',
    );
  });
});

it('分类批量失败保留选择和确认框，重试成功后清空', async () => {
  jest
    .mocked(adminPost)
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({});
  await act(async () => {
    render(<CategoryConfig config={config} refreshConfig={jest.fn()} />);
  });
  fireEvent.click(screen.getByRole('checkbox', { name: '全选当前分类' }));
  fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
  fireEvent.click(screen.getByRole('menuitem', { name: '禁用' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
  });
  expect(screen.getByRole('button', { name: '确认' })).toBeEnabled();
  expect(screen.getByText('已选 2 个分类')).toBeInTheDocument();
  expect(showToast).toHaveBeenCalledWith('批量操作失败', 'error');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
  });
  expect(adminPost).toHaveBeenCalledTimes(2);
  expect(
    screen.queryByRole('region', { name: '批量操作' }),
  ).not.toBeInTheDocument();
});

it('分类多选拖拽保持相对顺序并与保存栏共存', async () => {
  const batchConfig = {
    ...config,
    CustomCategories: ['a', 'b', 'c', 'd'].map((query) => ({
      name: query,
      query,
      type: 'movie' as const,
      from: 'custom' as const,
    })),
  };
  await act(async () => {
    render(<CategoryConfig config={batchConfig} refreshConfig={jest.fn()} />);
  });
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 a' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 c' }));
  act(() =>
    mockOnDragEnd({
      active: { id: 'a:movie' },
      over: { id: 'd:movie' },
    } as DragEndEvent),
  );
  const rows = within(
    screen.getByRole('list', { name: '分类列表' }),
  ).getAllByRole('listitem');
  expect(
    rows.map((row) =>
      within(row).getByRole('checkbox').getAttribute('aria-label'),
    ),
  ).toEqual(['选择 b', '选择 d', '选择 a', '选择 c']);
  expect(screen.getByRole('button', { name: '保存排序' })).toBeInTheDocument();
  expect(screen.getByRole('region', { name: '批量操作' })).toBeInTheDocument();
});

it.each([500, 501])(
  '分类批量选择 %i 项时遵守提交上限',
  async (count) => {
    const batchConfig = {
      ...config,
      CustomCategories: Array.from({ length: count }, (_, index) => ({
        name: index < 500 ? `组内分类${index}` : '额外分类',
        query: `batch:${index}`,
        type: 'movie' as const,
        from: 'custom' as const,
      })),
    };
    jest.mocked(adminPost).mockResolvedValue({});
    const refreshConfig = jest.fn();
    await act(async () => {
      render(
        <CategoryConfig config={batchConfig} refreshConfig={refreshConfig} />,
      );
    });
    const search = screen.getByRole('searchbox', { name: '搜索分类' });
    const selectAll = screen.getByRole('checkbox', { name: '全选当前分类' });
    fireEvent.change(search, { target: { value: '组内分类' } });
    fireEvent.click(selectAll);
    const selectionBar = screen.getByRole('region', { name: '批量操作' });
    const batchMenuButton = within(selectionBar).getByRole('button', {
      name: '批量操作',
    });
    const selectBatchAction = (label: string) => {
      fireEvent.click(batchMenuButton);
      const menu = screen.getByRole('menu', { name: '批量操作' });
      fireEvent.click(within(menu).getByRole('menuitem', { name: label }));
    };
    if (count === 501) {
      fireEvent.change(search, { target: { value: '额外分类' } });
      fireEvent.click(selectAll);
      for (const label of ['启用', '禁用', '删除']) {
        selectBatchAction(label);
        expect(
          screen.queryByText('确认', { selector: 'button' }),
        ).not.toBeInTheDocument();
        expect(showToast).toHaveBeenLastCalledWith(
          '一次最多操作 500 个分类，当前已选 501 个',
          'error',
        );
      }
      expect(
        within(selectionBar).getByText('已选 501 个分类'),
      ).toBeInTheDocument();
      expect(adminPost).not.toHaveBeenCalled();
      expect(refreshConfig).not.toHaveBeenCalled();
      return;
    }
    selectBatchAction('禁用');
    const confirmButton = screen.getByText('确认', { selector: 'button' });
    await act(async () => {
      fireEvent.click(confirmButton);
    });
    expect(adminPost).toHaveBeenCalledTimes(1);
    expect(adminPost).toHaveBeenCalledWith(
      '/api/admin/category',
      {
        action: 'batch_disable',
        categories: batchConfig.CustomCategories.map(({ type, query }) => ({
          type,
          query,
        })),
      },
      '操作失败',
    );
    expect(refreshConfig).toHaveBeenCalledTimes(1);
  },
  // 保留 500 行的真实提交重渲染，为开发模式渲染与 CI 调度留出余量。
  10_000,
);

describe('直播源多选、排序与重置', () => {
  const liveConfig = {
    ...config,
    LiveConfig: [
      {
        name: 'Gamma 直播',
        key: 'live-c',
        url: 'https://c.test/x.m3u',
        channelNumber: 5,
        from: 'custom' as const,
      },
      {
        name: 'Alpha 直播',
        key: 'live-a',
        url: 'https://a.test/x.m3u',
        channelNumber: 30,
        from: 'custom' as const,
      },
      {
        name: 'Beta 直播',
        key: 'live-b',
        url: 'https://b.test/x.m3u',
        channelNumber: 12,
        from: 'custom' as const,
      },
    ],
  };
  const rowNames = () =>
    within(screen.getByRole('list', { name: '直播源列表' }))
      .getAllByRole('listitem')
      .map((row) => row.textContent);

  it.each([
    ['启用', 'batch_enable'],
    ['禁用', 'batch_disable'],
    ['删除', 'batch_delete'],
  ])('批量%s确认后按配置顺序提交 key 并清空选择', async (label, action) => {
    const refreshConfig = jest.fn().mockResolvedValue(undefined);
    jest.mocked(adminPost).mockResolvedValueOnce({});
    await act(async () => {
      render(
        <LiveSourceConfig config={liveConfig} refreshConfig={refreshConfig} />,
      );
    });
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 Beta 直播' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 Gamma 直播' }));
    expect(screen.getByText('已选 2 个直播源')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
    expect(adminPost).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '确认' }));
    });
    expect(adminPost).toHaveBeenCalledWith(
      '/api/admin/live',
      { action, keys: ['live-c', 'live-b'] },
      '操作失败',
    );
    expect(refreshConfig).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole('region', { name: '批量操作' }),
    ).not.toBeInTheDocument();
    expect(showToast).toHaveBeenCalledWith(`已批量${label}直播源`, 'success');
  });

  it('按住 Shift 连选按当前显示顺序选中区间，取消同理', async () => {
    await act(async () => {
      render(
        <LiveSourceConfig config={liveConfig} refreshConfig={jest.fn()} />,
      );
    });
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 Gamma 直播' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 Beta 直播' }), {
      shiftKey: true,
    });
    expect(screen.getByText('已选 3 个直播源')).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 Alpha 直播' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 Beta 直播' }), {
      shiftKey: true,
    });
    expect(screen.getByText('已选 1 个直播源')).toBeVisible();
    expect(
      screen.getByRole('checkbox', { name: '选择 Gamma 直播' }),
    ).toBeChecked();
  });

  it('非手动排序时锁定拖拽，重置恢复手动排序与全部条件', async () => {
    await act(async () => {
      render(
        <LiveSourceConfig config={liveConfig} refreshConfig={jest.fn()} />,
      );
    });
    expect(
      screen.queryByRole('button', { name: '重置' }),
    ).not.toBeInTheDocument();
    const chooseSort = (label: string) => {
      fireEvent.click(screen.getByRole('button', { name: '直播源排序方式' }));
      fireEvent.click(screen.getByRole('option', { name: label }));
    };
    chooseSort('频道最多');
    expect(rowNames().map((text) => text?.slice(0, 8))).toEqual([
      expect.stringContaining('Alpha'),
      expect.stringContaining('Beta'),
      expect.stringContaining('Gamma'),
    ]);
    expect(
      screen.getByRole('button', { name: '拖动排序 Alpha 直播' }),
    ).toHaveAttribute('aria-disabled', 'true');
    act(() =>
      mockOnDragEnd({
        active: { id: 'live-a' },
        over: { id: 'live-c' },
      } as DragEndEvent),
    );
    expect(
      screen.queryByRole('button', { name: '保存排序' }),
    ).not.toBeInTheDocument();
    chooseSort('按名称');
    expect(rowNames()[0]).toContain('Alpha');
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索直播源' }), {
      target: { value: 'beta' },
    });
    expect(rowNames()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    expect(rowNames()[0]).toContain('Gamma');
    expect(rowNames()).toHaveLength(3);
    expect(screen.getByRole('searchbox', { name: '搜索直播源' })).toHaveValue(
      '',
    );
    expect(
      screen.getByRole('button', { name: '拖动排序 Gamma 直播' }),
    ).toHaveAttribute('aria-disabled', 'false');
    expect(
      screen.queryByRole('button', { name: '重置' }),
    ).not.toBeInTheDocument();
  });
});

it('分类按类型筛选并可按名称排序', async () => {
  await act(async () => {
    render(<CategoryConfig config={config} refreshConfig={jest.fn()} />);
  });
  const rows = () =>
    within(screen.getByRole('list', { name: '分类列表' })).getAllByRole(
      'listitem',
    );
  fireEvent.click(screen.getByRole('button', { name: '筛选分类类型' }));
  fireEvent.click(screen.getByRole('option', { name: '豆瓣电视剧' }));
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toHaveTextContent('Classic');
  fireEvent.click(screen.getByRole('button', { name: '重置' }));
  expect(rows()).toHaveLength(2);
  expect(rows()[0]).toHaveTextContent('Alpha 分类');
  fireEvent.click(screen.getByRole('button', { name: '分类排序方式' }));
  fireEvent.click(screen.getByRole('option', { name: '按名称' }));
  expect(rows()[0]).toHaveTextContent('Alpha 分类');
  expect(rows()[1]).toHaveTextContent('Classic');
  expect(
    screen.getByRole('button', { name: '拖动排序 Alpha 分类' }),
  ).toHaveAttribute('aria-disabled', 'true');
});
