import { fireEvent, render, screen, within } from '@testing-library/react';

import {
  HEALTH_MINI_DAY_CLASS,
  HEALTH_MINI_STRIP_CLASS,
  HEALTH_SCORE_BLOCK_CLASS,
} from '@/features/admin/components/HealthScore';
import type { SourceUsageItem } from '@/features/admin/hooks/useSourceInsights';
import type { AdminSourceAlertDetail } from '@/features/admin/lib/admin-alerts';
import { HEALTH_SCORE_CLASS } from '@/features/admin/lib/health-styles';
import {
  type SourceHealthReportItem,
  buildSourceHealthDaily,
} from '@/lib/source-quality-policy';

import { SortableSourceRow } from './SortableSourceRow';
import type { SourceRouteStatsView } from './sourceRouteView';
import {
  SOURCE_ROW_COLUMNS,
  SourceColumnHeaders,
  SourceColumnSkeleton,
} from './sourceRowColumns';

jest.mock('@dnd-kit/sortable', () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: jest.fn(),
    transform: null,
    transition: undefined,
  }),
}));

describe('SortableSourceRow', () => {
  const source = {
    name: '测试源',
    key: 'test-source',
    api: 'https://example.com/api',
    disabled: false,
    from: 'custom' as const,
    proxyMode: 'auto' as const,
  };

  function renderRow({
    onToggleEnable = jest.fn(),
    onChangeProxyMode = jest.fn(),
    onEdit = jest.fn(),
    onValidate = jest.fn(),
    onDelete = jest.fn(),
    onToggleAdminOnly = jest.fn(),
    onToggleBrowse = jest.fn(),
    onToggleNsfw = jest.fn(),
    proxyMode = source.proxyMode as 'auto' | 'browser' | 'server',
    sourceRouteStats = null as SourceRouteStatsView | null,
    sourceHealth = null as SourceHealthReportItem | null,
    sourceAlert = null as AdminSourceAlertDetail | null,
    isHighlighted = false,
    sourceUsage = null as SourceUsageItem | null,
    isHealthLoading = false,
    isRouteStatsLoading = false,
    isUsageLoading = false,
  } = {}) {
    render(
      <ul>
        <SortableSourceRow
          source={{ ...source, proxyMode }}
          isSelected={false}
          validationStatus={null}
          sourceRouteStats={sourceRouteStats}
          sourceHealth={sourceHealth}
          sourceUsage={sourceUsage}
          isHealthLoading={isHealthLoading}
          isRouteStatsLoading={isRouteStatsLoading}
          isUsageLoading={isUsageLoading}
          sourceAlert={sourceAlert}
          isHighlighted={isHighlighted}
          healthDays={7}
          isProxyModeLoading={false}
          isToggleLoading={false}
          isAdminOnlyLoading={false}
          isBrowseLoading={false}
          isNsfwLoading={false}
          onToggleNsfw={onToggleNsfw}
          isDeleteLoading={false}
          isValidationLoading={false}
          onSelectSource={jest.fn()}
          onChangeProxyMode={onChangeProxyMode}
          onToggleEnable={onToggleEnable}
          onToggleAdminOnly={onToggleAdminOnly}
          onToggleBrowse={onToggleBrowse}
          onValidate={onValidate}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      </ul>,
    );
    return {
      onToggleEnable,
      onChangeProxyMode,
      onEdit,
      onValidate,
      onDelete,
      onToggleAdminOnly,
      onToggleBrowse,
      onToggleNsfw,
    };
  }

  const health: SourceHealthReportItem = {
    source: source.key,
    score: 88,
    tier: 'good',
    searchAttempts: 30,
    searchAvailability: 0.9,
    avgSearchLatencyMs: 200,
    playReporterDays: 10,
    playSuccessRate: 0.8,
    smoothReporterDays: 25,
    smoothAccounts: 6,
    smoothRate: 0.9,
    stallRatio: 0.02,
    stallsPer10Min: 1.2,
    smoothWatchMs: 3_600_000,
    smoothBreakdown: [
      {
        source: source.key,
        reporterDays: 25,
        routeMode: 'browser',
        mediaType: 'hls',
        watchMs: 3_600_000,
        stallMs: 60_000,
        stallCount: 6,
        unknownMs: 120_000,
      },
    ],
    lastOkDate: '2026-12-01',
    daily: (
      ['ok', 'degraded', 'down', 'none', 'ok', 'down', 'ok'] as const
    ).map((status, index) => ({
      date: `2026-11-${24 + index}`,
      status,
    })),
  };

  it.each(['good', 'normal', 'poor', 'offline', 'insufficient'] as const)(
    '%s 只有一个状态入口，徽标和分数共用触发器',
    (tier) => {
      renderRow({
        sourceHealth: {
          ...health,
          tier,
          score: tier === 'insufficient' ? null : 88,
        },
      });
      const triggers = screen.getAllByRole('button', {
        name: /测试源运行状态/,
      });
      expect(triggers).toHaveLength(1);
      const trigger = triggers[0];
      expect(
        within(trigger).getByText(tier === 'insufficient' ? '—' : '88'),
      ).toBeInTheDocument();
      if (tier === 'offline')
        expect(within(trigger).getByText('失联')).toBeInTheDocument();
      fireEvent.click(trigger);
      expect(screen.getByRole('tooltip')).toBeInTheDocument();
    },
  );

  it('浮层保留全部指标和分层诊断，按报告显示七天状态与图例', () => {
    renderRow({ sourceHealth: health });
    fireEvent.click(screen.getByRole('button', { name: /测试源运行状态/ }));
    const panel = within(screen.getByRole('tooltip'));
    for (const text of [
      '近 7 天',
      '优质',
      '88',
      '30 次 · 平均 200 毫秒',
      '10 上报者日 · 含测速',
      '25 上报者日 · 6 人',
      '2.0%',
      '1.2',
      '直连 HLS',
      '1.6%',
      '1.0',
      '未归因等待 2 分钟',
    ])
      expect(panel.getByText(text)).toBeInTheDocument();
    expect(
      within(panel.getByRole('region', { name: '搜索可用' })).getByText('90%'),
    ).toBeInTheDocument();
    expect(
      within(panel.getByRole('region', { name: '播放可用' })).getByText('80%'),
    ).toBeInTheDocument();
    expect(
      within(panel.getByRole('region', { name: '播放流畅' })).getByText('90%'),
    ).toBeInTheDocument();
    expect(panel.getByText(/^最近可用/)).toBeInTheDocument();
    const strip = panel.getByLabelText('逐日运行状态（UTC）');
    expect(strip.children).toHaveLength(7);
    const labels = {
      ok: '正常',
      degraded: '不稳',
      down: '异常',
      none: '无样本',
    };
    const colors = {
      ok: 'bg-emerald-500',
      degraded: 'bg-yellow-500',
      down: 'bg-red-500',
      none: 'bg-gray-200',
    };
    health.daily.forEach((day) => {
      const cell = within(strip).getByTitle(
        `${day.date}：${labels[day.status]}`,
      );
      expect(cell.firstElementChild).toHaveClass(colors[day.status]);
    });
    for (const label of Object.values(labels)) {
      expect(
        within(strip.nextElementSibling as HTMLElement).getByText(label),
      ).toBeInTheDocument();
    }
  });

  it.each([
    ['全空搜索日', false, '正常'],
    ['仅卡顿降级日', true, '不稳'],
  ] as const)('%s 使用综合可用性文案', (_name, stuttering, label) => {
    const date = '2026-12-01';
    const daily = buildSourceHealthDaily(
      [date],
      [
        {
          source: source.key,
          bucketDate: date,
          okCount: stuttering ? 10 : 0,
          emptyCount: stuttering ? 0 : 10,
          errorCount: 0,
          latencyMsSum: 1000,
          latencySamples: 10,
        },
      ],
      [],
      stuttering
        ? ['a', 'b', 'c'].map((reporter) => ({
            source: source.key,
            bucketDate: date,
            reporter,
            watchMs: 600_000,
            stallMs: 60_000,
            stallCount: 10,
            stuttering: true,
          }))
        : [],
    );
    renderRow({ sourceHealth: { ...health, daily } });
    fireEvent.click(screen.getByRole('button', { name: /测试源运行状态/ }));
    expect(
      within(screen.getByRole('tooltip')).getByTitle(`${date}：${label}`),
    ).toBeInTheDocument();
  });

  it('持续失效与卡顿共用入口，保留告警依据和行定位', () => {
    renderRow({
      sourceHealth: { ...health, tier: 'offline', smoothRate: 0.5 },
      sourceAlert: {
        source: source.key,
        failureDays: 3,
        failureCount: 20,
        lastSuccessDate: '2026-12-01',
      },
      isHighlighted: true,
    });
    const trigger = screen.getByRole('button', { name: /测试源运行状态/ });
    expect(within(trigger).getByText('持续失效')).toBeInTheDocument();
    expect(within(trigger).getByText('卡顿多')).toBeInTheDocument();
    expect(within(trigger).getByText('88')).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveAttribute(
      'data-source-key',
      source.key,
    );
    expect(screen.getByRole('listitem')).toHaveClass('bg-red-50');
    fireEvent.click(trigger);
    expect(
      within(screen.getByRole('tooltip')).getByText(
        '最后成功后有 3 天搜索失败，共 20 次',
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('tooltip')).getByText(/^持续失效 · .*成功$/),
    ).toBeInTheDocument();
  });

  it('无健康数据时禁用入口，有告警时仍可查看依据', () => {
    renderRow();
    expect(
      screen.getByRole('button', { name: /测试源运行状态/ }),
    ).toBeDisabled();
  });

  it('仅有持续失效告警时可打开浮层', () => {
    renderRow({
      sourceAlert: {
        source: source.key,
        failureDays: 3,
        failureCount: 20,
        lastSuccessDate: null,
      },
    });
    const trigger = screen.getByRole('button', { name: /测试源运行状态/ });
    expect(trigger).toBeEnabled();
    fireEvent.click(trigger);
    expect(
      within(screen.getByRole('tooltip')).getByText('持续失效 · 30 天内无成功'),
    ).toBeInTheDocument();
  });

  it('renders status as an explicit switch', () => {
    const { onToggleEnable } = renderRow();
    const statusSwitch = screen.getByRole('switch', { name: '测试源状态' });

    expect(statusSwitch).toHaveAttribute('aria-checked', 'true');
    expect(statusSwitch).toHaveTextContent('');

    fireEvent.click(statusSwitch);
    expect(onToggleEnable).toHaveBeenCalledWith('test-source');
  });

  it('opens edit, validation and delete from the row menu', () => {
    const { onEdit, onValidate, onDelete, onToggleAdminOnly, onToggleBrowse } =
      renderRow();
    const trigger = screen.getByRole('button', { name: '测试源 的操作' });
    for (const label of [
      '编辑',
      '检测',
      '仅管理员可用',
      '关闭分类浏览',
      '删除',
    ]) {
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    }
    expect(onEdit).toHaveBeenCalledWith(source);
    expect(onValidate).toHaveBeenCalledWith(source.key);
    expect(onDelete).toHaveBeenCalledWith(source.key);
    expect(onToggleAdminOnly).toHaveBeenCalledWith(source.key);
    expect(onToggleBrowse).toHaveBeenCalledWith(source.key);
    expect(screen.getByLabelText('直连 —')).toHaveTextContent('—');
    expect(screen.getByLabelText('代理 —')).toHaveTextContent('—');
    expect(screen.getByLabelText('挽回 —')).toHaveTextContent('—');
  });

  it('applies the suggested route from the advice chip', () => {
    const { onChangeProxyMode } = renderRow({
      sourceRouteStats: {
        browser: {
          successCount: 30,
          failureCount: 30,
          totalCount: 60,
          successRate: 0.5,
        },
        serverFallback: {
          successCount: 1,
          failureCount: 29,
          totalCount: 30,
          successRate: 1 / 30,
        },
      },
    });
    fireEvent.click(screen.getByRole('button', { name: '建议直连' }));
    expect(onChangeProxyMode).toHaveBeenCalledWith('test-source', 'browser');
  });

  it('marks adult content from the row menu', () => {
    const { onToggleNsfw } = renderRow();
    fireEvent.click(screen.getByRole('button', { name: '测试源 的操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '标记为成人内容' }));
    expect(onToggleNsfw).toHaveBeenCalledWith(source.key);
  });

  it.each([
    ['代理', 'server'],
    ['清单中转', 'relay'],
  ])('selects %s mode directly', (label, mode) => {
    const { onChangeProxyMode } = renderRow();
    const routeSelect = screen.getByRole('button', {
      name: '测试源流量路由',
    });

    expect(routeSelect).toHaveTextContent('自动');
    fireEvent.click(routeSelect);
    const selectedOption = screen.getByRole('option', { name: '自动' });
    expect(selectedOption).toHaveAttribute('aria-selected', 'true');
    expect(selectedOption.querySelector('svg')).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: label }));

    expect(onChangeProxyMode).toHaveBeenCalledWith('test-source', mode);
  });

  it('displays route success rates and sample counts', () => {
    renderRow({
      sourceRouteStats: {
        browser: {
          successCount: 3,
          failureCount: 1,
          totalCount: 4,
          successRate: 0.75,
        },
        server: {
          successCount: 1,
          failureCount: 0,
          totalCount: 1,
          successRate: 1,
        },
      },
    });
    const summary = screen.getByLabelText('线路成功率');
    expect(within(summary).getByLabelText('直连 75%')).toHaveTextContent('75%');
    expect(within(summary).getByLabelText('代理 100%')).toHaveTextContent(
      '100%',
    );
    expect(within(summary).getByLabelText('挽回 —')).toHaveTextContent('—');
    expect(summary.getAttribute('title')).toContain(
      '首选直连 3/4 · 首选代理 1/1',
    );
  });
  it('统计未返回时对应列显示骨架而不是无数据', () => {
    renderRow({
      isHealthLoading: true,
      isRouteStatsLoading: true,
      isUsageLoading: true,
    });
    const row = screen.getByRole('listitem');
    expect(
      screen.queryByRole('button', { name: /测试源运行状态/ }),
    ).not.toBeInTheDocument();
    for (const key of ['quality', 'usage', 'routes']) {
      const cell = row.querySelector(`[data-source-column="${key}"]`)!;
      expect(cell).not.toHaveTextContent('—');
      expect(cell.querySelector('.skeleton')).not.toBeNull();
    }
  });

  it('表头、实际行与骨架共用列宽和断点，缺失数据仍保留完整列', () => {
    renderRow();
    const header = render(<SourceColumnHeaders />);
    const skeleton = render(<SourceColumnSkeleton />);
    const row = screen.getByRole('listitem');
    for (const key of [
      'quality',
      'usage',
      'routes',
      'mode',
      'enabled',
      'more',
    ] as const) {
      for (const container of [row, header.container, skeleton.container]) {
        expect(
          container.querySelector(`[data-source-column="${key}"]`),
        ).toHaveClass(...SOURCE_ROW_COLUMNS[key].split(' '));
      }
    }
    const score = screen
      .getByRole('button', { name: /测试源运行状态/ })
      .querySelector('span')!.firstElementChild!;
    const headerScore = header.container.querySelector(
      '[data-source-column="quality"] > span',
    );
    const skeletonScore = skeleton.container.querySelector(
      '[data-source-column="quality"] > div',
    );
    for (const block of [score, headerScore, skeletonScore]) {
      expect(block).toHaveClass(...HEALTH_SCORE_BLOCK_CLASS.split(' '));
    }
    for (const block of [score, skeletonScore!]) {
      const strip = block.lastElementChild!;
      expect(strip).toHaveClass(...HEALTH_MINI_STRIP_CLASS.split(' '));
      expect(strip.children).toHaveLength(7);
      Array.from(strip.children).forEach((day) =>
        expect(day).toHaveClass(...HEALTH_MINI_DAY_CLASS.split(' ')),
      );
    }
    expect(
      header.container.querySelector('[data-source-column="mode"]'),
    ).toHaveClass('pl-2.5');
    expect(screen.getByRole('button', { name: '测试源流量路由' })).toHaveClass(
      'pl-2.5',
      'w-full',
      'justify-between',
    );
  });

  it('观看分开展示时长与人数，并保留作品数提示', () => {
    renderRow({
      sourceUsage: {
        source: source.key,
        sourceName: source.name,
        watchSeconds: 1440,
        userCount: 1,
        workCount: 3,
      },
    });
    expect(screen.getByText('0.4h')).toBeInTheDocument();
    expect(screen.getByText('1 人')).toBeInTheDocument();
    expect(screen.getByText('0.4h').parentElement).toHaveAttribute(
      'title',
      expect.stringContaining('3 部作品'),
    );
  });

  it('线路低成功率采用健康告警语义色，缺失挽回样本仍占位', () => {
    renderRow({
      sourceRouteStats: {
        browser: {
          successCount: 1,
          failureCount: 3,
          totalCount: 4,
          successRate: 0.25,
        },
      },
    });
    expect(screen.getByLabelText('直连 25%')).toHaveClass(
      ...HEALTH_SCORE_CLASS.poor.split(' '),
    );
    expect(screen.getByLabelText('挽回 —')).toHaveClass(
      ...HEALTH_SCORE_CLASS.insufficient.split(' '),
    );
  });
});
