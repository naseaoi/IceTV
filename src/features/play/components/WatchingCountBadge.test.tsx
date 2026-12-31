import { fireEvent, render, screen } from '@testing-library/react';

import { WatchingCountBadge } from '@/features/play/components/WatchingCountBadge';

describe('WatchingCountBadge', () => {
  it('少于 2 人时不渲染，达到 2 人时显示并随人数更新不重挂', () => {
    const { container, rerender } = render(
      <WatchingCountBadge viewerCount={0} />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(<WatchingCountBadge viewerCount={1} />);
    expect(container).toBeEmptyDOMElement();

    rerender(<WatchingCountBadge viewerCount={2} />);
    const badge = container.firstElementChild;
    expect(badge).not.toBeNull();
    expect(badge?.tagName).toBe('SPAN');
    expect(badge).toHaveTextContent('2人在看');

    rerender(<WatchingCountBadge viewerCount={3} />);
    expect(container.firstElementChild).toBe(badge);
    expect(badge).toHaveTextContent('3人在看');
  });

  it('可邀请时渲染为按钮并支持禁用，不可邀请时渲染为无悬停效果的 span', () => {
    const onInviteViewers = jest.fn();
    const { container, rerender } = render(
      <WatchingCountBadge viewerCount={2} onInviteViewers={onInviteViewers} />,
    );

    const button = screen.getByRole('button', { name: /2\s*人在看/ });
    expect(button).toHaveTextContent('2人在看');
    expect(button).toHaveAttribute('title', '邀请在看的人一起看');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onInviteViewers).toHaveBeenCalledTimes(1);

    rerender(
      <WatchingCountBadge
        viewerCount={2}
        onInviteViewers={onInviteViewers}
        disabled
      />,
    );
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onInviteViewers).toHaveBeenCalledTimes(1);

    const wrapper = container.firstElementChild;
    expect(container.querySelector('.watching-dot-ring')).not.toBeNull();
    fireEvent.animationEnd(container.querySelector('.watching-dot-ring')!);
    rerender(<WatchingCountBadge viewerCount={2} />);
    expect(screen.queryByRole('button', { name: /2\s*人在看/ })).toBeNull();
    // 更换元素后出现动画不重播
    expect(container.firstElementChild).toBe(wrapper);
    expect(container.querySelector('.watching-dot-ring')).toBeNull();
    const span = wrapper!.firstElementChild as HTMLElement;
    expect(span.tagName).toBe('SPAN');
    expect(span).toHaveTextContent('2人在看');
    expect(span.className).not.toMatch(/hover:/);
  });
});
