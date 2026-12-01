import { renderHook } from '@testing-library/react';

import { useBodyScrollLock } from './useBodyScrollLock';

describe('useBodyScrollLock', () => {
  beforeEach(() => {
    document.documentElement.style.overflow = '';
  });

  it('keeps html locked when overlapping locks release in any order and restores original overflow at zero', () => {
    document.documentElement.style.overflow = 'auto';

    const lockA = renderHook(({ active }) => useBodyScrollLock(active), {
      initialProps: { active: true },
    });
    expect(document.documentElement.style.overflow).toBe('hidden');

    const lockB = renderHook(({ active }) => useBodyScrollLock(active), {
      initialProps: { active: true },
    });
    expect(document.documentElement.style.overflow).toBe('hidden');

    // 先释放后加的锁（如关闭 MobileSheet，沉浸层仍开启）
    lockB.rerender({ active: false });
    expect(document.documentElement.style.overflow).toBe('hidden');

    // 重新加锁后按逆序释放（先退沉浸、再关面板）
    lockB.rerender({ active: true });
    lockA.rerender({ active: false });
    expect(document.documentElement.style.overflow).toBe('hidden');

    lockB.rerender({ active: false });
    expect(document.documentElement.style.overflow).toBe('auto');

    lockA.unmount();
    lockB.unmount();
  });
});
