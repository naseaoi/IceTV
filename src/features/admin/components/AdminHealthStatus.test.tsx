import { act, fireEvent, render, screen } from '@testing-library/react';

import { AdminHealthStatus } from './AdminHealthStatus';

function renderStatus(disabled = false) {
  return render(
    <AdminHealthStatus
      label='测试运行状态'
      scoreLabel='质量 80'
      scoreClassName='text-gray-700'
      disabled={disabled}
    >
      <p>指标详情</p>
    </AdminHealthStatus>,
  );
}

it('结构化详情入口保留 portal 和键盘打开行为', () => {
  const { container } = render(
    <AdminHealthStatus
      label='结构化运行状态'
      scoreLabel='80'
      scoreClassName='text-gray-700'
      scoreContent={<span>80</span>}
    >
      <section aria-label='搜索可用'>95%</section>
    </AdminHealthStatus>,
  );
  const trigger = screen.getByRole('button');
  fireEvent.click(trigger, { detail: 0 });
  const panel = screen.getByRole('tooltip');
  expect(panel.parentElement).toBe(document.body);
  expect(container).not.toContainElement(panel);
  expect(screen.getByRole('region', { name: '搜索可用' })).toHaveTextContent(
    '95%',
  );
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

function pointer(element: Element, type: string, pointerType = 'mouse') {
  const event = new MouseEvent(type, { bubbles: true });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  fireEvent(element, event);
}

it('悬停跨越间隙进入浮层取消关闭，离开 150ms 关闭', () => {
  jest.useFakeTimers();
  const { unmount } = renderStatus();
  try {
    const trigger = screen.getByRole('button');
    pointer(trigger, 'pointerover');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    pointer(trigger, 'pointerout');
    act(() => jest.advanceTimersByTime(100));
    const panel = screen.getByRole('tooltip');
    pointer(panel, 'pointerover');
    act(() => jest.advanceTimersByTime(200));
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    pointer(panel, 'pointerout');
    act(() => jest.advanceTimersByTime(149));
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    act(() => jest.advanceTimersByTime(1));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  } finally {
    unmount();
    jest.useRealTimers();
  }
});

it('触摸仅点按打开，再次点按关闭，关联浮层的无障碍说明', () => {
  renderStatus();
  const trigger = screen.getByRole('button');
  pointer(trigger, 'pointerover', 'touch');
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  pointer(trigger, 'pointerdown', 'touch');
  fireEvent.focus(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(trigger).toHaveAttribute(
    'aria-describedby',
    screen.getByRole('tooltip').id,
  );
  pointer(trigger, 'pointerout', 'touch');
  pointer(trigger, 'pointerdown', 'touch');
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

it.each(['escape', 'outside', 'scroll', 'resize', 'blur'])(
  '%s 立即关闭浮层',
  (event) => {
    renderStatus();
    const trigger = screen.getByRole('button');
    fireEvent.click(trigger);
    const panel = screen.getByRole('tooltip');
    fireEvent.pointerDown(panel);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    if (event === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
    if (event === 'outside') fireEvent.pointerDown(document.body);
    if (event === 'scroll') fireEvent.scroll(document.body);
    if (event === 'resize') fireEvent.resize(window);
    if (event === 'blur') fireEvent.blur(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  },
);

it('禁用时保持入口并阻止展开', () => {
  renderStatus(true);
  const trigger = screen.getByRole('button');
  expect(trigger).toBeDisabled();
  pointer(trigger, 'pointerover');
  fireEvent.click(trigger);
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
});

it('点击 A 后悬停 B 即时替换旧浮层，鼠标点击仍遵守离开关闭', () => {
  jest.useFakeTimers();
  const { unmount } = render(
    <>
      {['A', 'B'].map((label) => (
        <AdminHealthStatus
          key={label}
          label={label}
          scoreLabel='质量 80'
          scoreClassName='text-gray-700'
        >
          <p>{label}详情</p>
        </AdminHealthStatus>
      ))}
    </>,
  );
  try {
    const a = screen.getByRole('button', { name: 'A' });
    const b = screen.getByRole('button', { name: 'B' });
    pointer(a, 'pointerover');
    pointer(a, 'pointerdown');
    fireEvent.click(a, { detail: 1 });
    pointer(a, 'pointerout');
    pointer(b, 'pointerover');
    expect(a).toHaveAttribute('aria-expanded', 'false');
    expect(b).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('tooltip')).toHaveLength(1);
    expect(screen.getByRole('tooltip')).toHaveTextContent('B详情');
    fireEvent.blur(a);
    expect(screen.getAllByRole('tooltip')).toHaveLength(1);
    pointer(b, 'pointerdown');
    fireEvent.click(b, { detail: 1 });
    pointer(b, 'pointerout');
    act(() => jest.advanceTimersByTime(150));
    expect(b).toHaveAttribute('aria-expanded', 'false');
    pointer(a, 'pointerover');
    expect(screen.getAllByRole('tooltip')).toHaveLength(1);
    expect(screen.getByRole('tooltip')).toHaveTextContent('A详情');
  } finally {
    unmount();
    jest.useRealTimers();
  }
});

it('触摸固定的浮层也被新悬停的浮层替换', () => {
  render(
    <>
      {['A', 'B'].map((label) => (
        <AdminHealthStatus
          key={label}
          label={label}
          scoreLabel='质量 80'
          scoreClassName='text-gray-700'
        >
          <p>{label}详情</p>
        </AdminHealthStatus>
      ))}
    </>,
  );
  const a = screen.getByRole('button', { name: 'A' });
  pointer(a, 'pointerdown', 'touch');
  fireEvent.click(a);
  pointer(a, 'pointerout', 'touch');
  const b = screen.getByRole('button', { name: 'B' });
  pointer(b, 'pointerover');
  expect(a).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getAllByRole('tooltip')).toHaveLength(1);
  expect(screen.getByRole('tooltip')).toHaveTextContent('B详情');
});

it('短视口约束浮层高度，内部滚动保持展开，列表滚动关闭', () => {
  const height = window.innerHeight;
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    value: 320,
  });
  const { unmount } = renderStatus();
  try {
    const trigger = screen.getByRole('button');
    fireEvent.click(trigger);
    const panel = screen.getByRole('tooltip');
    expect(panel).toHaveStyle({ maxHeight: '304px' });
    expect(panel).toHaveClass('overflow-y-auto', 'overscroll-contain');
    fireEvent.scroll(panel);
    fireEvent.scroll(screen.getByText('指标详情'));
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.scroll(trigger.parentElement!);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  } finally {
    unmount();
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: height,
    });
  }
});

it('Tab 聚焦打开，Enter/Space 保持展开，Esc 关闭后可重新激活，失焦关闭', () => {
  renderStatus();
  const trigger = screen.getByRole('button');
  const matches = jest
    .spyOn(trigger, 'matches')
    .mockImplementation((selector) => selector === ':focus-visible');
  try {
    fireEvent.keyDown(document, { key: 'Tab' });
    fireEvent.focus(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    for (const key of ['Enter', ' ']) {
      fireEvent.keyDown(trigger, { key });
      fireEvent.click(trigger, { detail: 0 });
      fireEvent.keyUp(trigger, { key });
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      fireEvent.keyDown(trigger, { key: 'Escape' });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      fireEvent.keyDown(trigger, { key });
      fireEvent.click(trigger, { detail: 0 });
      fireEvent.keyUp(trigger, { key });
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
    }
    const panel = screen.getByRole('tooltip');
    fireEvent.blur(trigger, { relatedTarget: panel });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.blur(panel, { relatedTarget: document.body });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.focus(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.blur(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  } finally {
    matches.mockRestore();
  }
});
