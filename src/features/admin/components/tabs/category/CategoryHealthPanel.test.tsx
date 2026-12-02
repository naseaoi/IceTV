import { render, screen, within } from '@testing-library/react';

import {
  HEALTH_DAILY_CLASS,
  HEALTH_SCORE_CLASS,
  HEALTH_UNSCORED_FILL_CLASS,
} from '@/features/admin/lib/health-styles';
import {
  CATEGORY_HEALTH_MIN_SAMPLES,
  scoreCategoryHealth,
} from '@/lib/category-health-policy';
import type { CategoryHealthReportItem } from '@/lib/category-health-types';

import { CategoryHealthPanel } from './CategoryHealthPanel';

const now = new Date('2026-12-02T12:00:00Z');
beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(now.getTime());
});
afterEach(() => {
  jest.restoreAllMocks();
});
function item(
  overrides: Partial<CategoryHealthReportItem> = {},
): CategoryHealthReportItem {
  return { ...scoreCategoryHealth('a:1', [], 7, now), ...overrides };
}

it('展示分数、等级、窗口、原始可用率、请求分类、耗时与最近有内容日期', () => {
  render(
    <CategoryHealthPanel
      days={7}
      item={item({
        score: 58,
        level: 'normal',
        total: 10,
        okCount: 4,
        emptyCount: 2,
        errorCount: 4,
        availability: 0.6,
        avgLatencyMs: 1200,
        lastContentDate: '2026-12-01',
      })}
    />,
  );
  expect(screen.getByText('58')).toBeInTheDocument();
  expect(screen.getByText('正常')).toBeInTheDocument();
  expect(screen.getByText('近 7 天')).toBeInTheDocument();
  const metric = screen.getByRole('region', { name: '可用率' });
  expect(within(metric).getByText('60%')).toBeInTheDocument();
  expect(within(metric).getByText('10 次请求')).toBeInTheDocument();
  for (const [label, value] of [
    ['有内容', '4'],
    ['空', '2'],
    ['失败', '4'],
  ]) {
    const term = screen
      .getAllByText(label)
      .find((element) => element.tagName === 'DT');
    expect(term?.nextElementSibling).toHaveTextContent(value);
  }
  expect(screen.getByText('平均耗时').nextElementSibling).toHaveTextContent(
    '1.2 秒',
  );
  expect(screen.getByText('最近有内容').nextElementSibling).toHaveTextContent(
    '昨天',
  );
  expect(screen.getByLabelText('逐日运行状态（UTC）').children).toHaveLength(7);
});

it.each([CATEGORY_HEALTH_MIN_SAMPLES - 1, CATEGORY_HEALTH_MIN_SAMPLES])(
  '%s 次请求沿用策略门槛，空响应计入可用率',
  (total) => {
    const report = scoreCategoryHealth(
      'a:1',
      [
        {
          query: 'a:1',
          bucketDate: '2026-12-02',
          okCount: 0,
          emptyCount: total,
          errorCount: 0,
          latencyMsSum: total * 100,
          latencySamples: total,
        },
      ],
      7,
      now,
    );
    render(<CategoryHealthPanel item={report} days={7} />);
    const metric = screen.getByRole('region', { name: '可用率' });
    const scored = total >= CATEGORY_HEALTH_MIN_SAMPLES;
    expect(within(metric).getByText('100%')).toHaveClass(
      ...(scored ? 'text-gray-900' : HEALTH_SCORE_CLASS.insufficient).split(
        ' ',
      ),
    );
    expect(metric.querySelector('.h-full')).toHaveClass(
      ...(scored ? HEALTH_DAILY_CLASS.ok : HEALTH_UNSCORED_FILL_CLASS).split(
        ' ',
      ),
    );
    expect(metric.querySelector('.h-full')).toHaveStyle({ width: '100%' });
    expect(
      within(metric).getByText(
        `${total} 次请求${scored ? '' : ' · 样本不足，未计分'}`,
      ),
    ).toBeInTheDocument();
    expect(screen.getByTitle('2026-12-02：无内容')).toBeInTheDocument();
  },
);

it('零样本保留请求数与零计数，空值用空轨道、无样本和暂无记录表达', () => {
  render(<CategoryHealthPanel item={item()} days={7} />);
  const metric = screen.getByRole('region', { name: '可用率' });
  expect(within(metric).getByText('—')).toBeInTheDocument();
  expect(within(metric).getByText('0 次请求 · 无样本')).toBeInTheDocument();
  expect(metric.querySelector('.h-full')).toHaveStyle({ width: '0%' });
  expect(screen.getAllByText('0')).toHaveLength(3);
  expect(screen.getByText('平均耗时').nextElementSibling).toHaveTextContent(
    '无样本',
  );
  expect(screen.getByText('暂无记录')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: '样本不足' })).toHaveClass(
    ...HEALTH_SCORE_CLASS.insufficient.split(' '),
  );
  expect(screen.getAllByText('样本不足')).toHaveLength(1);
  expect(screen.getAllByText('—')).toHaveLength(1);
});

it('零可用率与零耗时保持有效数值，逐日状态保留分类独立语义', () => {
  render(
    <CategoryHealthPanel
      days={7}
      item={item({
        score: 14,
        level: 'poor',
        total: 5,
        errorCount: 5,
        availability: 0,
        avgLatencyMs: 0,
        daily: [
          { date: '2026-12-01', status: 'down' },
          { date: '2026-12-02', status: 'degraded' },
        ],
      })}
    />,
  );
  const metric = screen.getByRole('region', { name: '可用率' });
  expect(within(metric).getByText('0%')).toBeInTheDocument();
  expect(metric.querySelector('.h-full')).toHaveClass(
    ...HEALTH_DAILY_CLASS.down.split(' '),
  );
  expect(screen.getByText('0 毫秒')).toBeInTheDocument();
  expect(screen.getByTitle('2026-12-01：失败')).toBeInTheDocument();
  expect(screen.getByTitle('2026-12-02：部分失败')).toBeInTheDocument();
});
