import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';

import { ReviewEditor } from '@/features/reviews/components/ReviewEditor';
import { installCloseWatcherMock } from '@/test-utils/close-watcher';

import ModalShell, { useDeferredClose } from './ModalShell';

function DeferredPanel({ onClose }: { onClose: () => void }) {
  const [open, requestClose] = useDeferredClose(onClose);
  return (
    <ModalShell isOpen={open} onClose={requestClose}>
      <button type='button' onClick={requestClose}>
        关闭
      </button>
    </ModalShell>
  );
}

function SwitchingPanels() {
  const [panel, setPanel] = useState<'profile' | 'password' | null>(null);
  return (
    <>
      <button type='button' onClick={() => setPanel('profile')}>
        打开资料
      </button>
      {panel === 'profile' && (
        <ModalShell isOpen onClose={() => setPanel(null)}>
          <button type='button' onClick={() => setPanel('password')}>
            修改密码
          </button>
        </ModalShell>
      )}
      {panel === 'password' && (
        <ModalShell isOpen onClose={() => setPanel(null)}>
          密码表单
        </ModalShell>
      )}
    </>
  );
}

function SwitchingToPendingPanel() {
  const [panel, setPanel] = useState<'profile' | 'password' | null>(null);
  const [ready, setReady] = useState(false);
  return (
    <>
      <button type='button' onClick={() => setPanel('profile')}>
        打开资料
      </button>
      <button type='button' onClick={() => setReady(true)}>
        内容就绪
      </button>
      {panel === 'profile' && (
        <ModalShell isOpen onClose={() => setPanel(null)}>
          <button
            type='button'
            onClick={() => {
              setReady(false);
              setPanel('password');
            }}
          >
            修改密码
          </button>
        </ModalShell>
      )}
      {panel === 'password' && (
        <ModalShell isOpen pending={!ready} onClose={() => setPanel(null)}>
          {ready && <div>密码表单</div>}
        </ModalShell>
      )}
    </>
  );
}

function PendingInitialFocus({ pending }: { pending: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <ModalShell
      isOpen
      pending={pending}
      onClose={jest.fn()}
      initialFocusRef={inputRef}
    >
      <input ref={inputRef} aria-label='目标输入' />
    </ModalShell>
  );
}

function backdrop() {
  return document.querySelector('.motion-backdrop');
}

