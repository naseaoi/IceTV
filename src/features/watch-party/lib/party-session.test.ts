import type { PartySnapshot } from '@/features/watch-party/types';

import { PartySession } from './party-session';

class FakeEventSource extends EventTarget {
  static CLOSED = 2;
  static all: FakeEventSource[] = [];
  static get latest() {
    return FakeEventSource.all[FakeEventSource.all.length - 1];
  }
  readyState = 1;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    super();
    FakeEventSource.all.push(this);
  }
  close() {
    this.readyState = 2;
  }
  emit(name: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
  }
  fail(readyState: number) {
    this.readyState = readyState;
    this.onerror?.();
  }
}

const playback = {
  source: 'a',
  videoId: '1',
  title: '影片',
  year: '',
  episode: { index: 0 },
  position: 10,
  playing: true,
  rate: 1,
  blockAd: false,
};
const member = (id: string, isHost = false) => ({
  id,
  nickname: id,
  avatar: null,
  isHost,
  online: true,
});
const snapshot = (overrides: Partial<PartySnapshot> = {}): PartySnapshot => ({
  roomId: 'r',
  inviteCode: code,
  listed: false,
  hasPassword: false,
  selfId: 'me',
  hostId: 'host',
  members: [member('host', true), member('me')],
  messages: [],
  playback: { ...playback, serverAt: 1, revision: 5 },
  serverNow: Date.now(),
  ...overrides,
});
const code = 'K7M2P9QX';

type Reply = { status?: number; body: unknown };
let requests: { path: string; body: Record<string, unknown> }[];
let reply: (path: string, body: Record<string, unknown>) => Reply;
const onClosed = jest.fn();
let session: PartySession;

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};
const count = (path: string, action?: string) =>
  requests.filter(
    (item) => item.path === path && (!action || item.body.action === action),
  ).length;

beforeEach(() => {
  jest.useFakeTimers('modern');
  FakeEventSource.all = [];
  requests = [];
  onClosed.mockClear();
  reply = (path) =>
    path === '/join'
      ? { body: { sessionId: `s${count('/join')}`, snapshot: snapshot() } }
      : { body: { serverNow: Date.now() } };
  Object.assign(globalThis, {
    EventSource: FakeEventSource,
    fetch: jest.fn(async (url: string, init: { body: string }) => {
      const path = url.replace('/api/watch-party', '');
      const body = JSON.parse(init.body);
      requests.push({ path, body });
      const { status = 200, body: data } = reply(path, body);
      return { ok: status < 400, status, json: async () => data };
    }),
  });
  session = new PartySession(onClosed);
});
afterEach(() => {
  session.dispose();
  jest.useRealTimers();
});

async function join() {
  await session.join(code);
  await flush();
}

it('加入后建立事件流，忽略重复消息与旧版本播放状态', async () => {
  await join();
  const stream = FakeEventSource.latest;
  expect(stream.url).toContain('room=r&session=s1');
  stream.emit('snapshot', snapshot());
  expect(session.getState()).toMatchObject({
    status: 'joined',
    connected: true,
  });

  const message = {
    id: 1,
    at: 1,
    authorId: 'host',
    nickname: 'host',
    text: '在吗',
    kind: 'chat',
  };
  stream.emit('message', message);
  stream.emit('message', message);
  expect(session.getState().messages).toHaveLength(1);

  stream.emit('playback', {
    ...playback,
    position: 99,
    serverAt: 1,
    revision: 4,
  });
  expect(session.getState().playback?.position).toBe(10);
  stream.emit('playback', {
    ...playback,
    position: 99,
    serverAt: 1,
    revision: 6,
  });
  expect(session.getState().playback?.position).toBe(99);
});

it('相同版本的广播与同步响应不通知订阅者，新快照与换房按各自版本更新', async () => {
  await join();
  const listen = jest.fn();
  session.subscribe(listen);
  const current = snapshot().playback;
  FakeEventSource.latest.emit('playback', current);
  const normal = reply;
  reply = () => ({ body: { serverNow: Date.now(), playback: current } });
  await session.send({ action: 'sync' });
  expect(listen).not.toHaveBeenCalled();
  FakeEventSource.latest.emit(
    'snapshot',
    snapshot({ playback: { ...current, revision: 6, position: 70 } }),
  );
  expect(session.getState().playback?.position).toBe(70);
  reply = normal;
  await join();
  expect(session.getState().playback?.position).toBe(10);
});

