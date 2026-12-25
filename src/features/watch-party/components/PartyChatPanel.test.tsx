import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';

import { PartyChatPanel } from '@/features/watch-party/components/PartyChatPanel';
import { PartyContext } from '@/features/watch-party/hooks/party-context';
import type {
  PartySession,
  PartyState,
} from '@/features/watch-party/lib/party-session';
import {
  type PartyAction,
  type PartyActionResult,
  type PartyMember,
  type PartyMessage,
  PARTY_MESSAGE_LENGTH,
} from '@/features/watch-party/types';
import { copyTextToClipboard } from '@/lib/clipboard';
import { showToast } from '@/lib/toast';
import { DisplayableError } from '@/lib/user-facing-error';

jest.mock('@/lib/clipboard', () => ({
  copyTextToClipboard: jest.fn().mockResolvedValue(true),
}));

jest.mock('@/lib/toast', () => ({
  showToast: jest.fn(),
}));

const mockCopy = jest.mocked(copyTextToClipboard);
const mockToast = jest.mocked(showToast);

const HOST_MEMBER: PartyMember = {
  id: 'u-host',
  nickname: '房主小明',
  avatar: 'seed-host',
  isHost: true,
  online: true,
};

const GUEST_MEMBER: PartyMember = {
  id: 'u-guest',
  nickname: '成员小红',
  avatar: null,
  isHost: false,
  online: true,
};

const OFFLINE_MEMBER: PartyMember = {
  id: 'u-away',
  nickname: '暂离小李',
  avatar: 'seed-away',
  isHost: false,
  online: false,
};

function createBaseState(overrides: Partial<PartyState> = {}): PartyState {
  return {
    status: 'joined',
    connected: true,
    invite: { roomId: 'room-1', inviteCode: 'code-1' },
    selfId: HOST_MEMBER.id,
    hostId: HOST_MEMBER.id,
    members: [HOST_MEMBER, GUEST_MEMBER, OFFLINE_MEMBER],
    messages: [],
    playback: {
      source: 'giri',
      videoId: '25524',
      title: '测试影片',
      year: '2026',
      episode: { index: 0 },
      position: 0,
      playing: true,
      rate: 1,
      blockAd: false,
      serverAt: Date.now(),
      revision: 1,
    },
    ...overrides,
  };
}

function createMockSession(initialState: PartyState) {
  let state = initialState;
  const listeners = new Set<() => void>();
  const send = jest.fn<Promise<PartyActionResult>, [PartyAction]>(
    async (action) => {
      if (action.action === 'resetInvite') {
        update({
          invite: state.invite
            ? { ...state.invite, inviteCode: 'code-new' }
            : null,
        });
        return { serverNow: Date.now(), inviteCode: 'code-new' };
      }
      return { serverNow: Date.now() };
    },
  );
  const leave = jest.fn(() => {
    update({ status: 'idle', connected: false, invite: null });
  });

  const update = (patch: Partial<PartyState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };

  const session = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isHost: () => state.status === 'joined' && state.selfId === state.hostId,
    send,
    leave,
  } as unknown as PartySession;

  return { session, send, leave, update };
}

function renderWithSession(ui: ReactNode, session: PartySession) {
  return render(
    <PartyContext.Provider
      value={{
        session,
        pageTargetRef: { current: null },
        remount: jest.fn(),
      }}
    >
      {ui}
    </PartyContext.Provider>,
  );
}

