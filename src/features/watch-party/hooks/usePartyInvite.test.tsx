import { act, renderHook } from '@testing-library/react';
import type Artplayer from 'artplayer';
import type { ReactNode } from 'react';

import { PartyContext } from '@/features/watch-party/hooks/party-context';
import { PartyProgressGuard } from '@/features/watch-party/lib/party-progress';
import {
  type PartyState,
  PartySession,
} from '@/features/watch-party/lib/party-session';
import {
  PARTY_INVITE_STORAGE_KEY,
  readPartyInviteEnabled,
  writePartyInviteEnabled,
} from '@/lib/local-preferences';
import { showToast } from '@/lib/toast';

import { usePartyInvite } from './usePartyInvite';

jest.mock('@/components/RuntimeConfigProvider', () => ({
  useRuntimeConfig: () => ({ ENABLE_WATCH_PARTY: true }),
}));
jest.mock('@/lib/toast', () => ({ showToast: jest.fn() }));

const OFFER = {
  code: 'K7M2P9QX',
  host: { id: 'host', nickname: '小冰', avatar: null },
  episode: { index: 9 },
  position: 600,
};
const OWN = { episode: { index: 2 }, time: 754 };

function setup(artPlayer: Artplayer | null = null) {
  const session = new PartySession(jest.fn());
  const join = jest.spyOn(session, 'join').mockResolvedValue();
  const saveProgress = jest.fn().mockResolvedValue(undefined);
  const artPlayerRef = { current: artPlayer };
  const wrapper = ({ children }: { children: ReactNode }) => (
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
      {children}
    </PartyContext.Provider>
  );
  const hook = renderHook(
    ({ workKey }) =>
      usePartyInvite({
        workKey,
        sampleOwnPosition: () => OWN,
        saveProgress,
        artPlayerRef,
      }),
    { wrapper, initialProps: { workKey: 'a' } },
  );
  return { ...hook, session, join, saveProgress, artPlayerRef };
}

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());

it('接受邀请时先保存个人进度，再凭房间码进房', async () => {
  const { result, join, saveProgress } = setup();
  act(() => result.current.receive(OFFER));
  expect(result.current.offer).toEqual({ ...OFFER, own: OWN });

  await act(() => result.current.accept());
  expect(join).toHaveBeenCalledWith('K7M2P9QX');
  expect(saveProgress.mock.invocationCallOrder[0]).toBeLessThan(
    join.mock.invocationCallOrder[0],
  );
  expect(result.current.offer).toBeNull();
});

it.each(['离开页面', '换作品'])('保存进度期间%s则不再进房', async (kind) => {
  const { result, join, saveProgress, unmount, rerender } = setup();
  let finish!: () => void;
  saveProgress.mockReturnValue(
    new Promise<void>((resolve) => (finish = resolve)),
  );
  act(() => result.current.receive(OFFER));
  let accepting!: Promise<void>;
  act(() => {
    accepting = result.current.accept();
  });
  if (kind === '换作品') rerender({ workKey: 'b' });
  else unmount();
  await act(async () => {
    finish();
    await accepting;
  });
  expect(join).not.toHaveBeenCalled();
});

it('进房失败时提示原因并撤下邀请', async () => {
  const { result, join } = setup();
  join.mockRejectedValue(new Error('x'));
  act(() => result.current.receive(OFFER));
  await act(() => result.current.accept());
  expect(showToast).toHaveBeenCalledWith('暂时无法加入观影室', 'error');
  expect(result.current.offer).toBeNull();
});

it('系统全屏下接受邀请失败改在播放器内提示，非系统全屏仍用轻提示且不重复', async () => {
  const player = {
    fullscreen: true,
    fullscreenWeb: false,
    notice: { show: '' },
  } as unknown as Artplayer;
  const { result, join } = setup(player);
  join.mockRejectedValue(new Error('x'));

  act(() => result.current.receive(OFFER));
  await act(() => result.current.accept());
  expect(player.notice.show).toBe('暂时无法加入观影室');
  expect(showToast).not.toHaveBeenCalled();

  player.notice.show = '';
  player.fullscreen = false;
  player.fullscreenWeb = true;
  act(() => result.current.receive(OFFER));
  await act(() => result.current.accept());
  expect(showToast).toHaveBeenCalledWith('暂时无法加入观影室', 'error');
  expect(player.notice.show).toBe('');
});

it('换作品或一分钟未处理时撤下邀请', () => {
  const { result, rerender } = setup();
  act(() => result.current.receive(OFFER));
  rerender({ workKey: 'b' });
  expect(result.current.offer).toBeNull();

  act(() => result.current.receive(OFFER));
  act(() => jest.advanceTimersByTime(60_000));
  expect(result.current.offer).toBeNull();
});

