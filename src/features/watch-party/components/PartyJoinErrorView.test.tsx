import { fireEvent, render, screen } from '@testing-library/react';

import { PartyJoinErrorView } from './PartyJoinErrorView';

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/hooks/useBackNavigation', () => ({
  useBackNavigation: () => jest.fn(),
}));

it('需要密码时可输入并提交，密码错误时保留输入入口', () => {
  const onSubmitPassword = jest.fn();
  const actions = { onSubmitPassword, onWatchAlone: jest.fn() };
  const { rerender } = render(
    <PartyJoinErrorView
      failure={{ code: 'PASSWORD_REQUIRED', message: '请输入观影室密码' }}
      {...actions}
    />,
  );
  expect(screen.getByRole('button', { name: '进入' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('观影室密码'), {
    target: { value: '1234' },
  });
  fireEvent.click(screen.getByRole('button', { name: '进入' }));
  expect(onSubmitPassword).toHaveBeenCalledWith('1234');

  rerender(
    <PartyJoinErrorView
      failure={{ code: 'WRONG_PASSWORD', message: '观影室密码错误' }}
      {...actions}
    />,
  );
  expect(screen.getByText('观影室密码错误')).toBeInTheDocument();
  expect(screen.getByLabelText('观影室密码')).toBeInTheDocument();
});

it('短链接失效时没有可单独观看的内容，只提供返回', () => {
  render(
    <PartyJoinErrorView
      failure={{ code: 'INVALID_INVITE', message: '观影室不存在或邀请已失效' }}
    />,
  );
  expect(screen.getByRole('button', { name: '返回前页' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '自己观看' })).toBeNull();
  expect(screen.queryByLabelText('观影室密码')).toBeNull();
});
