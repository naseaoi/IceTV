import { fireEvent, render, screen, within } from '@testing-library/react';

import type { AdminSourceAlertDetail } from '@/features/admin/lib/admin-alerts';
import {
  type SourceHealthReportItem,
  buildSourceHealthDaily,
} from '@/lib/source-quality-policy';

import { SortableSourceRow } from './SortableSourceRow';
import type { SourceRouteStatsView } from './sourceRouteView';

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
    onToggleNsfw = jest.fn(),
    proxyMode = source.proxyMode as 'auto' | 'browser' | 'server',
    sourceRouteStats = null as SourceRouteStatsView | null,
    sourceHealth = null as SourceHealthReportItem | null,
    sourceAlert = null as AdminSourceAlertDetail | null,
    isHighlighted = false,
  } = {}) {
    render(
      <ul>
        <SortableSourceRow
          source={{ ...source, proxyMode }}
          isSelected={false}
          validationStatus={null}
          sourceRouteStats={sourceRouteStats}
          sourceHealth={sourceHealth}
          sourceAlert={sourceAlert}
          isHighlighted={isHighlighted}
          healthDays={7}
          isProxyModeLoading={false}
          isToggleLoading={false}
          isAdminOnlyLoading={false}
          isNsfwLoading={false}
          onToggleNsfw={onToggleNsfw}
          isDeleteLoading={false}
          isValidationLoading={false}
          onSelectSource={jest.fn()}
          onChangeProxyMode={onChangeProxyMode}
          onToggleEnable={onToggleEnable}
          onToggleAdminOnly={onToggleAdminOnly}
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
        within(trigger).getByText(
          tier === 'insufficient' ? '样本不足' : '质量 88',
        ),
      ).toBeInTheDocument();
      if (tier === 'offline' || tier === 'poor') {
        expect(
          within(trigger).getByText(tier === 'offline' ? '失联' : '低质'),
        ).toBeInTheDocument();
      }
      fireEvent.click(trigger);
      expect(screen.getByRole('tooltip')).toBeInTheDocument();
    },
  );

  it('浮层保留全部指标和分层诊断，按报告显示七天状态与图例', () => {
    renderRow({ sourceHealth: health });
    fireEvent.click(screen.getByRole('button', { name: /测试源运行状态/ }));
    const panel = within(screen.getByRole('tooltip'));
    for (const text of [
      '近 7 天 · 优质',
      '质量 88',
      '搜索可用 90% · 30 次',
      '平均耗时 200 毫秒',
      '播放可用（含测速） 80% · 10 上报者日',
      '播放流畅 90% · 25 上报者日 · 6 人',
      '卡顿率 2.0% · 每 10 分钟 1.2 次 · 观察 1.0 小时',
      '分片直连 HLS 卡顿率 1.6% · 每 10 分钟 1.0 次 · 1.0 小时 · 未归因等待 2 分钟',
    ]) {
      expect(panel.getByText(text)).toBeInTheDocument();
    }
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
    expect(within(trigger).getByText('质量 88')).toBeInTheDocument();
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
    const { onEdit, onValidate, onDelete, onToggleAdminOnly } = renderRow();
    const trigger = screen.getByRole('button', { name: '测试源 的操作' });
    for (const label of ['编辑', '检测', '仅管理员可用', '删除']) {
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    }
    expect(onEdit).toHaveBeenCalledWith(source);
    expect(onValidate).toHaveBeenCalledWith(source.key);
    expect(onDelete).toHaveBeenCalledWith(source.key);
    expect(onToggleAdminOnly).toHaveBeenCalledWith(source.key);
    expect(screen.getByText('直连 — · 代理 —')).toBeInTheDocument();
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
    const summary = screen.getByText('直连 75% · 代理 100%');
    expect(summary.getAttribute('title')).toContain(
      '首选直连 3/4 · 首选代理 1/1',
    );
  });
});