it('加入失败抛出服务端文案并回到未进房状态', async () => {
  reply = () => ({
    status: 409,
    body: { error: '观影室已满', code: 'ROOM_FULL' },
  });
  await expect(session.join(code)).rejects.toMatchObject({
    message: '观影室已满',
    code: 'ROOM_FULL',
  });
  expect(session.getState().status).toBe('idle');
  expect(FakeEventSource.all).toHaveLength(0);
});

it('加入途中离开时迟到的响应不会进房', async () => {
  const joining = session.join(code);
  session.dispose();
  await joining;
  expect(session.getState().status).toBe('idle');
  expect(FakeEventSource.all).toHaveLength(0);
});

it('普通断线等浏览器重连，会话失效时重新加入换取新会话', async () => {
  await join();
  FakeEventSource.latest.emit('snapshot', snapshot());
  FakeEventSource.latest.fail(0);
  expect(session.getState().connected).toBe(false);
  jest.advanceTimersByTime(5_000);
  await flush();
  expect(count('/join')).toBe(1);

  const normal = reply;
  reply = (path, body) =>
    body.action === 'sync'
      ? { status: 403, body: { code: 'NOT_MEMBER' } }
      : normal(path, body);
  FakeEventSource.latest.fail(2);
  await flush();
  reply = normal;
  jest.advanceTimersByTime(1_000);
  await flush();
  expect(count('/join')).toBe(2);
  expect(FakeEventSource.latest.url).toContain('session=s2');
});

it('会话有效时按退避重开原事件流，收到快照才重置延迟', async () => {
  await join();
  const original = FakeEventSource.latest;
  original.emit('snapshot', snapshot());
  for (const delay of [1000, 2000, 5000, 1000]) {
    const previous = FakeEventSource.latest;
    previous.fail(2);
    await flush();
    session.resync();
    await flush();
    jest.advanceTimersByTime(delay - 1);
    expect(FakeEventSource.latest).toBe(previous);
    jest.advanceTimersByTime(1);
    await flush();
    expect(count('/join')).toBe(1);
    expect(FakeEventSource.latest).not.toBe(previous);
    expect(FakeEventSource.latest.url).toBe(original.url);
    expect(session.getState().connected).toBe(false);
    if (delay === 5000) FakeEventSource.latest.emit('snapshot', snapshot());
  }
  FakeEventSource.latest.fail(2);
  await flush();
  session.dispose();
  expect(jest.getTimerCount()).toBe(0);
});

it('等待重开时复验发现已被移除，只重新加入一次', async () => {
  await join();
  FakeEventSource.latest.fail(2);
  await flush();
  const normal = reply;
  reply = () => ({ status: 403, body: { code: 'NOT_MEMBER' } });
  session.resync();
  await flush();
  reply = normal;
  jest.advanceTimersByTime(1_000);
  await flush();
  expect(count('/join')).toBe(2);
  expect(FakeEventSource.all).toHaveLength(2);
  expect(FakeEventSource.latest.url).toContain('session=s2');
});

it('重开等待跨过看门狗检查时不会提前开流，换房取消原定重开', async () => {
  await join();
  jest.advanceTimersByTime(59_500);
  FakeEventSource.latest.fail(2);
  await flush();
  jest.advanceTimersByTime(500);
  expect(FakeEventSource.all).toHaveLength(1);
  await session.join('ABCDEFGH');
  await flush();
  jest.advanceTimersByTime(1_000);
  expect(FakeEventSource.all).toHaveLength(2);
  expect(FakeEventSource.latest.url).toContain('session=s2');
});

it('加入请求无响应时 15 秒后按网络错误退出', async () => {
  jest.mocked(fetch).mockImplementationOnce(() => new Promise(() => {}));
  const failed = jest.fn();
  void session.join(code).catch(failed);
  jest.advanceTimersByTime(15_000);
  await flush();
  expect(failed).toHaveBeenCalledWith(
    expect.objectContaining({ code: 'NETWORK', status: 0 }),
  );
  expect(session.getState().status).toBe('idle');
});

it('同步响应体挂起也受 8 秒截止时间限制', async () => {
  await join();
  jest.mocked(fetch).mockResolvedValueOnce({
    ok: true,
    json: () => new Promise(() => {}),
  } as Response);
  const failed = jest.fn();
  void session.send({ action: 'sync' }).catch(failed);
  await flush();
  jest.advanceTimersByTime(8_000);
  await flush();
  expect(failed).toHaveBeenCalledWith(
    expect.objectContaining({ code: 'NETWORK', status: 0 }),
  );
});