describe('PartyChatPanel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCopy.mockResolvedValue(true);
    window.history.replaceState(
      null,
      '',
      '/play/giri/25524?party=room-1.code-1',
    );
  });

  it('无 chat 消息时空状态只显示「发条消息打个招呼吧」，有 system 消息也保持空状态', () => {
    const sysMsg: PartyMessage = {
      id: 1,
      at: Date.now(),
      authorId: HOST_MEMBER.id,
      nickname: HOST_MEMBER.nickname,
      kind: 'system',
      text: '房主小明 加入了观影室',
    };
    const { session, update } = createMockSession(
      createBaseState({ messages: [sysMsg] }),
    );
    renderWithSession(<PartyChatPanel />, session);

    expect(screen.getByText('房主小明 加入了观影室')).toBeInTheDocument();
    expect(screen.getByText('发条消息打个招呼吧')).toBeInTheDocument();

    act(() => {
      update({
        messages: [
          sysMsg,
          {
            id: 2,
            at: Date.now(),
            authorId: GUEST_MEMBER.id,
            nickname: GUEST_MEMBER.nickname,
            kind: 'chat',
            text: '你好',
          },
        ],
      });
    });

    expect(screen.queryByText('发条消息打个招呼吧')).toBeNull();
  });

  it('发送成功清空输入框并保持焦点，发送期间禁用发送按钮', async () => {
    let resolveSend!: (value: PartyActionResult) => void;
    const { session, send } = createMockSession(createBaseState());
    send.mockImplementationOnce(
      () =>
        new Promise<PartyActionResult>((resolve) => {
          resolveSend = resolve;
        }),
    );

    const rafSpy = jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb) => {
        cb(0);
        return 1;
      });

    try {
      renderWithSession(<PartyChatPanel />, session);
      const input = screen.getByRole('textbox', {
        name: '发送聊天消息',
      }) as HTMLTextAreaElement;
      const sendButton = screen.getByRole('button', { name: '发送' });

      expect(sendButton).toBeDisabled();
      fireEvent.change(input, { target: { value: '开播啦' } });
      expect(sendButton).toBeEnabled();

      fireEvent.click(sendButton);
      expect(send).toHaveBeenCalledWith({ action: 'message', text: '开播啦' });
      expect(sendButton).toBeDisabled();

      await act(async () => {
        resolveSend({ serverNow: Date.now() });
      });

      await waitFor(() => expect(input.value).toBe(''));
      expect(document.activeElement).toBe(input);
    } finally {
      rafSpy.mockRestore();
    }
  });

  it('发送途中继续输入的内容不会被清掉', async () => {
    const { session, send } = createMockSession(createBaseState());
    let finish!: () => void;
    send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ serverNow: Date.now() });
        }),
    );
    renderWithSession(<PartyChatPanel />, session);
    const input = screen.getByRole('textbox', {
      name: '发送聊天消息',
    }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '第一条' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: '第一条第二条' } });
    await act(async () => finish());
    expect(input.value).toBe('第二条');
  });

  it('发送失败保留输入框文字并提示错误', async () => {
    const { session, send } = createMockSession(createBaseState());
    send.mockRejectedValueOnce(
      new DisplayableError('操作过于频繁，请稍后再试'),
    );

    renderWithSession(<PartyChatPanel />, session);
    const input = screen.getByRole('textbox', {
      name: '发送聊天消息',
    }) as HTMLTextAreaElement;

    fireEvent.change(input, { target: { value: '保留这条草稿' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        '操作过于频繁，请稍后再试',
        'error',
      ),
    );
    expect(input.value).toBe('保留这条草稿');
  });

  it('Enter 发送、Shift+Enter 换行、中文输入法合成中 Enter 不发送', async () => {
    const { session, send } = createMockSession(createBaseState());
    renderWithSession(<PartyChatPanel />, session);
    const input = screen.getByRole('textbox', {
      name: '发送聊天消息',
    }) as HTMLTextAreaElement;

    fireEvent.change(input, { target: { value: '测试' } });

    // Shift+Enter 不发送
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(send).not.toHaveBeenCalled();

    // compositionStart 期间 Enter 不发送
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(send).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);

    // nativeEvent.isComposing 为 true 时 Enter 不发送
    const composingEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEvent, 'isComposing', { value: true });
    act(() => {
      input.dispatchEvent(composingEvent);
    });
    expect(send).not.toHaveBeenCalled();

    // 正常 Enter 发送
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({ action: 'message', text: '测试' }),
    );
  });

  it('按 Array.from 字符数限制最大长度', () => {
    const { session } = createMockSession(createBaseState());
    renderWithSession(<PartyChatPanel />, session);
    const input = screen.getByRole('textbox', {
      name: '发送聊天消息',
    }) as HTMLTextAreaElement;

    // 4 字节字符按 1 个码点计数
    const overLimit = '𠮷'.repeat(PARTY_MESSAGE_LENGTH + 5);
    fireEvent.change(input, { target: { value: overLimit } });
    expect(Array.from(input.value)).toHaveLength(PARTY_MESSAGE_LENGTH);
  });

  it('房主菜单显示重置邀请链接、关闭观影室、退出观影室；成员菜单只显示退出观影室', () => {
    const host = createMockSession(createBaseState());
    const { unmount } = renderWithSession(<PartyChatPanel />, host.session);

    fireEvent.click(screen.getByRole('button', { name: '观影室更多操作' }));
    expect(
      screen.getByRole('menuitem', { name: '重置邀请链接' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: '关闭观影室' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: '退出观影室' }),
    ).toBeInTheDocument();
    unmount();

    const guest = createMockSession(
      createBaseState({ selfId: GUEST_MEMBER.id }),
    );
    renderWithSession(<PartyChatPanel />, guest.session);
    fireEvent.click(screen.getByRole('button', { name: '观影室更多操作' }));
    expect(screen.queryByRole('menuitem', { name: '重置邀请链接' })).toBeNull();
    expect(screen.queryByRole('button', { name: '邀请' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: '关闭观影室' })).toBeNull();
    expect(
      screen.getByRole('menuitem', { name: '退出观影室' }),
    ).toBeInTheDocument();
  });

  it('成员退出直接离开并清地址参数，房主退出弹确认并说明移交', async () => {
    const guest = createMockSession(
      createBaseState({ selfId: GUEST_MEMBER.id }),
    );
    const { unmount } = renderWithSession(<PartyChatPanel />, guest.session);
    fireEvent.click(screen.getByRole('button', { name: '观影室更多操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '退出观影室' }));

    expect(guest.leave).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('');
    unmount();

    window.history.replaceState(
      null,
      '',
      '/play/giri/25524?party=room-1.code-1',
    );
    const host = createMockSession(createBaseState());
    renderWithSession(<PartyChatPanel />, host.session);
    fireEvent.click(screen.getByRole('button', { name: '观影室更多操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '退出观影室' }));

    expect(host.leave).not.toHaveBeenCalled();
    expect(screen.getByText(/房主将移交给其他成员/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '退出' }));
    });
    expect(host.leave).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('');
  });

  it('房主重置邀请链接需确认，成功后复制新链接并提示', async () => {
    const { session, send } = createMockSession(createBaseState());
    renderWithSession(<PartyChatPanel />, session);

    fireEvent.click(screen.getByRole('button', { name: '观影室更多操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '重置邀请链接' }));

    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重置' }));

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({ action: 'resetInvite' }),
    );
    await waitFor(() =>
      expect(mockCopy).toHaveBeenCalledWith(
        expect.stringContaining('party=room-1.code-new'),
      ),
    );
    expect(mockToast).toHaveBeenCalledWith('邀请链接已重置并复制', 'success');
  });

  it('房主关闭观影室需确认', async () => {
    const { session, send } = createMockSession(createBaseState());
    renderWithSession(<PartyChatPanel />, session);

    fireEvent.click(screen.getByRole('button', { name: '观影室更多操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '关闭观影室' }));
    expect(send).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    });
    await waitFor(() => expect(send).toHaveBeenCalledWith({ action: 'close' }));
  });

  it('成员列表展示房主、我、离开中标记，房主移出其他成员需确认', async () => {
    const { session, send } = createMockSession(createBaseState());
    renderWithSession(<PartyChatPanel />, session);

    fireEvent.click(screen.getByRole('button', { name: '观影室成员（3 人）' }));

    expect(screen.getByText('房主小明')).toBeInTheDocument();
    expect(screen.getByText('房主')).toBeInTheDocument();
    expect(screen.getByText('我')).toBeInTheDocument();
    expect(screen.getByText('暂离小李')).toBeInTheDocument();
    expect(screen.getByText('离开中')).toBeInTheDocument();

    // 房主不能移出自己
    expect(screen.queryByRole('button', { name: '移出 房主小明' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '移出 成员小红' }));
    expect(
      screen.getByText(
        /确定将「成员小红」移出观影室吗？移出后无法再次加入本房间/,
      ),
    ).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '移出' }));
    });
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({
        action: 'kick',
        memberId: GUEST_MEMBER.id,
      }),
    );
  });

  it('同一人连续消息合并头像昵称，链接保持纯文本不转成 a 标签', () => {
    const now = new Date(2026, 0, 1, 20, 5).getTime();
    const { session } = createMockSession(
      createBaseState({
        messages: [
          {
            id: 1,
            at: now,
            authorId: GUEST_MEMBER.id,
            nickname: GUEST_MEMBER.nickname,
            kind: 'chat',
            text: '第一句 https://example.com',
          },
          {
            id: 2,
            at: now + 10_000,
            authorId: GUEST_MEMBER.id,
            nickname: GUEST_MEMBER.nickname,
            kind: 'chat',
            text: '第二句',
          },
        ],
      }),
    );
    const { container } = renderWithSession(<PartyChatPanel />, session);

    expect(screen.getAllByText('成员小红')).toHaveLength(1);
    expect(screen.getByText('第一句 https://example.com')).toBeInTheDocument();
    expect(screen.getByText('第二句')).toBeInTheDocument();
    expect(container.querySelector('a')).toBeNull();
  });

  it('connected=false 不足 2 秒不显示重连条，达到 2 秒显示并在重连后消失', () => {
    jest.useFakeTimers();
    try {
      const { session, update } = createMockSession(
        createBaseState({ connected: false }),
      );
      renderWithSession(<PartyChatPanel />, session);

      act(() => {
        jest.advanceTimersByTime(1999);
      });
      expect(screen.queryByText('正在重新连接…')).toBeNull();

      act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(screen.getByText('正在重新连接…')).toBeInTheDocument();

      act(() => {
        update({ connected: true });
      });
      expect(screen.queryByText('正在重新连接…')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('用户上翻时不抢滚动，新消息显示「新消息」按钮回到底部', () => {
    const initialMsg: PartyMessage = {
      id: 1,
      at: Date.now(),
      authorId: GUEST_MEMBER.id,
      nickname: GUEST_MEMBER.nickname,
      kind: 'chat',
      text: '历史消息',
    };
    const { session, update } = createMockSession(
      createBaseState({ messages: [initialMsg] }),
    );
    const { container } = renderWithSession(<PartyChatPanel />, session);
    const list = container.querySelector('[data-party-message-list]')!;

    let scrollTopValue = 600;
    Object.defineProperties(list, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 400 },
      scrollTop: {
        configurable: true,
        get: () => scrollTopValue,
        set: (value: number) => {
          scrollTopValue = value;
        },
      },
    });

    // 用户上翻远离底部
    scrollTopValue = 100;
    fireEvent.scroll(list);

    act(() => {
      update({
        messages: [
          initialMsg,
          {
            id: 2,
            at: Date.now(),
            authorId: GUEST_MEMBER.id,
            nickname: GUEST_MEMBER.nickname,
            kind: 'chat',
            text: '刚发来的消息',
          },
        ],
      });
    });

    // 不抢滚动，且出现「新消息」按钮
    expect(scrollTopValue).toBe(100);
    const newMsgButton = screen.getByRole('button', { name: '新消息' });
    fireEvent.click(newMsgButton);
    expect(scrollTopValue).toBe(1000);
    expect(screen.queryByRole('button', { name: '新消息' })).toBeNull();
  });
});
