import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';

import type { CategoryHealthReportItem } from '@/lib/category-health-types';

import { CategoryHealthStatus } from './CategoryHealthStatus';

const item: CategoryHealthReportItem = {
  query: 'a:1',
  level: 'empty',
  score: 86,
  total: 5,
  okCount: 0,
  emptyCount: 5,
  errorCount: 0,
  availability: 1,
  avgLatencyMs: 100,
  lastContentDate: null,
  daily: [
    { date: '2026-12-01', status: 'none' },
    { date: '2026-12-02', status: 'empty' },
  ],
};

it('点按打开详情，逐日数据按日期表达，Escape 关闭', async () => {
  render(
    <CategoryHealthStatus
      item={item}
      loading={false}
      error={false}
      days={7}
      name='短剧'
    />,
  );
  const trigger = screen.getByRole('button', { name: '短剧运行状态：无内容' });
  fireEvent.click(trigger);
  const tooltip = screen.getByRole('tooltip');
  expect(within(tooltip).getByText('86')).toBeInTheDocument();
  expect(within(tooltip).getByText('5 次请求')).toBeInTheDocument();
  expect(within(tooltip).getByTitle('2026-12-01：无样本')).toBeInTheDocument();
  expect(within(tooltip).getByTitle('2026-12-02：无内容')).toBeInTheDocument();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await waitFor(() =>
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument(),
  );
});

it('样本不足时行内显示空分数，详情保留等级与未计分依据', () => {
  render(
    <CategoryHealthStatus
      item={{
        ...item,
        level: 'insufficient',
        score: null,
        total: 3,
        emptyCount: 3,
      }}
      loading={false}
      error={false}
      days={7}
      name='短剧'
    />,
  );
  const trigger = screen.getByRole('button');
  expect(within(trigger).getByText('—')).toBeInTheDocument();
  fireEvent.click(trigger);
  expect(
    within(screen.getByRole('tooltip')).getByText(
      '3 次请求 · 样本不足，未计分',
    ),
  ).toBeInTheDocument();
});

it.each([
  'good',
  'normal',
  'poor',
  'offline',
  'empty',
  'insufficient',
] as const)('%s 仅提供一个可点开的运行状态入口', (level) => {
  render(
    <CategoryHealthStatus
      item={{ ...item, level, score: level === 'insufficient' ? null : 50 }}
      loading={false}
      error={false}
      days={7}
      name='短剧'
    />,
  );
  const triggers = screen.getAllByRole('button');
  expect(triggers).toHaveLength(1);
  expect(triggers[0]).toBeEnabled();
  fireEvent.click(triggers[0]);
  expect(triggers[0]).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('tooltip')).toBeInTheDocument();
});

it('指针跨越间隙进入浮层保留展开，离开延迟关闭，外部交互立即关闭', () => {
  jest.useFakeTimers();
  const pointer = (element: Element, type: string) => {
    const event = new MouseEvent(type, { bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: 'mouse' });
    fireEvent(element, event);
  };
  const { unmount } = render(
    <CategoryHealthStatus
      item={item}
      loading={false}
      error={false}
      days={7}
      name='短剧'
    />,
  );
  try {
    const trigger = screen.getByRole('button');
    pointer(trigger, 'pointerover');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    pointer(trigger, 'pointerout');
    act(() => jest.advanceTimersByTime(100));
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const tooltip = screen.getByRole('tooltip');
    pointer(tooltip, 'pointerover');
    act(() => jest.advanceTimersByTime(200));
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    pointer(tooltip, 'pointerout');
    act(() => jest.advanceTimersByTime(149));
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    act(() => jest.advanceTimersByTime(1));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    for (const close of [
      () => fireEvent.keyDown(document, { key: 'Escape' }),
      () => fireEvent.pointerDown(document.body),
      () => fireEvent.scroll(document),
    ]) {
      pointer(trigger, 'pointerover');
      pointer(trigger, 'pointerout');
      close();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    }
  } finally {
    unmount();
    jest.useRealTimers();
  }
});

it('加载与读取失败均阻止展示过期详情', () => {
  const { rerender } = render(
    <CategoryHealthStatus
      item={item}
      loading
      error={false}
      days={7}
      name='短剧'
    />,
  );
  expect(screen.getByRole('button')).toBeDisabled();
  expect(screen.getByRole('button')).toHaveAttribute('aria-busy', 'true');
  rerender(
    <CategoryHealthStatus
      item={item}
      loading={false}
      error
      days={7}
      name='短剧'
    />,
  );
  expect(
    screen.getByRole('button', { name: '短剧运行状态：读取失败' }),
  ).toBeDisabled();
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
});
