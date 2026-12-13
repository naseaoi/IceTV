import { render, screen, within } from '@testing-library/react';

import {
  HEALTH_DAILY_CLASS,
  HEALTH_SCORE_CLASS,
  HEALTH_UNSCORED_FILL_CLASS,
} from '@/features/admin/lib/health-styles';
import {
  type SourceHealthReportItem,
  scoreSourceHealth,
} from '@/lib/source-quality-policy';

import { SourceHealthPanel } from './SourceHealthPanel';

function item(
  overrides: Partial<SourceHealthReportItem> = {},
): SourceHealthReportItem {
  return { ...scoreSourceHealth('test', [], undefined, null), ...overrides };
}

it.each([0, 90])('有效分数 %s 保留数值、等级和统计窗口', (score) => {
  render(
    <SourceHealthPanel
      item={item({ score, tier: score === 0 ? 'offline' : 'good' })}
      alert={null}
      days={7}
    />,
  );
  expect(screen.getByText(String(score))).toBeInTheDocument();
  expect(screen.getByText(score === 0 ? '失联' : '优质')).toBeInTheDocument();
  expect(screen.getByText('近 7 天')).toBeInTheDocument();
});

it('未达到门槛仍展示原始值，数值与条形降灰并注明未计分', () => {
  render(
    <SourceHealthPanel
      item={item({
        searchAttempts: 9,
        searchAvailability: 1,
        avgSearchLatencyMs: 1800,
        playReporterDays: 2,
        playSuccessRate: 0.5,
        smoothReporterDays: 1,
        smoothAccounts: 1,
        smoothRate: 0,
      })}
      alert={null}
      days={7}
    />,
  );
  for (const [label, value, sample] of [
    ['搜索可用', '100%', '9 次 · 平均 1.8 秒'],
    ['播放可用', '50%', '2 上报者日 · 含测速'],
    ['播放流畅', '0%', '1 上报者日 · 1 人'],
  ]) {
    const region = screen.getByRole('region', { name: label });
    expect(within(region).getByText(value)).toHaveClass(
      ...HEALTH_SCORE_CLASS.insufficient.split(' '),
    );
    expect(
      within(region).getByText(`${sample} · 样本不足，未计分`),
    ).toBeInTheDocument();
    expect(region.querySelector('.h-full')).toHaveClass(
      ...HEALTH_UNSCORED_FILL_CLASS.split(' '),
    );
    expect(region.querySelector('.h-full')).toHaveStyle({ width: value });
  }
});

it.each([
  [0.85, 'ok'],
  [0.8499, 'degraded'],
  [0.5, 'degraded'],
  [0.4999, 'down'],
] as const)('已计分维度按原始率 %s 而非四舍五入值选择色条', (rate, status) => {
  render(
    <SourceHealthPanel
      item={item({ searchAttempts: 10, searchAvailability: rate })}
      alert={null}
      days={7}
    />,
  );
  const region = screen.getByRole('region', { name: '搜索可用' });
  expect(region.querySelector('.h-full')).toHaveClass(
    ...HEALTH_DAILY_CLASS[status].split(' '),
  );
  expect(within(region).getByText(`${Math.round(rate * 100)}%`)).toHaveClass(
    'text-gray-900',
  );
});

it('无样本展示空值与空轨道，保留最近可用而不伪造卡顿数据', () => {
  render(<SourceHealthPanel item={item()} alert={null} days={7} />);
  for (const label of ['搜索可用', '播放可用', '播放流畅']) {
    const region = screen.getByRole('region', { name: label });
    expect(within(region).getByText('—')).toBeInTheDocument();
    expect(within(region).getByText('无样本')).toBeInTheDocument();
    expect(region.querySelector('.h-full')).toHaveStyle({ width: '0%' });
  }
  expect(screen.getAllByText('—')).toHaveLength(3);
  expect(screen.getByRole('heading', { name: '样本不足' })).toHaveClass(
    ...HEALTH_SCORE_CLASS.insufficient.split(' '),
  );
  expect(screen.getAllByText('样本不足')).toHaveLength(1);
  expect(screen.getByText('30 天内无')).toBeInTheDocument();
  expect(
    screen.queryByRole('region', { name: '卡顿' }),
  ).not.toBeInTheDocument();
});

it('仅有诊断分层时仍显示卡顿区，未知等待独立展示且不进入分母', () => {
  render(
    <SourceHealthPanel
      item={item({
        smoothBreakdown: [
          {
            source: 'test',
            routeMode: 'server',
            mediaType: 'mp4',
            reporterDays: 1,
            watchMs: 600_000,
            stallMs: 60_000,
            stallCount: 2,
            unknownMs: 60_000,
          },
        ],
      })}
      alert={null}
      days={7}
    />,
  );
  const section = screen.getByRole('region', { name: '卡顿' });
  const total = within(section).getByRole('row', { name: /合计/ });
  expect(within(total).getAllByText('—')).toHaveLength(2);
  expect(within(total).getByText('0.0 小时')).toBeInTheDocument();
  const layer = within(section).getByRole('row', { name: /代理 MP4/ });
  expect(within(layer).getByText('9.1%')).toHaveClass(
    ...HEALTH_SCORE_CLASS.poor.split(' '),
  );
  expect(within(layer).getByText('1.8')).not.toHaveClass(
    ...HEALTH_SCORE_CLASS.poor.split(' '),
  );
  expect(within(layer).getByText('0.2 小时')).toBeInTheDocument();
  expect(within(section).getByText('未归因等待 1 分钟')).toBeInTheDocument();
});

it('卡顿明细在阈值以内不标色，超过阈值才标出', () => {
  render(
    <SourceHealthPanel
      item={item({
        smoothWatchMs: 3_600_000,
        stallRatio: 0.015,
        stallsPer10Min: 2.1,
      })}
      alert={null}
      days={7}
    />,
  );
  const total = within(screen.getByRole('region', { name: '卡顿' })).getByRole(
    'row',
    { name: /合计/ },
  );
  expect(within(total).getByText('1.5%')).not.toHaveClass(
    ...HEALTH_SCORE_CLASS.poor.split(' '),
  );
  expect(within(total).getByText('2.1')).toHaveClass(
    ...HEALTH_SCORE_CLASS.poor.split(' '),
  );
});

it('播放失败按阶段与原因列出真实播放和测速次数', () => {
  render(
    <SourceHealthPanel
      item={item()}
      alert={null}
      days={7}
      playFailures={[
        { stage: 'media', kind: 'decode', playCount: 4, probeCount: 1 },
      ]}
    />,
  );
  const row = within(
    screen.getByRole('region', { name: '播放失败' }),
  ).getByRole('row', { name: /媒体 无法解码/ });
  expect(within(row).getByText('4')).toBeInTheDocument();
  expect(within(row).getByText('1')).toBeInTheDocument();
});
