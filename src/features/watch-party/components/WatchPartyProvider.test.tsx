import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';

import { PartyJoinErrorView } from '@/features/watch-party/components/PartyJoinErrorView';
import { WatchPartyProvider } from '@/features/watch-party/components/WatchPartyProvider';
import { useParty } from '@/features/watch-party/hooks/party-context';
import {
  PartyError,
  PartySession,
} from '@/features/watch-party/lib/party-session';

let mockSearchParams = new URLSearchParams('party=K7M2P9QX');

jest.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
}));
jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/hooks/useBackNavigation', () => ({
  useBackNavigation: () => jest.fn(),
}));
jest.mock('@/lib/toast', () => ({ showToast: jest.fn() }));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function PlayContent() {
  const { session } = useParty();
  return <div data-testid='play-content'>{session.getState().status}</div>;
}

function renderProvider(strict = false) {
  const ui = (
    <WatchPartyProvider
      renderJoining={() => <div data-testid='joining-skeleton'>加载中</div>}
      renderJoinError={(failure, actions) => (
        <PartyJoinErrorView failure={failure} {...actions} />
      )}
    >
      {() => <PlayContent />}
    </WatchPartyProvider>
  );
  return render(strict ? <StrictMode>{ui}</StrictMode> : ui);
}

beforeEach(() => {
  jest.useFakeTimers();
  mockSearchParams = new URLSearchParams('party=K7M2P9QX');
  window.history.replaceState(null, '', '/play/src/1?party=K7M2P9QX');
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('严格模式重复挂载只发起一次加入请求', async () => {
  const joinSpy = jest
    .spyOn(PartySession.prototype, 'join')
    .mockResolvedValue();
  renderProvider(true);
  expect(joinSpy).not.toHaveBeenCalled();

  await act(async () => {
    jest.runOnlyPendingTimers();
  });
  expect(joinSpy).toHaveBeenCalledTimes(1);
  expect(joinSpy).toHaveBeenCalledWith('K7M2P9QX', undefined);
  expect(screen.getByTestId('play-content')).toBeInTheDocument();
});

it('提交密码期间保持表单挂载不闪回加载骨架，失败更新错误并聚焦，同一密码可再次提交，成功后进入播放页', async () => {
  const first = deferred<void>();
  const attempt1 = deferred<void>();
  const attempt2 = deferred<void>();
  const joinSpy = jest
    .spyOn(PartySession.prototype, 'join')
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(attempt1.promise)
    .mockReturnValueOnce(attempt2.promise);

  renderProvider();
  expect(screen.getByTestId('joining-skeleton')).toBeInTheDocument();

  await act(async () => {
    jest.runOnlyPendingTimers();
    first.reject(new PartyError('请输入观影室密码', 'PASSWORD_REQUIRED', 403));
  });

  const input = screen.getByLabelText('观影室密码');
  const submitButton = screen.getByRole('button', { name: '进入' });
  fireEvent.change(input, { target: { value: '1234' } });
  fireEvent.click(submitButton);

  // 提交进行中：原表单节点保持挂载，不闪回加载骨架
  expect(screen.queryByTestId('joining-skeleton')).toBeNull();
  expect(screen.getByLabelText('观影室密码')).toBe(input);
  expect(input).toBeDisabled();
  expect(submitButton).toHaveAttribute('aria-busy', 'true');

  await act(async () => {
    jest.runOnlyPendingTimers();
  });
  expect(joinSpy).toHaveBeenLastCalledWith('K7M2P9QX', '1234');

  // 密码错误：仍在原表单实例更新 alert 并重新聚焦，保留密码文本
  await act(async () => {
    attempt1.reject(new PartyError('观影室密码错误', 'WRONG_PASSWORD', 403));
  });
  expect(screen.getByLabelText('观影室密码')).toBe(input);
  expect(screen.getByRole('alert')).toHaveTextContent('观影室密码错误');
  expect(input).toHaveValue('1234');
  expect(input).toHaveFocus();

  // 同一密码再次提交，成功后才进入播放页
  fireEvent.click(submitButton);
  expect(screen.queryByTestId('joining-skeleton')).toBeNull();
  expect(submitButton).toHaveAttribute('aria-busy', 'true');

  await act(async () => {
    jest.runOnlyPendingTimers();
    attempt2.resolve();
  });
  expect(joinSpy).toHaveBeenCalledTimes(3);
  expect(joinSpy).toHaveBeenLastCalledWith('K7M2P9QX', '1234');
  expect(screen.queryByLabelText('观影室密码')).toBeNull();
  expect(screen.getByTestId('play-content')).toBeInTheDocument();
});

it.each(['resolve', 'reject'] as const)(
  '提交密码进行中点「自己观看」，迟到的 %s 结果不再拉进房间或切回错误页',
  async (outcome) => {
    const first = deferred<void>();
    const pending = deferred<void>();
    const disposeSpy = jest.spyOn(PartySession.prototype, 'dispose');
    jest
      .spyOn(PartySession.prototype, 'join')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(pending.promise);

    renderProvider();
    await act(async () => {
      jest.runOnlyPendingTimers();
      first.reject(
        new PartyError('请输入观影室密码', 'PASSWORD_REQUIRED', 403),
      );
    });

    fireEvent.change(screen.getByLabelText('观影室密码'), {
      target: { value: '1234' },
    });
    fireEvent.click(screen.getByRole('button', { name: '进入' }));
    await act(async () => {
      jest.runOnlyPendingTimers();
    });

    disposeSpy.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '自己观看' }));
    expect(disposeSpy).toHaveBeenCalled();
    expect(new URL(window.location.href).searchParams.get('party')).toBeNull();
    expect(screen.getByTestId('play-content')).toHaveTextContent('idle');

    // 迟到的请求结果不会切回错误页或修改状态
    await act(async () => {
      if (outcome === 'resolve') pending.resolve();
      else
        pending.reject(new PartyError('观影室密码错误', 'WRONG_PASSWORD', 403));
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('play-content')).toHaveTextContent('idle');
  },
);

