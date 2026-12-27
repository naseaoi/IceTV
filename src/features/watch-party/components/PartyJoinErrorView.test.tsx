import { fireEvent, render, screen } from '@testing-library/react';

import { PartyJoinErrorView } from './PartyJoinErrorView';

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/hooks/useBackNavigation', () => ({
  useBackNavigation: () => jest.fn(),
}));

it('需要密码时可输入并提交，提供自己观看，密码错误时保留输入并在原表单提示并重新聚焦', () => {
  const onSubmitPassword = jest.fn();
  const onWatchAlone = jest.fn();
  const actions = { onSubmitPassword, onWatchAlone };
  const { rerender } = render(
    <PartyJoinErrorView
      failure={{ code: 'PASSWORD_REQUIRED', message: '请输入观影室密码' }}
      {...actions}
    />,
  );
  const input = screen.getByLabelText('观影室密码');
  const submitButton = screen.getByRole('button', { name: '进入' });
  expect(submitButton).toBeDisabled();
  expect(screen.getByRole('button', { name: '自己观看' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();

  fireEvent.change(input, { target: { value: '1234' } });
  fireEvent.click(submitButton);
  expect(onSubmitPassword).toHaveBeenCalledWith('1234');

  // 提交期间保持表单挂载，输入框与提交按钮禁用并显示 Spinner，自己观看仍可用
  rerender(
    <PartyJoinErrorView
      failure={{ code: 'PASSWORD_REQUIRED', message: '请输入观影室密码' }}
      submitting
      {...actions}
    />,
  );
  expect(input).toBeDisabled();
  expect(submitButton).toBeDisabled();
  expect(submitButton).toHaveAttribute('aria-busy', 'true');
  expect(submitButton.querySelector('.ice-spinner')).not.toBeNull();
  expect(screen.getByRole('button', { name: '自己观看' })).toBeEnabled();
  fireEvent.submit(input.closest('form')!);
  expect(onSubmitPassword).toHaveBeenCalledTimes(1);

  // 失败后在原表单显示 alert 并重新聚焦输入框，保留内容以支持同一密码再次提交
  rerender(
    <PartyJoinErrorView
      failure={{ code: 'WRONG_PASSWORD', message: '观影室密码错误' }}
      submitting={false}
      {...actions}
    />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('观影室密码错误');
  expect(input).toBeEnabled();
  expect(input).toHaveValue('1234');
  expect(input).toHaveFocus();

  fireEvent.click(submitButton);
  expect(onSubmitPassword).toHaveBeenCalledTimes(2);
  expect(onSubmitPassword).toHaveBeenLastCalledWith('1234');

  fireEvent.click(screen.getByRole('button', { name: '自己观看' }));
  expect(onWatchAlone).toHaveBeenCalledTimes(1);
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

it.each(['NETWORK', 'INTERNAL_ERROR', 'RATE_LIMITED', 'RESTARTING'])(
  '曾要求过密码后遇到临时错误 %s 保留表单并可重试，确定性失败则切回错误页',
  (tempCode) => {
    const onSubmitPassword = jest.fn();
    const actions = { onSubmitPassword, onWatchAlone: jest.fn() };
    const { rerender } = render(
      <PartyJoinErrorView
        failure={{ code: 'PASSWORD_REQUIRED', message: '请输入观影室密码' }}
        {...actions}
      />,
    );
    const input = screen.getByLabelText('观影室密码');
    fireEvent.change(input, { target: { value: '1234' } });

    rerender(
      <PartyJoinErrorView
        failure={{ code: tempCode, message: '网络连接失败，请稍后重试' }}
        {...actions}
      />,
    );
    expect(screen.getByLabelText('观影室密码')).toBe(input);
    expect(input).toHaveValue('1234');
    expect(screen.getByRole('alert')).toHaveTextContent(
      '网络连接失败，请稍后重试',
    );
    fireEvent.click(screen.getByRole('button', { name: '进入' }));
    expect(onSubmitPassword).toHaveBeenCalledWith('1234');

    // 确定性失败不再保留密码表单
    rerender(
      <PartyJoinErrorView
        failure={{ code: 'ROOM_FULL', message: '观影室已满' }}
        {...actions}
      />,
    );
    expect(screen.queryByLabelText('观影室密码')).toBeNull();
    expect(screen.getByText('观影室已满')).toBeInTheDocument();
  },
);

it('未曾要求密码时遇到临时错误直接展示错误页而不显示密码输入框', () => {
  render(
    <PartyJoinErrorView
      failure={{ code: 'NETWORK', message: '网络连接失败，请稍后重试' }}
      onSubmitPassword={jest.fn()}
      onWatchAlone={jest.fn()}
    />,
  );
  expect(screen.queryByLabelText('观影室密码')).toBeNull();
  expect(screen.getByText('网络连接失败，请稍后重试')).toBeInTheDocument();
});

it('重新提交密码期间隐藏上一次错误，再次返回相同错误时重新挂载告警节点并重新聚焦', () => {
  const actions = { onSubmitPassword: jest.fn(), onWatchAlone: jest.fn() };
  const { rerender } = render(
    <PartyJoinErrorView
      failure={{ code: 'PASSWORD_REQUIRED', message: '请输入观影室密码' }}
      {...actions}
    />,
  );
  const input = screen.getByLabelText('观影室密码');
  fireEvent.change(input, { target: { value: '1234' } });

  rerender(
    <PartyJoinErrorView
      failure={{ code: 'WRONG_PASSWORD', message: '观影室密码错误' }}
      submitting={false}
      {...actions}
    />,
  );
  const firstAlert = screen.getByRole('alert');
  expect(firstAlert).toHaveTextContent('观影室密码错误');

  // 重新提交期间隐藏上一次错误
  rerender(
    <PartyJoinErrorView
      failure={{ code: 'WRONG_PASSWORD', message: '观影室密码错误' }}
      submitting
      {...actions}
    />,
  );
  expect(screen.queryByRole('alert')).toBeNull();

  // 连续两次相同错误会重新挂载 alert 以触发重新播报，并重新聚焦输入框
  rerender(
    <PartyJoinErrorView
      failure={{ code: 'WRONG_PASSWORD', message: '观影室密码错误' }}
      submitting={false}
      {...actions}
    />,
  );
  const secondAlert = screen.getByRole('alert');
  expect(secondAlert).toHaveTextContent('观影室密码错误');
  expect(secondAlert).not.toBe(firstAlert);
  expect(input).toHaveFocus();
});