describe('ModalShell', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('Esc 只关闭最上层弹窗', () => {
    const closeOuter = jest.fn();
    const closeInner = jest.fn();
    render(
      <ModalShell isOpen onClose={closeOuter}>
        外层
        <ModalShell isOpen onClose={closeInner}>
          内层
        </ModalShell>
      </ModalShell>,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closeInner).toHaveBeenCalledTimes(1);
    expect(closeOuter).not.toHaveBeenCalled();
  });

  it('只有按下和点击都在遮罩区域上才关闭，面板内拖出松开不关闭', () => {
    const onClose = jest.fn();
    render(
      <ModalShell isOpen onClose={onClose}>
        <input aria-label='名称' />
      </ModalShell>,
    );
    const center = backdrop()!.nextElementSibling as HTMLElement;

    // 框选文字拖出面板：按下在面板内，click 落在居中容器上
    fireEvent.pointerDown(screen.getByLabelText('名称'));
    fireEvent.click(center);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.pointerDown(center);
    fireEvent.click(center);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('按在滚动容器自身（滚动条）上不关闭', () => {
    const onClose = jest.fn();
    render(
      <ModalShell isOpen onClose={onClose}>
        内容
      </ModalShell>,
    );
    const overlay = screen.getByRole('presentation');

    fireEvent.pointerDown(overlay);
    fireEvent.click(overlay);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('延迟关闭在退场结束后才通知父组件', () => {
    const onClose = jest.fn();
    render(<DeferredPanel onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '关闭' })).toBeInTheDocument();

    act(() => {
      jest.advanceTimersByTime(130);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('从一个弹窗直接切到另一个弹窗时压暗不中断，单独打开仍淡入', () => {
    render(<SwitchingPanels />);
    fireEvent.click(screen.getByRole('button', { name: '打开资料' }));
    expect(backdrop()).toHaveAttribute('data-open', 'false');
    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(backdrop()).toHaveAttribute('data-open', 'true');

    fireEvent.click(screen.getByRole('button', { name: '修改密码' }));
    expect(screen.getByText('密码表单')).toBeInTheDocument();
    expect(document.querySelectorAll('.motion-backdrop')).toHaveLength(1);
    expect(backdrop()).toHaveAttribute('data-open', 'true');
  });

  it('接力后 pending 期间保持遮罩打开与滚动锁且不渲染面板，就绪后面板出现', () => {
    render(<SwitchingToPendingPanel />);
    fireEvent.click(screen.getByRole('button', { name: '打开资料' }));
    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(backdrop()).toHaveAttribute('data-open', 'true');

    fireEvent.click(screen.getByRole('button', { name: '修改密码' }));
    expect(backdrop()).toHaveAttribute('data-open', 'true');
    expect(document.documentElement.style.overflow).toBe('hidden');
    expect(screen.queryByText('密码表单')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '内容就绪' }));
    expect(backdrop()).toHaveAttribute('data-open', 'true');
    expect(screen.getByText('密码表单')).toBeInTheDocument();
    const dialogWrapper = screen.getByText('密码表单').parentElement!;
    expect(dialogWrapper).toHaveAttribute('data-open', 'false');
    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(dialogWrapper).toHaveAttribute('data-open', 'true');
  });

  it('pending 期间点遮罩与 Esc 可关闭，关闭后内容就绪不再出现面板且释放滚动锁', () => {
    const onClose = jest.fn();
    const { rerender } = render(
      <ModalShell isOpen pending onClose={onClose}>
        <div>延迟内容</div>
      </ModalShell>,
    );
    expect(screen.queryByText('延迟内容')).not.toBeInTheDocument();
    expect(document.documentElement.style.overflow).toBe('hidden');

    const center = backdrop()!.nextElementSibling as HTMLElement;
    fireEvent.pointerDown(center);
    fireEvent.click(center);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);

    rerender(
      <ModalShell isOpen={false} pending onClose={onClose}>
        <div>延迟内容</div>
      </ModalShell>,
    );
    rerender(
      <ModalShell isOpen={false} pending={false} onClose={onClose}>
        <div>延迟内容</div>
      </ModalShell>,
    );
    expect(screen.queryByText('延迟内容')).not.toBeInTheDocument();

    act(() => {
      jest.advanceTimersByTime(130);
    });
    expect(document.documentElement.style.overflow).toBe('');
  });

  it('pending 期间安卓返回可关闭', () => {
    const back = installCloseWatcherMock();
    try {
      const onClose = jest.fn();
      render(
        <ModalShell isOpen pending closeOnBackdrop={false} onClose={onClose}>
          <div>延迟内容</div>
        </ModalShell>,
      );
      expect(screen.queryByText('延迟内容')).not.toBeInTheDocument();
      act(() => back.back());
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      back.restore();
    }
  });

  it('initialFocusRef 在 pending 结束、面板挂载后才聚焦', () => {
    const { rerender } = render(<PendingInitialFocus pending />);
    expect(screen.queryByLabelText('目标输入')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('presentation'));

    rerender(<PendingInitialFocus pending={false} />);
    expect(document.activeElement).toBe(screen.getByLabelText('目标输入'));
  });

  it('pending 期间焦点移到背景页面时，面板出现后收回到弹窗', () => {
    const shell = (pending: boolean) => (
      <>
        <button type='button'>背景按钮</button>
        <ModalShell isOpen pending={pending} onClose={jest.fn()}>
          内容
        </ModalShell>
      </>
    );
    const { rerender } = render(shell(true));
    screen.getByRole('button', { name: '背景按钮' }).focus();

    rerender(shell(false));
    expect(screen.getByRole('presentation')).toHaveFocus();
  });
});

it('安卓返回与 Esc 一样关闭弹窗，不受遮罩关闭开关限制', () => {
  const back = installCloseWatcherMock();
  try {
    const onClose = jest.fn();
    const { rerender } = render(
      <ModalShell isOpen closeOnBackdrop={false} onClose={onClose}>
        内容
      </ModalShell>,
    );
    act(() => back.back());
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(
      <ModalShell isOpen={false} onClose={onClose}>
        内容
      </ModalShell>,
    );
    expect(back.instances.every((watcher) => watcher.destroyed)).toBe(true);
  } finally {
    back.restore();
  }
});

it('安卓返回在ModalShell退场前释放内联编辑监听', () => {
  const back = installCloseWatcherMock();
  try {
    const { rerender } = render(
      <ModalShell isOpen onClose={jest.fn()}>
        <ReviewEditor
          initial={null}
          workTitle='三体'
          onSubmit={jest.fn()}
          onCancel={jest.fn()}
        />
      </ModalShell>,
    );
    expect(back.instances.filter((w) => !w.destroyed)).toHaveLength(2);
    rerender(
      <ModalShell isOpen={false} onClose={jest.fn()}>
        {null}
      </ModalShell>,
    );
    expect(screen.getByLabelText('评价内容')).toBeInTheDocument();
    expect(back.instances.every((w) => w.destroyed)).toBe(true);
  } finally {
    back.restore();
  }
});
