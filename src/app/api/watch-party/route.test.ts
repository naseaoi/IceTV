/** @jest-environment node */
import type { NextRequest } from 'next/server';

import { installStreamPolyfills } from '@/app/api/test-utils/stream-polyfills';
import { updateViewerPresence } from '@/features/playback-stats/lib/viewer-presence.server';
import { partyHub } from '@/features/watch-party/lib/party-hub.server';
import { requireActiveUser, requireAdmin } from '@/lib/api-auth';
import { getAvailableApiSites, getConfigForRead } from '@/lib/config';
import { db } from '@/lib/db';

jest.mock('@/lib/api-auth', () => ({
  requireActiveUser: jest.fn(),
  requireAdmin: jest.fn(),
  isGuardFailure: (value: object) => 'response' in value,
}));
jest.mock('@/lib/config', () => ({
  getConfigForRead: jest.fn(),
  getAvailableApiSites: jest.fn(),
}));
jest.mock('@/lib/db', () => ({
  db: { ensureUserProfile: jest.fn(), recordPartyMessage: jest.fn() },
}));
installStreamPolyfills();
const { POST: action } =
  require('./action/route') as typeof import('./action/route');
const { GET: watching } =
  require('./watching/route') as typeof import('./watching/route');
const { GET: events } =
  require('./events/route') as typeof import('./events/route');
const { POST: join } = require('./join/route') as typeof import('./join/route');
const { POST: create } = require('./route') as typeof import('./route');
const { GET: rooms } =
  require('./rooms/route') as typeof import('./rooms/route');
const { POST: closeRoom } =
  require('./rooms/close/route') as typeof import('./rooms/close/route');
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
  jest
    .mocked(requireAdmin)
    .mockResolvedValue({ response: { status: 403 } } as never);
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
  const {
    roomId,
    sessionId,
    snapshot: { inviteCode },
  } = await response.json();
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
  jest.mocked(getConfigForRead).mockResolvedValue({
    SiteConfig: { EnableWatchParty: true },
    SourceConfig: [],
  } as never);
  jest.mocked(getAvailableApiSites).mockResolvedValue([{ key: 'a' }] as never);
});
afterEach(() => {
  partyHub.disable();
  jest.advanceTimersByTime(300_000);
  jest.useRealTimers();
});

