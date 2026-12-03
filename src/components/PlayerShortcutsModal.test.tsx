import { writeStorage } from '@/lib/browser-storage';
import { showToast } from '@/lib/toast';
jest.mock('@/lib/browser-storage', () => ({
  readStorage: jest.fn().mockReturnValue(null),
  writeStorage: jest.fn().mockReturnValue(true),
  removeStorage: jest.fn().mockReturnValue(true),
  listStorageKeys: jest.fn().mockReturnValue([]),
}));
jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
  dismissToast: jest.fn(),
}));
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import PlayerShortcutsModal from '@/components/PlayerShortcutsModal';
import { OPEN_PLAYER_SHORTCUTS_EVENT } from '@/lib/player-shortcuts';

jest.mock('@/components/modals/ModalShell', () => ({
  __esModule: true,
  default: ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) =>
    isOpen ? <div>{children}</div> : null,
}));

jest.mock('@/components/modals/ConfirmModal', () => ({
  __esModule: true,
  default: () => null,
}));

describe('PlayerShortcutsModal', () => {
  it('shows only live-safe shortcuts in live mode', () => {
    render(<PlayerShortcutsModal mode='live' />);

    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_PLAYER_SHORTCUTS_EVENT));
    });

    expect(screen.getByText('播放 / 暂停')).toBeInTheDocument();
    expect(screen.getByText('音量 +')).toBeInTheDocument();
    expect(screen.getByText('音量 -')).toBeInTheDocument();
    expect(screen.getByText('全屏')).toBeInTheDocument();
    expect(screen.queryByText('快退 5 秒')).not.toBeInTheDocument();
    expect(screen.queryByText('增加倍速 0.1')).not.toBeInTheDocument();
    expect(screen.queryByText('下一帧')).not.toBeInTheDocument();
    expect(screen.queryByText('下一集')).not.toBeInTheDocument();
  });

  it('ignores Meta combinations while recording and accepts the next supported key', () => {
    render(<PlayerShortcutsModal />);
    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_PLAYER_SHORTCUTS_EVENT));
    });
    fireEvent.click(screen.getByRole('button', { name: '←' }));

    for (const key of ['ArrowLeft', 'k']) {
      const event = new KeyboardEvent('keydown', {
        key,
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      fireEvent(window, event);
      expect(event.defaultPrevented).toBe(false);
      expect(
        screen.getByRole('button', { name: '请按键…' }),
      ).toBeInTheDocument();
    }

    fireEvent.keyDown(window, { key: 'k', shiftKey: true });
    expect(
      screen.getByRole('button', { name: 'Shift + K' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(writeStorage).toHaveBeenLastCalledWith(
      'playerShortcuts',
      expect.any(String),
    );
    const saved = JSON.parse(jest.mocked(writeStorage).mock.calls.at(-1)![1]);
    expect(saved.seekBackward).toEqual({
      key: 'k',
      shiftKey: true,
      altKey: false,
      ctrlKey: false,
    });
  });

  it('places close in the header and reset beside save', () => {
    render(<PlayerShortcutsModal />);

    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_PLAYER_SHORTCUTS_EVENT));
    });

    expect(screen.getByRole('button', { name: '关闭' })).toBeInTheDocument();
    const resetButton = screen.getByRole('button', { name: '重置' });
    expect(resetButton).toBeInTheDocument();
    expect(resetButton.querySelector('svg')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '取消' }),
    ).not.toBeInTheDocument();
  });
});

it('快捷键写入失败保留草稿面板', () => {
  jest.mocked(writeStorage).mockReturnValueOnce(false);
  render(<PlayerShortcutsModal />);
  act(() => {
    window.dispatchEvent(new CustomEvent(OPEN_PLAYER_SHORTCUTS_EVENT));
  });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(screen.getByRole('button', { name: '保存' })).toBeInTheDocument();
  expect(showToast).toHaveBeenCalledWith('快捷键未能保存，请重试', 'error', {
    key: 'local-preference-save',
  });
});
