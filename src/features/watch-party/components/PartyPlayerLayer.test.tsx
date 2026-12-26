import { act, fireEvent, render, screen } from '@testing-library/react';
import type Artplayer from 'artplayer';
import { useState } from 'react';

import { PartyContext } from '@/features/watch-party/hooks/party-context';
import { PartyProgressGuard } from '@/features/watch-party/lib/party-progress';
import type {
  PartySession,
  PartyState,
} from '@/features/watch-party/lib/party-session';
import type { PartyMessage } from '@/features/watch-party/types';

import { PartyPlayerLayer } from './PartyPlayerLayer';

const message = (
  id: number,
  text: string,
  overrides: Partial<PartyMessage> = {},
): PartyMessage => ({
  id,
  at: id,
  authorId: 'host',
  nickname: '小冰',
  kind: 'chat',
  text,
  ...overrides,
});

function setup() {
  let state = {
    status: 'joined',
    connected: true,
    closedReason: null,
    roomId: 'room',
    selfId: 'me',
    messages: [message(1, '进房前的旧消息')],
  } as unknown as PartyState;
  const listeners = new Set<() => void>();
  const send = jest.fn().mockResolvedValue({ serverNow: 0 });
  const session = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send,
  } as unknown as PartySession;
  const player = document.createElement('div');
  document.body.appendChild(player);
  const button = document.createElement('div');
  const controls = {
    add: jest.fn((option) => {
      button.onclick = option.click;
      option.mounted(button);
    }),
    remove: jest.fn(),
  };
  const events = new Map<string, () => void>();
  const artPlayer = {
    template: { $player: player },
    controls,
    fullscreen: true,
    fullscreenWeb: false,
    on: (name: string, listener: () => void) => events.set(name, listener),
    off: jest.fn(),
  } as unknown as Artplayer;

  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <PartyContext.Provider
        value={{
          session,
          progressGuard: new PartyProgressGuard(),
          pageTargetRef: { current: null },
          remount: jest.fn(),
        }}
      >
        <PartyPlayerLayer
          artPlayer={artPlayer}
          chatOpen={open}
          onChatOpenChange={setOpen}
        />
      </PartyContext.Provider>
    );
  }
  render(<Harness />);
  const update = (patch: Partial<PartyState>) =>
    act(() => {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener());
    });
  const receive = (...messages: PartyMessage[]) =>
    update({ messages: [...state.messages, ...messages] });
  const texts = () =>
    Array.from(player.querySelectorAll('.ice-party-bubble')).map(
      (item) => item.textContent,
    );
  return { artPlayer, button, controls, player, receive, send, texts, update };
}

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  jest.useRealTimers();
  document.body.innerHTML = '';
});

it('只飘新消息，最多三条，六秒后消失', () => {
  const { receive, texts } = setup();
  expect(texts()).toEqual([]);
  receive(message(2, '一'), message(3, '二'));
  act(() => jest.advanceTimersByTime(3_000));
  receive(message(4, '三'), message(5, '四'));
  expect(texts()).toEqual(['小冰二', '小冰三', '小冰四']);
  act(() => jest.advanceTimersByTime(3_000));
  expect(texts()).toEqual(['小冰三', '小冰四']);
  act(() => jest.advanceTimersByTime(3_000));
  expect(texts()).toEqual([]);
});

it('打开输入时常驻最近消息，发送后清空，空内容提交即收起', async () => {
  const { button, send, texts } = setup();
  act(() => button.click());
  expect(texts()).toEqual(['小冰进房前的旧消息']);
  const input = screen.getByRole('textbox', { name: '发送聊天消息' });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: ' 来了 ' } });
  await act(async () => fireEvent.submit(input));
  expect(send).toHaveBeenCalledWith({ action: 'message', text: '来了' });
  expect(input).toHaveValue('');
  await act(async () => fireEvent.submit(input));
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('输入框聚焦时再点聊天按钮会收起，按下按钮不使输入框失焦', () => {
  const { button } = setup();
  act(() => button.click());
  expect(screen.getByRole('textbox')).toHaveFocus();
  expect(fireEvent.mouseDown(button)).toBe(false);
  act(() => button.click());
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('Esc 收起输入，且不冒泡到页面', () => {
  const { button } = setup();
  const onKeyDown = jest.fn();
  document.body.addEventListener('keydown', onKeyDown);
  act(() => button.click());
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(onKeyDown).not.toHaveBeenCalled();
  document.body.removeEventListener('keydown', onKeyDown);
});

it('关闭飘屏后改用未读点提示', () => {
  const { button, receive, texts } = setup();
  act(() => button.click());
  fireEvent.click(screen.getByRole('button', { name: '显示消息飘屏' }));
  act(() => button.click());
  receive(message(2, '在吗'));
  expect(texts()).toEqual([]);
  expect(button).toHaveClass('ice-party-unread');
  act(() => button.click());
  expect(button).not.toHaveClass('ice-party-unread');
});

it('退出房间后移除聊天按钮与输入', () => {
  const { button, controls, update } = setup();
  act(() => button.click());
  update({ status: 'idle', roomId: '', messages: [] });
  expect(controls.remove).toHaveBeenCalledWith('party-chat');
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('连接断开超过两秒才在播放器内提示重连，恢复后撤下', () => {
  const { player, update } = setup();
  update({ connected: false });
  act(() => jest.advanceTimersByTime(1_900));
  expect(player).not.toHaveTextContent('重新连接');
  act(() => jest.advanceTimersByTime(200));
  expect(player).toHaveTextContent('观影室正在重新连接');
  update({ connected: true });
  expect(player).not.toHaveTextContent('重新连接');
});

it.each([
  [true, 1],
  [false, 0],
])('系统全屏为 %s 时，播放器内关房原因出现 %i 次', (fullscreen, count) => {
  const { artPlayer, update } = setup();
  artPlayer.fullscreen = fullscreen;
  update({ status: 'idle', connected: false, closedReason: 'restarting' });
  expect(screen.queryAllByText(/服务正在更新/)).toHaveLength(count);
  act(() => jest.advanceTimersByTime(6_000));
  expect(screen.queryByText(/服务正在更新/)).toBeNull();
});