it('提交密码进行中离开页面会中止在途加入，迟到响应不会让会话进入房间', async () => {
  const first = deferred<void>();
  const pendingFetch = deferred<Response>();
  const fetchMock = jest.fn(() => pendingFetch.promise);
  const originalFetch = global.fetch;
  global.fetch = fetchMock as unknown as typeof fetch;

  try {
    const joinSpy = jest
      .spyOn(PartySession.prototype, 'join')
      .mockReturnValueOnce(first.promise);

    const { unmount } = renderProvider();
    await act(async () => {
      jest.runOnlyPendingTimers();
      first.reject(
        new PartyError('请输入观影室密码', 'PASSWORD_REQUIRED', 403),
      );
    });

    // 第二次提交走真实 PartySession.join，验证卸载时 dispose 中止请求
    joinSpy.mockRestore();
    const disposeSpy = jest.spyOn(PartySession.prototype, 'dispose');

    fireEvent.change(screen.getByLabelText('观影室密码'), {
      target: { value: '1234' },
    });
    fireEvent.click(screen.getByRole('button', { name: '进入' }));
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const signal = (
      fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    )[1].signal;
    expect(signal?.aborted).toBe(false);

    disposeSpy.mockClear();
    unmount();
    expect(disposeSpy).toHaveBeenCalled();
    expect(signal?.aborted).toBe(true);
  } finally {
    global.fetch = originalFetch;
  }
});

function setupJoined() {
  mockSearchParams = new URLSearchParams();
  window.history.replaceState(null, '', '/play/src/1');

  const capturedRef: { current: ReturnType<typeof useParty> | null } = {
    current: null,
  };
  let mountCount = 0;
  function Probe() {
    const party = useParty();
    useEffect(() => {
      capturedRef.current = party;
    }, [party]);
    return <div data-testid='probe' />;
  }

  render(
    <WatchPartyProvider renderJoining={() => null} renderJoinError={() => null}>
      {() => {
        mountCount += 1;
        return <Probe />;
      }}
    </WatchPartyProvider>,
  );

  // 模拟已进房
  const setSessionState = (patch: Record<string, unknown>) => {
    const internal = capturedRef.current!.session as unknown as {
      state: Record<string, unknown>;
      listeners: Set<() => void>;
    };
    internal.state = { ...internal.state, ...patch };
    internal.listeners.forEach((listener) => listener());
  };

  act(() => {
    setSessionState({
      status: 'joined',
      roomId: 'room-1',
      code: 'K7M2P9QX',
      selfId: 'member',
      hostId: 'host',
      playback: {
        source: 'src-a',
        videoId: '1',
        title: '测试',
        year: '2026',
        episode: { index: 0 },
        position: 0,
        playing: true,
        rate: 1,
        blockAd: false,
        serverAt: Date.now(),
        revision: 1,
      },
    });
  });

  return { capturedRef, setSessionState, mounts: () => mountCount };
}

