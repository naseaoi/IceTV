import { render, screen } from '@testing-library/react';
import { useLinkStatus } from 'next/link';

import NavigationPendingOverlay, {
  LinkNavigationPendingOverlay,
} from './NavigationPendingOverlay';

jest.mock('next/link', () => ({ useLinkStatus: jest.fn() }));

beforeEach(() => {
  jest.mocked(useLinkStatus).mockReturnValue({ pending: false });
});

test('只在导航等待期间展示共享遮罩', () => {
  const { rerender } = render(<NavigationPendingOverlay pending={false} />);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  rerender(<NavigationPendingOverlay pending />);
  expect(screen.getByRole('status', { name: '正在打开' })).toBeInTheDocument();
  rerender(<NavigationPendingOverlay pending={false} />);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('Link 导航与触屏或菜单导航共用反馈', () => {
  const { rerender } = render(<LinkNavigationPendingOverlay />);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();

  jest.mocked(useLinkStatus).mockReturnValue({ pending: true });
  rerender(<LinkNavigationPendingOverlay />);
  expect(screen.getByRole('status', { name: '正在打开' })).toBeInTheDocument();

  jest.mocked(useLinkStatus).mockReturnValue({ pending: false });
  rerender(<LinkNavigationPendingOverlay pending />);
  expect(screen.getByRole('status', { name: '正在打开' })).toBeInTheDocument();
});
