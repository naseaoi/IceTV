import { act, fireEvent, render, screen } from '@testing-library/react';

import MobileSheet from '@/components/mobile/MobileSheet';
import { ReviewEditor } from '@/features/reviews/components/ReviewEditor';
import { installCloseWatcherMock } from '@/test-utils/close-watcher';

function restoreProperty(
  target: object,
  key: PropertyKey,
  descriptor: PropertyDescriptor | undefined,
) {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor);
  } else {
    delete (target as Record<PropertyKey, unknown>)[key];
  }
}

function mockDesktopMediaQuery(initialMatches: boolean) {
  const originalMatchMedia = Object.getOwnPropertyDescriptor(
    window,
    'matchMedia',
  );
  let matches = initialMatches;
  const listeners = new Set<() => void>();

  const matchMedia = jest.fn().mockImplementation((query: string) => ({
    get matches() {
      return query === '(min-width: 768px)' ? matches : false;
    },
    addEventListener: jest.fn((event: string, listener: () => void) => {
      if (event === 'change') listeners.add(listener);
    }),
    removeEventListener: jest.fn((event: string, listener: () => void) => {
      if (event === 'change') listeners.delete(listener);
    }),
  }));

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: matchMedia,
  });

  return {
    setMatches(next: boolean) {
      matches = next;
      act(() => {
        for (const listener of [...listeners]) {
          listener();
        }
      });
    },
    get listenerCount() {
      return listeners.size;
    },
    restore() {
      restoreProperty(window, 'matchMedia', originalMatchMedia);
    },
  };
}

describe('MobileSheet', () => {
  it('默认在宽屏下自动关闭，且在视口变宽时关闭', () => {
    const media = mockDesktopMediaQuery(true);
    try {
      const onClose = jest.fn();
      render(
        <MobileSheet open title='测试面板' onClose={onClose}>
          <div>内容</div>
        </MobileSheet>,
      );
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      media.restore();
    }

    const narrowMedia = mockDesktopMediaQuery(false);
    try {
      const onClose = jest.fn();
      render(
        <MobileSheet open title='测试面板' onClose={onClose}>
          <div>内容</div>
        </MobileSheet>,
      );
      expect(onClose).not.toHaveBeenCalled();

      narrowMedia.setMatches(true);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      narrowMedia.restore();
    }
  });

  it('allowWide 为真时宽屏下打开不会自动关闭，不隐藏且保留键盘关闭', () => {
    const media = mockDesktopMediaQuery(true);
    try {
      const onClose = jest.fn();
      render(
        <MobileSheet open allowWide title='换源' onClose={onClose}>
          <div>内容</div>
        </MobileSheet>,
      );

      expect(onClose).not.toHaveBeenCalled();
      expect(media.listenerCount).toBe(0);

      const dialog = screen.getByRole('dialog', { name: '换源' });
      expect(dialog.parentElement?.className).not.toContain('md:hidden');

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      media.restore();
    }
  });
});

it('安卓返回关闭底部面板，退场期间释放监听', () => {
  const back = installCloseWatcherMock();
  const media = mockDesktopMediaQuery(false);
  try {
    const onClose = jest.fn();
    const { rerender } = render(
      <MobileSheet open title='选集' onClose={onClose}>
        内容
      </MobileSheet>,
    );
    act(() => back.back());
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(
      <MobileSheet open={false} title='选集' onClose={onClose}>
        内容
      </MobileSheet>,
    );
    expect(back.instances.every((watcher) => watcher.destroyed)).toBe(true);
  } finally {
    media.restore();
    back.restore();
  }
});

it('安卓返回在MobileSheet退场前释放内联编辑监听', () => {
  const back = installCloseWatcherMock();
  const media = mockDesktopMediaQuery(false);
  try {
    const { rerender } = render(
      <MobileSheet open title='评价' onClose={jest.fn()}>
        <ReviewEditor
          initial={null}
          workTitle='三体'
          onSubmit={jest.fn()}
          onCancel={jest.fn()}
        />
      </MobileSheet>,
    );
    expect(back.instances.filter((w) => !w.destroyed)).toHaveLength(2);
    rerender(
      <MobileSheet open={false} title='评价' onClose={jest.fn()}>
        {null}
      </MobileSheet>,
    );
    expect(screen.getByLabelText('评价内容')).toBeInTheDocument();
    expect(back.instances.every((w) => w.destroyed)).toBe(true);
  } finally {
    back.restore();
    media.restore();
  }
});