it('脱离期间跳过换源与去广告重挂，恢复后相同目标不反复重试', () => {
  const { capturedRef, setSessionState, mounts } = setupJoined();
  const party = capturedRef.current!;
  const before = mounts();
  party.detachedRef.current = 'independent';
  const playback = { ...party.session.getState().playback!, source: 'b' };
  act(() => setSessionState({ playback }));
  act(() => setSessionState({ playback: { ...playback, blockAd: true } }));
  expect(mounts()).toBe(before);
  party.detachedRef.current = null;
  act(() => setSessionState({ connected: true }));
  expect(mounts()).toBe(before);
  act(() => setSessionState({ playback }));
  expect(mounts()).toBe(before + 1);
});

it('断线保留跟随会话，接任、换房与退出清除脱离，只有换房与退出通知门禁', () => {
  const { capturedRef, setSessionState } = setupJoined();
  const { detachedRef, progressGuard } = capturedRef.current!;
  const leave = jest.spyOn(progressGuard, 'leave');
  detachedRef.current = 'paused';
  act(() => setSessionState({ connected: false }));
  act(() => setSessionState({ connected: true }));
  expect(detachedRef.current).toBe('paused');
  act(() => setSessionState({ hostId: 'member' }));
  expect(detachedRef.current).toBeNull();
  expect(leave).not.toHaveBeenCalled();
  act(() => setSessionState({ hostId: 'host' }));
  detachedRef.current = 'seeked';
  act(() => setSessionState({ roomId: 'room-2' }));
  expect(detachedRef.current).toBeNull();
  expect(leave).toHaveBeenCalledTimes(1);
  detachedRef.current = 'independent';
  act(() => setSessionState({ status: 'idle', playback: null }));
  expect(detachedRef.current).toBeNull();
  expect(leave).toHaveBeenCalledTimes(2);
});

it('房主换源重挂播放页时保留聊天草稿，退房或换房后清空', () => {
  const { capturedRef, setSessionState, mounts } = setupJoined();
  capturedRef.current!.chatDraftRef!.current = {
    roomId: 'room-1',
    text: '未发送草稿',
  };
  const mountsBeforeSwitch = mounts();

  // 房主换源导致播放页重新挂载，草稿保留
  act(() => {
    setSessionState({
      playback: {
        source: 'src-b',
        videoId: '2',
        title: '测试',
        year: '2026',
        episode: { index: 0 },
        position: 0,
        playing: true,
        rate: 1,
        blockAd: false,
        serverAt: Date.now(),
        revision: 2,
      },
    });
  });
  expect(mounts()).toBeGreaterThan(mountsBeforeSwitch);
  expect(capturedRef.current!.chatDraftRef!.current).toEqual({
    roomId: 'room-1',
    text: '未发送草稿',
  });

  // 换房清空草稿
  act(() => {
    setSessionState({ roomId: 'room-2' });
  });
  expect(capturedRef.current!.chatDraftRef!.current).toEqual({
    roomId: 'room-2',
    text: '',
  });

  // 写入草稿后退房清空
  capturedRef.current!.chatDraftRef!.current = {
    roomId: 'room-2',
    text: '另一条草稿',
  };
  act(() => {
    setSessionState({ status: 'idle', roomId: '', code: '', playback: null });
  });
  expect(capturedRef.current!.chatDraftRef!.current).toEqual({
    roomId: '',
    text: '',
  });
});