it.each([create, join, action, events, watching, rooms])(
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
  expect(
    await (await join(request({ code: room.inviteCode }))).json(),
  ).toMatchObject({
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
  const { sessionId } = await (
    await join(request({ code: room.inviteCode }))
  ).json();
  expect((await action(request({ ...room, action: 'sync' }))).status).toBe(409);
  for (const name of [
    'close',
    'playback',
    'resetInvite',
    'kick',
    'transferHost',
    'settings',
    'invite',
  ]) {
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
it('复验异常结束事件流，房主在掉线宽限内仍可用原会话连接', async () => {
  const { reader, read, roomId, sessionId } = await subscribe();
  const error = new Error('database unavailable');
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    jest.mocked(requireActiveUser).mockRejectedValueOnce(error);
    jest.advanceTimersByTime(60000);
    for (let i = 0; i < 3; i++) expect(await read()).toContain('event: ping');
    expect((await reader.read()).done).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.any(String), error);
    jest.advanceTimersByTime(119000);
    const response = await events(
      request({}, `?room=${roomId}&session=${sessionId}`),
    );
    expect(response.status).toBe(200);
    await response.body!.cancel();
  } finally {
    warn.mockRestore();
  }
});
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

it('密码加入只需短码，聊天统计失败不影响发送', async () => {
  const room = await open();
  const password = '口令';
  expect(
    (await action(request({ ...room, action: 'settings', password }))).status,
  ).toBe(200);
  login('guest');
  const code = room.inviteCode.toLowerCase();
  expect(await (await join(request({ code }))).json()).toMatchObject({
    code: 'PASSWORD_REQUIRED',
  });
  const member = await (await join(request({ code, password }))).json();
  expect(member.snapshot.hasPassword).toBe(true);
  expect(member.password).toBeUndefined();
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.mocked(db.recordPartyMessage).mockRejectedValueOnce(new Error('db'));
  const response = await action(
    request({
      roomId: room.roomId,
      sessionId: member.sessionId,
      action: 'message',
      text: '消息',
    }),
  );
  expect(response.status).toBe(200);
  expect(db.recordPartyMessage).toHaveBeenCalledWith(
    'private-login-guest',
    expect.objectContaining({
      roomId: room.roomId,
      isHost: false,
      maxMembers: 2,
    }),
  );
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});
it('列表无需昵称和请求体，成人源与无权限源始终隐藏', async () => {
  const room = await open();
  partyHub.connect('h', room.roomId, room.sessionId, jest.fn());
  await action(request({ ...room, action: 'settings', listed: true }));
  jest
    .mocked(db.ensureUserProfile)
    .mockResolvedValue({ profile_id: 'viewer', nickname: null } as never);
  const list = async () => (await rooms({} as NextRequest)).json();
  expect(await list()).toMatchObject({
    rooms: [{ code: room.inviteCode, host: { id: 'h' } }],
  });
  jest.mocked(getAvailableApiSites).mockResolvedValueOnce([]);
  expect(await list()).toEqual({ rooms: [] });
  jest.mocked(getConfigForRead).mockResolvedValueOnce({
    SiteConfig: { EnableWatchParty: true },
    SourceConfig: [{ key: 'a', nsfw: true }],
  } as never);
  expect(await list()).toEqual({ rooms: [] });
});
function admin() {
  jest.mocked(requireAdmin).mockResolvedValue({
    username: 'admin',
    isAdmin: true,
    isOwner: false,
    role: 'admin',
  });
}
it('管理员仅能按当前码关房，通知成员且审计只含操作者与作品', async () => {
  const room = await open();
  const send = jest.fn();
  partyHub.connect('h', room.roomId, room.sessionId, send);
  const { inviteCode: code } = await (
    await action(request({ ...room, action: 'resetInvite' }))
  ).json();
  expect((await closeRoom(request({ code }))).status).toBe(403);
  admin();
  const old = await closeRoom(request({ code: room.inviteCode }));
  expect(old.status).toBe(404);
  expect(await old.json()).toMatchObject({ code: 'INVALID_INVITE' });
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  expect((await closeRoom(request({ code }))).status).toBe(200);
  expect(send).toHaveBeenCalledWith('closed', { reason: 'moderated' });
  expect(warn).toHaveBeenCalledWith('管理员关闭观影室', {
    operator: 'admin',
    title: playback.title,
  });
  warn.mockRestore();
  expect((await closeRoom(request({ code }))).status).toBe(404);
});
it('开关关闭时管理员关房也被拒绝', async () => {
  admin();
  disable();
  const response = await closeRoom(request());
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: 'PARTY_DISABLED' });
});

