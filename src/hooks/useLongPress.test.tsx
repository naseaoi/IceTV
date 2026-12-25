import { act, fireEvent, render, screen } from '@testing-library/react';

import { useLongPress } from './useLongPress';

const onLongPress = jest.fn();
const onClick = jest.fn();

function Target() {
  return (
    <div data-testid='target' {...useLongPress({ onLongPress, onClick })} />
  );
}

function setup() {
  const { unmount } = render(<Target />);
  const target = screen.getByTestId('target');
  const start = () =>
    fireEvent.touchStart(target, { touches: [{ clientX: 0, clientY: 0 }] });
  return { target, start, unmount };
}
const hold = () => act(() => jest.advanceTimersByTime(500));

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());

it('短按触发点击，长按松手不再触发点击', () => {
  const { target, start } = setup();
  start();
  fireEvent.touchEnd(target);
  expect(onClick).toHaveBeenCalledTimes(1);

  start();
  hold();
  fireEvent.touchEnd(target);
  expect(onLongPress).toHaveBeenCalledTimes(1);
  expect(onClick).toHaveBeenCalledTimes(1);
});

it('移动或系统取消手势后两者都不触发，且不影响下一次', () => {
  const { target, start } = setup();
  start();
  fireEvent.touchMove(target, { touches: [{ clientX: 0, clientY: 20 }] });
  hold();
  fireEvent.touchEnd(target);
  start();
  fireEvent.touchCancel(target);
  hold();
  expect(onLongPress).not.toHaveBeenCalled();
  expect(onClick).not.toHaveBeenCalled();

  start();
  hold();
  expect(onLongPress).toHaveBeenCalledTimes(1);
});

it('按住期间卸载不再触发长按', () => {
  const { start, unmount } = setup();
  start();
  unmount();
  hold();
  expect(onLongPress).not.toHaveBeenCalled();
});
