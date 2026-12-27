import { act, fireEvent, render, screen } from '@testing-library/react';

import AdminBatchMenu from '@/features/admin/components/AdminBatchMenu';
import AdminSelectionBar from '@/features/admin/components/AdminSelectionBar';
import { installCloseWatcherMock } from '@/test-utils/close-watcher';

describe('AdminSelectionBar & AdminBatchMenu 安卓返回', () => {
  it('先关闭批量操作菜单，再取消选择，禁用取消时保持拒绝', () => {
    const back = installCloseWatcherMock();
    try {
      const onClear = jest.fn();
      const { rerender } = render(
        <AdminSelectionBar message='已选 2 项' onClear={onClear}>
          <AdminBatchMenu
            disabled={false}
            groups={[{ items: [{ label: '启用', onSelect: jest.fn() }] }]}
          />
        </AdminSelectionBar>,
      );

      fireEvent.click(screen.getByRole('button', { name: '批量操作' }));
      expect(
        screen.getByRole('menu', { name: '批量操作' }),
      ).toBeInTheDocument();

      act(() => back.back());
      expect(screen.queryByRole('menu', { name: '批量操作' })).toBeNull();
      expect(onClear).not.toHaveBeenCalled();

      rerender(
        <AdminSelectionBar message='已选 2 项' onClear={onClear} clearDisabled>
          <AdminBatchMenu
            disabled
            groups={[{ items: [{ label: '启用', onSelect: jest.fn() }] }]}
          />
        </AdminSelectionBar>,
      );
      act(() => back.back());
      expect(onClear).not.toHaveBeenCalled();

      rerender(
        <AdminSelectionBar message='已选 2 项' onClear={onClear}>
          <AdminBatchMenu
            disabled={false}
            groups={[{ items: [{ label: '启用', onSelect: jest.fn() }] }]}
          />
        </AdminSelectionBar>,
      );
      act(() => back.back());
      expect(onClear).toHaveBeenCalledTimes(1);
    } finally {
      back.restore();
    }
  });
});
