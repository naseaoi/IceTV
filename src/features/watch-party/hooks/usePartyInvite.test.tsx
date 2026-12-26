import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';

import { PartyContext } from '@/features/watch-party/hooks/party-context';
import { PartyProgressGuard } from '@/features/watch-party/lib/party-progress';
import {
  type PartyState,
  PartySession,
} from '@/features/watch-party/lib/party-session';
import {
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

function setup() {
  const session = new PartySession(jest.fn());
  const join = jest.spyOn(session, 'join').mockResolvedValue();
  const saveProgress = jest.fn().mockResolvedValue(undefined);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PartyContext.Provider
      value={{
        session,
        progressGuard: new PartyProgressGuard(),
        pageTargetRef: { current: null },
        remount: jest.fn(),
      }}
    >
      {children}
    </PartyContext.Provider>
  );
  const hook = renderHook(
    ({ workKey }) =>
      usePartyInvite({ workKey, sampleOwnPosition: () => OWN, saveProgress }),
    { wrapper, initialProps: { workKey: 'a' } },
  );
  return { ...hook, session, join, saveProgress };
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
