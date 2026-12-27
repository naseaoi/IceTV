import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { type ReactNode, memo } from 'react';

import { PartyChatPanel } from '@/features/watch-party/components/PartyChatPanel';
import {
  type PartyChatDraft,
  PartyContext,
} from '@/features/watch-party/hooks/party-context';
import { PartyProgressGuard } from '@/features/watch-party/lib/party-progress';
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

let messageListRenderCount = 0;
let composerRenderCount = 0;

jest.mock('@/features/watch-party/components/PartyMessageList', () => {
  const actual = jest.requireActual(
    '@/features/watch-party/components/PartyMessageList',
  );
  const Inner = actual.PartyMessageList.type;
  return {
    PartyMessageList: memo(function TrackedPartyMessageList(
      props: Record<string, unknown>,
    ) {
      messageListRenderCount += 1;
      return <Inner {...props} />;
    }),
  };
});

jest.mock('@/features/watch-party/components/PartyChatComposer', () => {
  const actual = jest.requireActual(
    '@/features/watch-party/components/PartyChatComposer',
  );
  const Inner = actual.PartyChatComposer.type;
  return {
    PartyChatComposer: memo(function TrackedPartyChatComposer(
      props: Record<string, unknown>,
    ) {
      composerRenderCount += 1;
      return <Inner {...props} />;
    }),
  };
});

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
    roomId: 'room-1',
    code: 'K7M2P9QX',
    listed: false,
    hasPassword: false,
    password: null,
    selfId: HOST_MEMBER.id,
    hostId: HOST_MEMBER.id,
    members: [HOST_MEMBER, GUEST_MEMBER, OFFLINE_MEMBER],
    messages: [],
    closedReason: null,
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
        update({ code: 'N3WC0DE8' });
        return { serverNow: Date.now(), inviteCode: 'N3WC0DE8' };
      }
      return { serverNow: Date.now() };
    },
  );
  const leave = jest.fn(() => {
    update({ status: 'idle', connected: false, roomId: '', code: '' });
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

function renderWithSession(
  ui: ReactNode,
  session: PartySession,
  chatDraftRef: { current: PartyChatDraft } = {
    current: { roomId: session.getState().roomId, text: '' },
  },
) {
  return {
    chatDraftRef,
    ...render(
      <PartyContext.Provider
        value={{
          session,
          progressGuard: new PartyProgressGuard(),
          detachedRef: { current: null },
          pageTargetRef: { current: null },
          remount: jest.fn(),
          chatDraftRef,
        }}
      >
        {ui}
      </PartyContext.Provider>,
    ),
  };
}

const mockProfileCard = jest.fn();
jest.mock('@/features/profile/ProfileCardPopover', () => ({
  ProfileCardPopover: ({
    target,
  }: {
    target: { profileId: string } | null;
  }) => {
    if (target) mockProfileCard(target.profileId);
    return null;
  },
}));

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: query === '(pointer: fine)',
  })) as unknown as typeof window.matchMedia;
});

