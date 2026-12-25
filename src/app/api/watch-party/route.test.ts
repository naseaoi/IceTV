/** @jest-environment node */
import type { NextRequest } from 'next/server';

import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import { partyHub } from '@/features/watch-party/lib/party-hub.server';
import { requireActiveUser } from '@/lib/api-auth';
import { getAvailableApiSites, getConfigForRead } from '@/lib/config';
import { db } from '@/lib/db';

jest.mock('@/lib/api-auth', () => ({
  requireActiveUser: jest.fn(),
  isGuardFailure: (value: object) => 'response' in value,
}));
jest.mock('@/lib/config', () => ({
  getConfigForRead: jest.fn(),
  getAvailableApiSites: jest.fn(),
}));
jest.mock('@/lib/db', () => ({ db: { ensureUserProfile: jest.fn() } }));
installStreamPolyfills();
const { POST: action } =
  require('./action/route') as typeof import('./action/route');
const { GET: events } =
  require('./events/route') as typeof import('./events/route');
const { POST: join } = require('./join/route') as typeof import('./join/route');
const { POST: create } = require('./route') as typeof import('./route');
const playback = {
  source: 'a',
  videoId: '1',
  title: '影片',
  year: '',
  episode: { index: 0 },
  position: 12,
  playing: true,
  rate: 1,
  blockAd: false,
  sampledAt: 5000,
  seq: 0,
};
function request(
  body: unknown = {},
  url = '',
  signal = new AbortController().signal,
) {
  return {
    url: `http://localhost/${url}`,
    signal,
    json: async () => body,
  } as NextRequest;
}
function login(id: string) {
  jest.mocked(requireActiveUser).mockResolvedValue({
    username: 'private-login-' + id,
    role: 'user',
    isOwner: false,
  });
  jest.mocked(db.ensureUserProfile).mockResolvedValue({
    profile_id: id,
    nickname: '昵称' + id,
    avatar_seed: null,
    username: 'private-login-' + id,
  } as never);
}
function disable() {
  jest
    .mocked(getConfigForRead)
    .mockResolvedValue({ SiteConfig: { EnableWatchParty: false } } as never);
}
function logout() {
  jest
    .mocked(requireActiveUser)
    .mockResolvedValue({ response: { status: 401 } } as never);
}
async function open() {
  const response = await create(request({ playback }));
  expect(response.status).toBe(200);
  const { roomId, sessionId, inviteCode } = await response.json();
  return { roomId, sessionId, inviteCode };
}
async function subscribe() {
  const { roomId, sessionId } = await open();
  const controller = new AbortController();
  const response = await events(
    request({}, `?room=${roomId}&session=${sessionId}`, controller.signal),
  );
  expect(response.headers.get('Content-Type')).toBe('text/event-stream');
  expect(response.headers.get('X-Accel-Buffering')).toBe('no');
  const reader = response.body!.getReader();
  const read = async () =>
    new TextDecoder().decode((await reader.read()).value);
  const first = await read();
  expect(first).toContain('event: snapshot');
  expect(first).toContain('"online":true');
  expect(first).not.toContain('private-login');
  return { reader, read, controller, roomId, sessionId };
}
beforeEach(() => {
  jest.useFakeTimers('legacy');
  login('h');
  jest
    .mocked(getConfigForRead)
    .mockResolvedValue({ SiteConfig: { EnableWatchParty: true } } as never);
  jest.mocked(getAvailableApiSites).mockResolvedValue([{ key: 'a' }] as never);
});
afterEach(() => {
  partyHub.disable();
  jest.useRealTimers();
});

