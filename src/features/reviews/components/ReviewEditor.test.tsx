import { act, fireEvent, render, screen } from '@testing-library/react';

import { ReviewEditor } from '@/features/reviews/components/ReviewEditor';
import { installCloseWatcherMock } from '@/test-utils/close-watcher';

const initialReview = {
  rating: 8,
  content: '原有评价',
  is_public: true,
  spoiler: false,
};

describe('ReviewEditor 安卓返回', () => {
  it('内联编辑传入取消回调时安卓返回先退出编辑，保存中保持拒绝', async () => {
    const back = installCloseWatcherMock();
    try {
      let resolveSubmit!: () => void;
      const onSubmit = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveSubmit = resolve;
          }),
      );
      const onCancel = jest.fn();

      render(
        <ReviewEditor
          initial={initialReview}
          workTitle='三体'
          onCancel={onCancel}
          onSubmit={onSubmit}
        />,
      );

      fireEvent.change(screen.getByRole('textbox', { name: '评价内容' }), {
        target: { value: '修改中' },
      });
      fireEvent.click(screen.getByRole('button', { name: '保存' }));

      act(() => back.back());
      expect(onCancel).not.toHaveBeenCalled();

      await act(async () => {
        resolveSubmit();
      });

      act(() => back.back());
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      back.restore();
    }
  });

  it('新建内联评价无取消回调时不登记返回监听', () => {
    const back = installCloseWatcherMock();
    try {
      render(
        <ReviewEditor
          initial={null}
          workTitle='三体'
          onSubmit={jest.fn().mockResolvedValue(undefined)}
        />,
      );
      expect(back.instances).toHaveLength(0);
    } finally {
      back.restore();
    }
  });
});