it('连续忽略同一房主两次后静默三十分钟，误点一次不算', () => {
  const { result } = setup();
  const offer = { ...OFFER, host: { ...OFFER.host, id: 'pushy' } };
  for (const muted of [[], ['pushy']]) {
    act(() => result.current.receive(offer));
    expect(result.current.offer).not.toBeNull();
    act(() => result.current.ignore());
    expect(result.current.offer).toBeNull();
    expect(result.current.readMutedHosts()).toEqual(muted);
  }
  act(() => jest.advanceTimersByTime(30 * 60_000 - 1));
  expect(result.current.readMutedHosts()).toEqual(['pushy']);
  act(() => jest.advanceTimersByTime(1));
  expect(result.current.readMutedHosts()).toEqual([]);
});

it('选择不再接收后保存偏好，重新开启前不再接收', () => {
  const { result } = setup();
  act(() => result.current.receive(OFFER));
  act(() => result.current.optOut());
  expect(readPartyInviteEnabled()).toBe(false);
  expect(result.current.acceptsInvite()).toBe(false);
  act(() => result.current.receive(OFFER));
  expect(result.current.offer).toBeNull();

  writePartyInviteEnabled(true);
  expect(result.current.acceptsInvite()).toBe(true);
});

it('已在观影室内时不接收邀请', () => {
  const { result, session } = setup();
  jest
    .spyOn(session, 'getState')
    .mockReturnValue({ ...session.getState(), status: 'joined' } as PartyState);
  expect(result.current.acceptsInvite()).toBe(false);
});

it('60 秒只计页面可见时间；隐藏超过 3 分钟后恢复可见即撤下', () => {
  let visibilityState: DocumentVisibilityState = 'visible';
  const spy = jest
    .spyOn(document, 'visibilityState', 'get')
    .mockImplementation(() => visibilityState);
  const setVisibility = (next: DocumentVisibilityState) => {
    visibilityState = next;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  };
  try {
    const { result } = setup();
    act(() => result.current.receive(OFFER));
    act(() => jest.advanceTimersByTime(20_000));
    setVisibility('hidden');
    // 隐藏 100 秒不计入 60 秒倒计时，且总时长 120 秒未满 3 分钟
    act(() => jest.advanceTimersByTime(100_000));
    expect(result.current.offer).not.toBeNull();
    setVisibility('visible');
    expect(result.current.offer).not.toBeNull();
    act(() => jest.advanceTimersByTime(39_999));
    expect(result.current.offer).not.toBeNull();
    act(() => jest.advanceTimersByTime(1));
    expect(result.current.offer).toBeNull();

    // 隐藏超过 3 分钟后恢复可见立即撤下
    act(() => result.current.receive(OFFER));
    act(() => jest.advanceTimersByTime(10_000));
    setVisibility('hidden');
    act(() => jest.advanceTimersByTime(3 * 60_000));
    expect(result.current.offer).not.toBeNull();
    setVisibility('visible');
    expect(result.current.offer).toBeNull();
  } finally {
    spy.mockRestore();
  }
});

it('同页修改接收偏好立即生效，静默到期后自动解除', () => {
  const { result } = setup();
  act(() => void writePartyInviteEnabled(false));
  expect(result.current.inviteEnabled).toBe(false);
  act(() => void writePartyInviteEnabled(true));
  expect(result.current.inviteEnabled).toBe(true);

  const host = { ...OFFER.host, id: 'expiring' };
  for (let i = 0; i < 2; i += 1) {
    act(() => result.current.receive({ ...OFFER, host }));
    act(() => result.current.ignore());
  }
  expect(result.current.mutedHosts).toContain('expiring');
  act(() => jest.advanceTimersByTime(30 * 60_000));
  expect(result.current.mutedHosts).not.toContain('expiring');
});

it('响应 optOut、跨标签页偏好变更与静默名单变化', () => {
  const { result } = setup();
  const offer = { ...OFFER, host: { ...OFFER.host, id: 'muted-host' } };
  expect(result.current.inviteEnabled).toBe(true);
  expect(result.current.mutedHosts).toEqual([]);

  act(() => result.current.receive(offer));
  act(() => result.current.ignore());
  expect(result.current.mutedHosts).toEqual([]);
  act(() => result.current.receive(offer));
  act(() => result.current.ignore());
  expect(result.current.mutedHosts).toEqual(['muted-host']);

  act(() => result.current.optOut());
  expect(result.current.inviteEnabled).toBe(false);

  writePartyInviteEnabled(true);
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: PARTY_INVITE_STORAGE_KEY }),
    );
  });
  expect(result.current.inviteEnabled).toBe(true);
});