it.each([create, join, action, events])(
  '各路由校验登录与开关 %p',
  async (handler) => {
    logout();
    const denied = await handler(request());
    expect(denied.status).toBe(401);
    expect(denied.headers.get('Cache-Control')).toBe('no-store');
    login('h');
    disable();
    const response = await handler(request());
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'PARTY_DISABLED' });
  },
);
it('缺昵称、非法参数及源权限均在服务端拦截', async () => {
  jest
    .mocked(db.ensureUserProfile)
    .mockResolvedValueOnce({ nickname: null } as never);
  expect(await (await create(request({ playback }))).json()).toMatchObject({
    code: 'NICKNAME_REQUIRED',
  });
  expect((await create(request(null))).status).toBe(400);
  const room = await open();
  expect(
    (await events(request({}, `?room=${room.roomId}&session=wrong`))).status,
  ).toBe(409);
  expect(
    (await action(request({ ...room, action: 'message', text: '  ' }))).status,
  ).toBe(400);
  login('b');
  jest.mocked(getAvailableApiSites).mockResolvedValue([]);
  expect(await (await join(request(room))).json()).toMatchObject({
    code: 'NO_SOURCE_ACCESS',
  });
  expect((await create(request({ playback }))).status).toBe(403);
  expect(
    await (await join(request({ ...room, inviteCode: 'wrong' }))).json(),
  ).toEqual(await (await join(request({ roomId: 'missing' }))).json());
});
it('非成员与冒用会话被拒，普通成员无房主权限', async () => {
  const room = await open();
  login('b');
  expect(
    (
      await events(
        request({}, `?room=${room.roomId}&session=${room.sessionId}`),
      )
    ).status,
  ).toBe(403);
  expect((await action(request({ ...room, action: 'sync' }))).status).toBe(403);
  const { sessionId } = await (await join(request(room))).json();
  expect((await action(request({ ...room, action: 'sync' }))).status).toBe(409);
  for (const name of ['close', 'playback', 'resetInvite', 'kick']) {
    const response = await action(
      request({ ...room, sessionId, action: name }),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: 'HOST_ONLY',
      serverNow: expect.any(Number),
    });
  }
});
it('首包后每二十秒保活，abort 释放订阅和定时器', async () => {
  const { reader, read, controller } = await subscribe();
  jest.advanceTimersByTime(20000);
  expect(await read()).toContain('event: ping');
  controller.abort();
  expect((await reader.read()).done).toBe(true);
  jest.advanceTimersByTime(120000);
  expect(jest.getTimerCount()).toBe(0);
});
it.each(['unauthorized', 'disabled'])(
  '一分钟复验失败移除成员 %s',
  async (reason) => {
    const { reader, read } = await subscribe();
    if (reason === 'disabled') disable();
    else logout();
    jest.advanceTimersByTime(60000);
    for (let i = 0; i < 3; i++) expect(await read()).toContain('event: ping');
    expect(await read()).toContain(`"reason":"${reason}"`);
    expect((await reader.read()).done).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  },
);
it('积压断流，重连得到最新快照', async () => {
  const { roomId, sessionId, reader } = await subscribe();
  for (let seq = 1; seq <= 65; seq++)
    partyHub.action(
      'h',
      { roomId, sessionId, action: 'playback', playback: { ...playback, seq } },
      new Set(['a']),
    );
  await expect(reader.read()).rejects.toThrow('积压');
  const response = await events(
    request({}, `?room=${roomId}&session=${sessionId}`),
  );
  const next = response.body!.getReader();
  expect(new TextDecoder().decode((await next.read()).value)).toContain(
    '"revision":66',
  );
  await next.cancel();
});
it('连接已断但尚未通知时，写入失败只清理该连接，不影响房主操作', async () => {
  const { controller, roomId, sessionId } = await subscribe();
  const enqueue = jest
    .spyOn(ReadableStreamDefaultController.prototype, 'enqueue')
    .mockImplementationOnce(() => {
      throw new TypeError('Invalid state');
    });
  const send = (text: string) =>
    action(request({ roomId, sessionId, action: 'message', text }));
  expect((await send('一')).status).toBe(200);
  expect(enqueue).toHaveBeenCalledTimes(1);
  expect((await send('二')).status).toBe(200);
  expect(enqueue).toHaveBeenCalledTimes(1);
  controller.abort();
  enqueue.mockRestore();
});
