import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';

import { installCloseWatcherMock } from '@/test-utils/close-watcher';

import { useCloseOnBack } from './useCloseOnBack';

describe('useCloseOnBack', () => {
  let mock: ReturnType<typeof installCloseWatcherMock>;
  afterEach(() => mock.restore());

  it('非安卓设备保持原有返回行为', () => {
    mock = installCloseWatcherMock('Mozilla/5.0 Windows NT 10.0');
    renderHook(() => useCloseOnBack(true, jest.fn()));
    expect(mock.instances).toHaveLength(0);
  });

  it('仅打开时创建，关闭及卸载时销毁', () => {
    mock = installCloseWatcherMock();
    const { rerender, unmount } = renderHook(
      ({ active }) => useCloseOnBack(active, jest.fn()),
      { initialProps: { active: false } },
    );
    expect(mock.instances).toHaveLength(0);
    rerender({ active: true });
    expect(mock.instances).toHaveLength(1);
    rerender({ active: false });
    expect(mock.instances[0].destroy).toHaveBeenCalledTimes(1);
    rerender({ active: true });
    unmount();
    expect(mock.instances[1].destroy).toHaveBeenCalledTimes(1);
  });

  it('返回使用最新回调，关闭后销毁且不重新监听', () => {
    mock = installCloseWatcherMock();
    const first = jest.fn();
    const latest = jest.fn();
    const { rerender, result } = renderHook(
      ({ onClose }) => {
        const [active, setActive] = useState(true);
        useCloseOnBack(active, () => {
          onClose();
          setActive(false);
        });
        return active;
      },
      { initialProps: { onClose: first } },
    );
    rerender({ onClose: latest });
    expect(mock.instances).toHaveLength(1);
    act(() => mock.back());
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(false);
    expect(mock.instances[0].destroy).toHaveBeenCalledTimes(1);
    expect(mock.instances).toHaveLength(1);
  });

  it('关闭回调保留打开状态时重新监听，支持子视图与保存中的弹窗', () => {
    mock = installCloseWatcherMock();
    const onClose = jest.fn();
    renderHook(() => useCloseOnBack(true, onClose));
    act(() => mock.back());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mock.instances[0].destroy).toHaveBeenCalledTimes(1);
    expect(mock.instances).toHaveLength(2);
    act(() => mock.back());
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('浏览器不支持时不创建监听、不触发回调', () => {
    mock = installCloseWatcherMock();
    Reflect.deleteProperty(window, 'CloseWatcher');
    const onClose = jest.fn();
    const { unmount } = renderHook(() => useCloseOnBack(true, onClose));
    unmount();
    expect(mock.instances).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
  });
});
