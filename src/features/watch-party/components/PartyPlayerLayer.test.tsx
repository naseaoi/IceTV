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
import {
  readPartyBubbleEnabled,
  writePartyBubbleEnabled,
} from '@/lib/local-preferences';
import { showToast } from '@/lib/toast';
import { installCloseWatcherMock } from '@/test-utils/close-watcher';

import { PartyPlayerLayer } from './PartyPlayerLayer';

jest.mock('@/lib/toast', () => ({ showToast: jest.fn() }));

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
  const videoContainer = document.createElement('div');
  videoContainer.setAttribute('data-player-video', '');
  const container = document.createElement('div');
  const player = document.createElement('div');
  container.appendChild(player);
  videoContainer.appendChild(container);
  document.body.appendChild(videoContainer);
  const button = document.createElement('div');
  const controls = {
    add: jest.fn((option) => {
      button.onclick = option.click;
      option.mounted(button);
    }),
    remove: jest.fn(),
  };
  const events = new Map<string, Set<() => void>>();
  const notice = { show: '' };
  const artPlayer = {
    template: { $container: container, $player: player },
    controls,
    notice,
    fullscreen: true,
    fullscreenWeb: false,
    on: (name: string, listener: () => void) => {
      const set = events.get(name) ?? new Set();
      set.add(listener);
      events.set(name, set);
    },
    off: jest.fn((name: string, listener: () => void) => {
      events.get(name)?.delete(listener);
    }),
  } as unknown as Artplayer;
  const emit = (name: string) =>
    act(() => {
      events.get(name)?.forEach((listener) => listener());
    });

  function Harness() {
    const [open, setOpen] = useState(false);
    const [bubblesEnabled, setBubblesEnabled] = useState(
      readPartyBubbleEnabled,
    );
    return (
      <PartyContext.Provider
        value={{
          session,
          progressGuard: new PartyProgressGuard(),
          detachedRef: { current: null },
          pageTargetRef: { current: null },
          remount: jest.fn(),
          chatDraftRef: { current: { roomId: '', text: '' } },
        }}
      >
        <PartyPlayerLayer
          artPlayer={artPlayer}
          chatOpen={open}
          onChatOpenChange={setOpen}
          bubblesEnabled={bubblesEnabled}
          onToggleBubbles={() => {
            setBubblesEnabled((prev) => {
              writePartyBubbleEnabled(!prev);
              return !prev;
            });
          }}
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
  return {
    artPlayer,
    button,
    controls,
    emit,
    player,
    receive,
    send,
    texts,
    update,
    videoContainer,
  };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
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

it('系统全屏下发送失败改在播放器内提示，非系统全屏仍用轻提示且不重复', async () => {
  const { artPlayer, button, send } = setup();
  send.mockRejectedValue(new Error('network'));
  act(() => button.click());
  const input = screen.getByRole('textbox', { name: '发送聊天消息' });

  artPlayer.fullscreen = true;
  fireEvent.change(input, { target: { value: '你好' } });
  await act(async () => fireEvent.submit(input));
  expect(artPlayer.notice.show).toBe('发送失败，请稍后重试');
  expect(showToast).not.toHaveBeenCalled();

  artPlayer.notice.show = '';
  artPlayer.fullscreen = false;
  artPlayer.fullscreenWeb = true;
  await act(async () => fireEvent.submit(input));
  expect(showToast).toHaveBeenCalledWith('发送失败，请稍后重试', 'error');
  expect(artPlayer.notice.show).toBe('');
});

it('打开聊天输入时启用安卓返回收起输入条，收起后不再监听', () => {
  const closeWatcher = installCloseWatcherMock();
  try {
    const { button } = setup();
    expect(closeWatcher.instances).toHaveLength(0);

    act(() => button.click());
    expect(screen.getByRole('textbox')).toBeInTheDocument();
    expect(closeWatcher.instances).toHaveLength(1);

    act(() => closeWatcher.back());
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(closeWatcher.instances[0].destroy).toHaveBeenCalledTimes(1);
    expect(closeWatcher.instances).toHaveLength(1);
  } finally {
    closeWatcher.restore();
  }
});

it('播放器内输入条同步连按不重复发送，发送期间按钮禁用且输入框保持聚焦', async () => {
  let finish!: () => void;
  const { button, send } = setup();
  send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ serverNow: 0 });
      }),
  );

  act(() => button.click());
  const input = screen.getByRole('textbox', { name: '发送聊天消息' });
  const submitButton = screen.getByRole('button', { name: '发送' });
  fireEvent.change(input, { target: { value: '连按测试' } });
  expect(input).toHaveFocus();

  act(() => {
    fireEvent.submit(input);
    fireEvent.submit(input);
  });

  expect(send).toHaveBeenCalledTimes(1);
  expect(submitButton).toBeDisabled();
  expect(input).toBeEnabled();
  expect(input).toHaveFocus();

  await act(async () => finish());
  expect(input).toHaveValue('');
  expect(input).toHaveFocus();
});

it('输入条有未发文字时在全屏、网页全屏与竖屏沉浸间切换不关闭，完全退出后关闭', async () => {
  const { artPlayer, button, emit, videoContainer } = setup();
  act(() => button.click());
  const input = screen.getByRole('textbox', { name: '发送聊天消息' });
  fireEvent.change(input, { target: { value: '还没发完' } });

  // 系统全屏切网页全屏：保持打开
  artPlayer.fullscreenWeb = true;
  emit('fullscreenWeb');
  artPlayer.fullscreen = false;
  emit('fullscreen');
  expect(screen.getByRole('textbox', { name: '发送聊天消息' })).toHaveValue(
    '还没发完',
  );

  // 网页全屏切竖屏沉浸：保持打开
  await act(async () => {
    videoContainer.dataset.immersive = 'true';
  });
  artPlayer.fullscreenWeb = false;
  emit('fullscreenWeb');
  expect(screen.getByRole('textbox', { name: '发送聊天消息' })).toHaveValue(
    '还没发完',
  );

  // 退出竖屏沉浸回到普通小窗：关闭输入条
  await act(async () => {
    delete videoContainer.dataset.immersive;
  });
  expect(screen.queryByRole('textbox')).toBeNull();

  // 系统全屏直接退出到普通小窗：同样关闭输入条
  artPlayer.fullscreen = true;
  emit('fullscreen');
  act(() => button.click());
  fireEvent.change(screen.getByRole('textbox', { name: '发送聊天消息' }), {
    target: { value: '草稿' },
  });
  artPlayer.fullscreen = false;
  emit('fullscreen');
  expect(screen.queryByRole('textbox')).toBeNull();
});