async function watch(id: string, query = '&accept=1', count = 1) {
  login(id);
  const controller = new AbortController();
  const response = await watching(
    request({}, `?title=影·片&source=a${query}`, controller.signal),
  );
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const read = async () =>
    new TextDecoder().decode((await reader.read()).value);
  expect(await read()).toContain(`"viewerCount":${count}`);
  return { reader, read, controller };
}
it('即时邀请按账号投递，连接补领，静默和未声明接收的标签页只收到人数', async () => {
  const room = await open();
  const first = await watch('first');
  const second = await watch('first');
  const muted = await watch('muted', '&accept=1&muted=x&muted=h');
  const off = await watch('off', '');
  const other = await watch('other', '&accept=1&year=2025');
  login('h');
  expect((await action(request({ ...room, action: 'invite' }))).status).toBe(
    200,
  );
  expect(await first.read()).toContain(room.inviteCode);
  const late = await watch('late');
  expect(await late.read()).toContain('event: invite');
  jest.advanceTimersByTime(20000);
  for (const channel of [first, second, muted, off, other, late])
    expect(await channel.read()).toContain('event: viewers');
});
it('成人源房间不向普通源观众投递', async () => {
  const room = await open();
  jest.mocked(getConfigForRead).mockResolvedValue({
    SiteConfig: { EnableWatchParty: true },
    SourceConfig: [{ key: 'a', nsfw: true }],
  } as never);
  jest
    .mocked(getAvailableApiSites)
    .mockResolvedValue([{ key: 'a' }, { key: 'b' }] as never);
  login('viewer');
  const response = await watching(request({}, '?title=影片&source=b&accept=1'));
  const reader = response.body!.getReader();
  const read = async () =>
    new TextDecoder().decode((await reader.read()).value);
  expect(await read()).toContain('"viewerCount":1');
  login('h');
  await action(request({ ...room, action: 'invite' }));
  jest.advanceTimersByTime(20000);
  expect(await read()).toContain('event: viewers');
  await reader.cancel();
});
it('离房后心跳补领仍开放的邀请', async () => {
  const room = await open();
  const channel = await watch('in-room');
  const { sessionId } = await (
    await join(request({ code: room.inviteCode }))
  ).json();
  partyHub.action('h', { ...room, action: 'invite' }, new Set());
  await action(request({ ...room, sessionId, action: 'leave' }));
  jest.advanceTimersByTime(20000);
  expect(await channel.read()).toContain('event: viewers');
  expect(await channel.read()).toContain(room.inviteCode);
});
it('观看连接写入失败不影响其他账号投递和房主响应', async () => {
  const room = await open();
  await watch('broken');
  const same = await watch('broken');
  const ok = await watch('ok');
  login('h');
  const enqueue = jest
    .spyOn(ReadableStreamDefaultController.prototype, 'enqueue')
    .mockImplementationOnce(() => {
      throw new TypeError('Invalid state');
    });
  try {
    expect((await action(request({ ...room, action: 'invite' }))).status).toBe(
      200,
    );
    expect(await same.read()).toContain(room.inviteCode);
    expect(await ok.read()).toContain(room.inviteCode);
  } finally {
    enqueue.mockRestore();
  }
});
it('连接不写在看，人数含自己且按账号去重，停止与过期即时推送', async () => {
  jest.useRealTimers();
  jest.useFakeTimers('modern');
  const alice = await watch('alice');
  const bob = await watch('bob');
  const report = (id: string, active = true) =>
    updateViewerPresence({
      username: 'private-login-' + id,
      sessionId: id,
      title: '影片',
      year: '',
      watching: active,
    });
  expect(report('alice')).toBe(1);
  expect(await bob.read()).toContain('"viewerCount":2');
  expect(report('bob')).toBe(2);
  expect(await alice.read()).toContain('"viewerCount":2');
  report('bob', false);
  expect(await alice.read()).toContain('"viewerCount":1');
  jest.advanceTimersByTime(150000);
  for (let i = 0; i < 7; i++)
    expect(await bob.read()).toContain('"viewerCount":2');
  expect(await bob.read()).toContain('"viewerCount":1');
  partyHub.disable();
  expect(jest.getTimerCount()).toBe(0);
});
it('无权限或成人源推零，复验刷新可用源', async () => {
  jest.mocked(getConfigForRead).mockResolvedValueOnce({
    SiteConfig: { EnableWatchParty: true },
    SourceConfig: [{ key: 'a', nsfw: true }],
  } as never);
  const adult = await watch('adult', '', 0);
  await adult.reader.cancel();
  jest.mocked(getAvailableApiSites).mockResolvedValueOnce([]);
  const channel = await watch('restricted', '', 0);
  jest.advanceTimersByTime(60000);
  for (let i = 0; i < 3; i++)
    expect(await channel.read()).toContain('"viewerCount":0');
  expect(await channel.read()).toContain('"viewerCount":1');
});
it.each([logout, disable])(
  '观看复验失败关闭连接并清理心跳 %p',
  async (fail) => {
    const channel = await watch('verify');
    fail();
    jest.advanceTimersByTime(60000);
    for (let i = 0; i < 3; i++)
      expect(await channel.read()).toContain('event: viewers');
    expect((await channel.reader.read()).done).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  },
);
it('单账号第九条连接被拒，abort、取消和关闭开关释放名额与定时器', async () => {
  expect((await watching(request())).status).toBe(400);
  const channels = [];
  for (let i = 0; i < 8; i++) channels.push(await watch('many'));
  const denied = await watching(request({}, '?title=t&source=a'));
  expect(denied.status).toBe(429);
  expect(await denied.json()).toMatchObject({ code: 'RATE_LIMITED' });
  channels[0].controller.abort();
  await channels[1].reader.cancel();
  await watch('many');
  await watch('many');
  partyHub.disable();
  expect((await channels[2].reader.read()).done).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});
it('观看首包写入失败也释放登记和定时器', async () => {
  const enqueue = jest
    .spyOn(ReadableStreamDefaultController.prototype, 'enqueue')
    .mockImplementationOnce(() => {
      throw new TypeError('Invalid state');
    });
  try {
    const response = await watching(request({}, '?title=t&source=a'));
    expect((await response.body!.getReader().read()).done).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    enqueue.mockRestore();
  }
  for (let i = 0; i < 8; i++) await watch('h');
});