describe('PartyChatPanel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    messageListRenderCount = 0;
    composerRenderCount = 0;
    mockCopy.mockResolvedValue(true);
    window.history.replaceState(null, '', '/play/giri/25524?party=K7M2P9QX');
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
    expect(
      screen.getByRole('button', { name: '复制邀请链接' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '关闭观影室' })).toBeNull();
    expect(
      screen.getByRole('menuitem', { name: '退出观影室' }),
    ).toBeInTheDocument();
  });

  it('全体成员可见房间码与邀请按钮，点击房间码复制并提示，房间码随状态更新', async () => {
    const guest = createMockSession(
      createBaseState({ selfId: GUEST_MEMBER.id, password: null }),
    );
    renderWithSession(<PartyChatPanel />, guest.session);

    const codeButton = screen.getByRole('button', {
      name: '复制房间码 K7M2P9QX',
    });
    expect(codeButton).toHaveTextContent('K7M2P9QX');
    fireEvent.click(codeButton);
    await waitFor(() => expect(mockCopy).toHaveBeenCalledWith('K7M2P9QX'));
    expect(mockToast).toHaveBeenCalledWith('房间码已复制', 'success');

    const inviteButton = screen.getByRole('button', { name: '复制邀请链接' });
    expect(inviteButton).toHaveAttribute('title', '复制邀请链接');
    expect(inviteButton).toHaveTextContent('');
    fireEvent.click(inviteButton);
    await waitFor(() =>
      expect(mockCopy).toHaveBeenLastCalledWith(
        'http://localhost/party/K7M2P9QX',
      ),
    );
    expect(mockToast).toHaveBeenLastCalledWith('邀请链接已复制', 'success');

    act(() => guest.update({ code: 'N3WC0DE8' }));
    expect(
      screen.getByRole('button', { name: '复制房间码 N3WC0DE8' }),
    ).toHaveTextContent('N3WC0DE8');
  });

  it('房主成员菜单仅对在线的其他成员显示「设为房主」，确认后移交并留在房内', async () => {
    const { session, send, leave } = createMockSession(createBaseState());
    renderWithSession(<PartyChatPanel />, session);

    fireEvent.click(screen.getByRole('button', { name: '观影室成员（3 人）' }));

    // 暂离成员不显示「设为房主」
    fireEvent.click(
      screen.getByRole('button', { name: '暂离小李 的更多操作' }),
    );
    await screen.findByRole('menuitem', { name: '移出房间' });
    expect(screen.queryByRole('menuitem', { name: '设为房主' })).toBeNull();

    // 在线成员显示「设为房主」，确认后发送 transferHost 且不退出房间
    fireEvent.click(
      screen.getByRole('button', { name: '成员小红 的更多操作' }),
    );
    fireEvent.click(await screen.findByRole('menuitem', { name: '设为房主' }));
    expect(
      screen.getByText(/确定将房主移交给「成员小红」/),
    ).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '移交' }));
    });
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({
        action: 'transferHost',
        memberId: GUEST_MEMBER.id,
      }),
    );
    expect(leave).not.toHaveBeenCalled();
  });

  it('仅房主菜单可邀请在看的人', () => {
    const onInviteViewers = jest.fn();
    const host = createMockSession(createBaseState());
    const { unmount } = renderWithSession(
      <PartyChatPanel onInviteViewers={onInviteViewers} />,
      host.session,
    );
    fireEvent.click(screen.getByRole('button', { name: '观影室更多操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '邀请在看的人' }));
    expect(onInviteViewers).toHaveBeenCalledTimes(1);
    unmount();

    const guest = createMockSession(
      createBaseState({ selfId: GUEST_MEMBER.id }),
    );
    renderWithSession(
      <PartyChatPanel onInviteViewers={onInviteViewers} />,
      guest.session,
    );
    fireEvent.click(screen.getByRole('button', { name: '观影室更多操作' }));
    expect(screen.queryByRole('menuitem', { name: '邀请在看的人' })).toBeNull();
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

    window.history.replaceState(null, '', '/play/giri/25524?party=K7M2P9QX');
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
        expect.stringContaining('/party/N3WC0DE8'),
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
    expect(
      screen.queryByRole('button', { name: '房主小明 的更多操作' }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: '成员小红 的更多操作' }),
    );
    fireEvent.click(await screen.findByRole('menuitem', { name: '移出房间' }));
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

  it('点击成员或聊天头像显示资料卡，右键出菜单，非房主只能查看资料', async () => {
    const { session } = createMockSession(
      createBaseState({
        selfId: GUEST_MEMBER.id,
        messages: [
          {
            id: 1,
            at: Date.now(),
            authorId: HOST_MEMBER.id,
            nickname: HOST_MEMBER.nickname,
            kind: 'chat',
            text: '开始了',
          },
        ],
      }),
    );
    renderWithSession(<PartyChatPanel />, session);
    const avatar = screen.getByRole('button', {
      name: `查看 ${HOST_MEMBER.nickname} 的资料`,
    });

    fireEvent.contextMenu(avatar);
    expect(
      (await screen.findAllByRole('menuitem')).map((item) => item.textContent),
    ).toEqual(['查看资料']);
    fireEvent.click(screen.getByRole('menuitem', { name: '查看资料' }));
    expect(mockProfileCard).toHaveBeenLastCalledWith(HOST_MEMBER.id);

    fireEvent.click(screen.getByRole('button', { name: '观影室成员（3 人）' }));
    fireEvent.click(
      screen.getByRole('button', {
        name: `查看 ${OFFLINE_MEMBER.nickname} 的资料`,
      }),
    );
    expect(mockProfileCard).toHaveBeenLastCalledWith(OFFLINE_MEMBER.id);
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

  it('房主设置密码后复制的邀请带上密码，未改动的密码不重复提交', async () => {
    const host = createMockSession(createBaseState());
    renderWithSession(<PartyChatPanel />, host.session);
    const openSettings = async () => {
      fireEvent.click(screen.getByRole('button', { name: '观影室更多操作' }));
      fireEvent.click(
        await screen.findByRole('menuitem', { name: '观影室设置' }),
      );
      return screen.findByRole('form', { name: '观影室设置' });
    };

    await openSettings();
    fireEvent.click(screen.getByRole('switch', { name: '进房密码' }));
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('密码'), {
      target: { value: ' 1234 ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() =>
      expect(host.send).toHaveBeenCalledWith({
        action: 'settings',
        listed: false,
        password: '1234',
      }),
    );

    act(() => host.update({ hasPassword: true, password: '1234' }));
    fireEvent.click(screen.getByRole('button', { name: '复制邀请链接' }));
    await waitFor(() =>
      expect(mockCopy).toHaveBeenCalledWith(
        'http://localhost/party/K7M2P9QX\n密码：1234',
      ),
    );

    await waitFor(() =>
      expect(screen.queryByRole('form')).not.toBeInTheDocument(),
    );
    await openSettings();
    fireEvent.click(screen.getByRole('switch', { name: '在广场展示' }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() =>
      expect(host.send).toHaveBeenLastCalledWith({
        action: 'settings',
        listed: true,
      }),
    );
  });

  it('接任房主后密码尚未同步时，只改展示不会清除密码', async () => {
    const host = createMockSession(
      createBaseState({ hasPassword: true, password: null }),
    );
    renderWithSession(<PartyChatPanel />, host.session);
    fireEvent.click(screen.getByRole('button', { name: '观影室更多操作' }));
    fireEvent.click(
      await screen.findByRole('menuitem', { name: '观影室设置' }),
    );
    await screen.findByRole('form', { name: '观影室设置' });
    fireEvent.click(screen.getByRole('switch', { name: '在广场展示' }));
    act(() => host.update({ password: '1234' }));
    expect(screen.getByLabelText('密码')).toHaveValue('1234');
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() =>
      expect(host.send).toHaveBeenCalledWith({
        action: 'settings',
        listed: true,
      }),
    );
  });

  it('输入文字时不重渲染消息列表，收到新消息时不重渲染输入区', () => {
    const { session, update } = createMockSession(
      createBaseState({
        messages: [
          {
            id: 1,
            at: Date.now(),
            authorId: GUEST_MEMBER.id,
            nickname: GUEST_MEMBER.nickname,
            kind: 'chat',
            text: '第一条',
          },
        ],
      }),
    );
    renderWithSession(<PartyChatPanel />, session);
    const input = screen.getByRole('textbox', { name: '发送聊天消息' });

    const listRendersBeforeType = messageListRenderCount;
    fireEvent.change(input, { target: { value: '你' } });
    fireEvent.change(input, { target: { value: '你好' } });
    fireEvent.change(input, { target: { value: '你好呀' } });
    expect(messageListRenderCount).toBe(listRendersBeforeType);

    const composerRendersBeforeMessage = composerRenderCount;
    act(() => {
      update({
        messages: [
          ...session.getState().messages,
          {
            id: 2,
            at: Date.now(),
            authorId: GUEST_MEMBER.id,
            nickname: GUEST_MEMBER.nickname,
            kind: 'chat',
            text: '第二条',
          },
        ],
      });
    });
    expect(composerRenderCount).toBe(composerRendersBeforeMessage);
    expect(messageListRenderCount).toBe(listRendersBeforeType + 1);
  });

  it('切换标签或跨断点重新挂载时保留同房草稿，换房后清空', () => {
    const { session, update } = createMockSession(createBaseState());
    const chatDraftRef = { current: { roomId: 'room-1', text: '' } };
    const first = renderWithSession(<PartyChatPanel />, session, chatDraftRef);
    fireEvent.change(screen.getByRole('textbox', { name: '发送聊天消息' }), {
      target: { value: '还没发出的话' },
    });
    first.unmount();

    // 切回聊天或切换移动端重新挂载，草稿保留
    const second = renderWithSession(
      <PartyChatPanel mobile />,
      session,
      chatDraftRef,
    );
    expect(screen.getByRole('textbox', { name: '发送聊天消息' })).toHaveValue(
      '还没发出的话',
    );

    // 换房后清空
    act(() => {
      update({ roomId: 'room-2' });
    });
    expect(screen.getByRole('textbox', { name: '发送聊天消息' })).toHaveValue(
      '',
    );
    second.unmount();
  });

  it('发送在途卸载后成功会清掉同房已发草稿，换房后迟到成功不影响新房间输入', async () => {
    const { session, send, update } = createMockSession(createBaseState());
    const chatDraftRef = { current: { roomId: 'room-1', text: '' } };
    let finishFirst!: () => void;
    send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = () => resolve({ serverNow: Date.now() });
        }),
    );

    const first = renderWithSession(<PartyChatPanel />, session, chatDraftRef);
    const firstInput = screen.getByRole('textbox', { name: '发送聊天消息' });
    fireEvent.change(firstInput, { target: { value: '发出去的话' } });
    fireEvent.keyDown(firstInput, { key: 'Enter' });
    first.unmount();

    await act(async () => finishFirst());
    expect(chatDraftRef.current).toEqual({ roomId: 'room-1', text: '' });

    const second = renderWithSession(<PartyChatPanel />, session, chatDraftRef);
    const secondInput = screen.getByRole('textbox', { name: '发送聊天消息' });
    expect(secondInput).toHaveValue('');

    let finishSecond!: () => void;
    send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSecond = () => resolve({ serverNow: Date.now() });
        }),
    );
    fireEvent.change(secondInput, { target: { value: '同前缀' } });
    fireEvent.keyDown(secondInput, { key: 'Enter' });

    act(() => {
      update({ roomId: 'room-2' });
    });
    fireEvent.change(secondInput, { target: { value: '同前缀新消息' } });

    await act(async () => finishSecond());
    expect(secondInput).toHaveValue('同前缀新消息');
    expect(chatDraftRef.current).toEqual({
      roomId: 'room-2',
      text: '同前缀新消息',
    });
    second.unmount();
  });

  it('收到聚焦请求后聚焦输入框并通知已处理', () => {
    const { session } = createMockSession(createBaseState());
    const onFocusHandled = jest.fn();
    renderWithSession(
      <PartyChatPanel focusRequest={1} onFocusHandled={onFocusHandled} />,
      session,
    );
    expect(screen.getByRole('textbox', { name: '发送聊天消息' })).toHaveFocus();
    expect(onFocusHandled).toHaveBeenCalledTimes(1);
  });

  it('顶栏按房间状态显示广场展示与密码图标，房主点击直接打开设置，成员只看不响应点击', async () => {
    const host = createMockSession(
      createBaseState({ listed: false, hasPassword: false }),
    );
    const { unmount } = renderWithSession(<PartyChatPanel />, host.session);

    expect(screen.queryByTitle('已在广场展示')).toBeNull();
    expect(screen.queryByTitle('已设进房密码')).toBeNull();

    act(() => host.update({ listed: true, hasPassword: true }));
    const listedBtn = screen.getByRole('button', {
      name: '已在广场展示，打开观影室设置',
    });
    const passwordBtn = screen.getByRole('button', {
      name: '已设进房密码，打开观影室设置',
    });
    expect(listedBtn).toHaveAttribute('title', '已在广场展示');
    expect(passwordBtn).toHaveAttribute('title', '已设进房密码');

    fireEvent.click(listedBtn);
    expect(
      await screen.findByRole('form', { name: '观影室设置' }),
    ).toBeInTheDocument();
    unmount();

    // 成员只看不可点
    const guest = createMockSession(
      createBaseState({
        selfId: GUEST_MEMBER.id,
        listed: true,
        hasPassword: true,
      }),
    );
    renderWithSession(<PartyChatPanel />, guest.session);
    const guestListed = screen.getByRole('img', { name: '已在广场展示' });
    const guestPassword = screen.getByRole('img', { name: '已设进房密码' });
    expect(guestListed).toHaveAttribute('title', '已在广场展示');
    expect(guestPassword).toHaveAttribute('title', '已设进房密码');
    expect(screen.queryByRole('button', { name: /打开观影室设置/ })).toBeNull();
    fireEvent.click(guestListed);
    expect(screen.queryByRole('form', { name: '观影室设置' })).toBeNull();
  });
});