it('重新加入遇到服务端错误时继续重试，房间不存在时退出', async () => {
  await join();
  let status = 503;
  reply = (path) =>
    path === '/join'
      ? { status, body: { error: 'x' } }
      : { status: 403, body: { code: 'NOT_MEMBER' } };
  FakeEventSource.latest.fail(2);
  await flush();
  jest.advanceTimersByTime(1_000);
  await flush();
  expect(session.getState().status).toBe('joined');
  expect(onClosed).not.toHaveBeenCalled();

  status = 404;
  jest.advanceTimersByTime(2_000);
  await flush();
  expect(session.getState().status).toBe('idle');
  expect(onClosed).toHaveBeenCalledWith('ended');
});

it('事件流静默过久时重建连接', async () => {
  await join();
  jest.advanceTimersByTime(60_000);
  await flush();
  expect(FakeEventSource.all).toHaveLength(2);
  expect(FakeEventSource.all[0].readyState).toBe(2);
});

it('房间码随快照和设置更新，接任房主取得密码，移交后忽略迟到的密码', async () => {
  await session.join('old');
  await flush();
  expect(session.getState().code).toBe(code);
  FakeEventSource.latest.emit('snapshot', snapshot({ inviteCode: 'current' }));
  expect(session.getState().code).toBe('current');
  FakeEventSource.latest.emit('settings', {
    inviteCode: 'new',
    listed: false,
    hasPassword: true,
  });
  expect(session.getState().code).toBe('new');
  reply = (_path, body) => ({
    body: {
      serverNow: Date.now(),
      ...(body.action === 'sync' ? { password: 'secret' } : {}),
    },
  });
  FakeEventSource.latest.emit('members', {
    hostId: 'me',
    members: [member('me', true)],
  });
  await flush();
  expect(session.isHost()).toBe(true);
  expect(session.getState()).toMatchObject({
    roomId: 'r',
    code: 'new',
    password: 'secret',
  });
  const pending = session.send({ action: 'sync' });
  FakeEventSource.latest.emit('members', {
    hostId: 'host',
    members: [member('me'), member('host', true)],
  });
  expect(session.getState().password).toBeNull();
  await pending;
  expect(session.getState().password).toBeNull();
});

it('重置房间码以接口响应为准，不等事件流送达', async () => {
  await join();
  const setHost = (hostId: string) =>
    FakeEventSource.latest.emit('members', {
      hostId,
      members: [member('host', hostId === 'host'), member('me')],
    });
  setHost('me');
  reply = () => ({ body: { serverNow: Date.now(), inviteCode: 'fresh' } });
  await session.send({ action: 'resetInvite' });
  expect(session.getState().code).toBe('fresh');

  // 移交后迟到的响应可能已被新房主的重置取代
  reply = () => ({ body: { serverNow: Date.now(), inviteCode: 'stale' } });
  const pending = session.send({ action: 'resetInvite' });
  setHost('host');
  await pending;
  expect(session.getState().code).toBe('fresh');
});

it('被移出后停止一切请求并通知原因', async () => {
  await join();
  FakeEventSource.latest.emit('closed', { reason: 'kicked' });
  expect(onClosed).toHaveBeenCalledWith('kicked');
  const before = requests.length;
  jest.advanceTimersByTime(120_000);
  await flush();
  expect(requests).toHaveLength(before);
  await expect(
    session.send({ action: 'message', text: 'hi' }),
  ).rejects.toMatchObject({ code: 'NOT_IN_PARTY' });
});

it('主动离开会通知服务端', async () => {
  await join();
  session.leave();
  await flush();
  expect(count('/action', 'leave')).toBe(1);
  expect(session.getState().status).toBe('idle');
  expect(onClosed).not.toHaveBeenCalled();
});

it.each(['有效', '已回收', '已接管'])(
  '断网后会话%s，只有明确回收才重新加入',
  async (result) => {
    await join();
    const normal = reply;
    const original = FakeEventSource.latest;
    for (const [i, delay] of [
      1000, 2000, 5000, 10000, 15000, 15000,
    ].entries()) {
      reply = () => {
        if (!i) throw new Error('断网');
        return { status: i === 1 ? 429 : 503, body: {} };
      };
      const stream = FakeEventSource.latest;
      stream.fail(2);
      await flush();
      jest.advanceTimersByTime(delay - 1);
      expect(FakeEventSource.latest).toBe(stream);
      jest.advanceTimersByTime(1);
      await flush();
      expect(count('/join')).toBe(1);
      expect(FakeEventSource.latest).not.toBe(stream);
      expect(FakeEventSource.latest.url).toBe(original.url);
    }
    if (result === '有效') {
      reply = normal;
      FakeEventSource.latest.emit('snapshot', snapshot());
      expect(session.getState().connected).toBe(true);
    } else {
      const code = result === '已回收' ? 'NOT_MEMBER' : 'SESSION_REPLACED';
      reply = () => ({ status: 403, body: { code } });
      FakeEventSource.latest.fail(2);
      await flush();
      reply = normal;
      jest.advanceTimersByTime(15_000);
      await flush();
      if (result === '已接管') {
        expect(onClosed).toHaveBeenCalledWith('replaced');
        expect(session.getState().status).toBe('idle');
      } else expect(FakeEventSource.latest.url).toContain('session=s2');
    }
    expect(count('/join')).toBe(result === '已回收' ? 2 : 1);
  },
);

it('休眠后会话已被回收时，切回前台立即重新加入', async () => {
  await join();
  const joinReply = reply;
  reply = (path, body) =>
    body.action === 'sync'
      ? { status: 403, body: { error: 'x', code: 'NOT_MEMBER' } }
      : joinReply(path, body);
  FakeEventSource.latest.emit('snapshot', snapshot());
  session.resync();
  await flush();
  expect(session.getState().connected).toBe(false);
  reply = joinReply;
  jest.advanceTimersByTime(1_000);
  await flush();
  expect(count('/join')).toBe(2);
  expect(session.getState().status).toBe('joined');
});

it.each([
  ['切回前台', () => session.resync()],
  ['事件流重连被拒', () => FakeEventSource.latest.fail(2)],
])('会话被其他页面接管后%s时直接退出，不抢回', async (_name, trigger) => {
  await join();
  reply = () => ({
    status: 409,
    body: { error: 'x', code: 'SESSION_REPLACED' },
  });
  trigger();
  await flush();
  jest.advanceTimersByTime(60_000);
  await flush();
  expect(onClosed).toHaveBeenCalledWith('replaced');
  expect(count('/join')).toBe(1);
});

it('退出遇到网络与服务端错误按 1、3、10 秒重试原会话，不影响新房间', async () => {
  await join();
  reply = (path, body) => {
    if (body.action === 'leave') {
      if (count('/action', 'leave') === 1) throw new Error('offline');
      return { status: 503, body: {} };
    }
    if (path === '/join')
      return {
        body: { sessionId: 'new', snapshot: snapshot({ roomId: 'other' }) },
      };
    return { body: { serverNow: Date.now() } };
  };
  session.leave();
  expect(session.getState().status).toBe('idle');
  await join();
  for (const [i, delay] of [1000, 3000, 10000].entries()) {
    jest.advanceTimersByTime(delay - 1);
    await flush();
    expect(count('/action', 'leave')).toBe(i + 1);
    jest.advanceTimersByTime(1);
    await flush();
    expect(count('/action', 'leave')).toBe(i + 2);
  }
  jest.advanceTimersByTime(15000);
  await flush();
  expect(
    requests
      .filter(({ body }) => body.action === 'leave')
      .map(({ body }) => body),
  ).toEqual(Array(4).fill({ roomId: 'r', sessionId: 's1', action: 'leave' }));
  expect(session.getState().roomId).toBe('other');
});
it.each([403, 409, 429])('退出遇到 %i 不重试', async (status) => {
  await join();
  reply = () => ({ status, body: {} });
  session.leave();
  await flush();
  jest.advanceTimersByTime(15000);
  await flush();
  expect(count('/action', 'leave')).toBe(1);
});

it('被动离开房间时保留原因，再次进房后清空', async () => {
  await session.join(code);
  FakeEventSource.latest.emit('closed', { reason: 'restarting' });
  expect(onClosed).toHaveBeenCalledWith('restarting');
  expect(session.getState()).toMatchObject({
    status: 'idle',
    closedReason: 'restarting',
  });
  await session.join(code);
  expect(session.getState().closedReason).toBeNull();
  session.leave();
  expect(session.getState().closedReason).toBeNull();
});
