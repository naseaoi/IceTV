/** @jest-environment node */
import { PartyHub } from './party-hub.server';

const sources = new Set(['a']);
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
const user = (id: string) => ({ id, nickname: `昵称${id}`, avatar: null });
let hub: PartyHub;
let room: ReturnType<PartyHub['create']>;
const join = (id: string, code = room.inviteCode) =>
  hub.join(user(id), room.roomId, code, sources);
const host = (action: string, extra = {}) =>
  hub.action(
    'h',
    { roomId: room.roomId, sessionId: room.sessionId, action, ...extra },
    sources,
  );
const connect = (id = 'h', sessionId = room.sessionId, send = jest.fn()) =>
  hub.connect(id, room.roomId, sessionId, send);
beforeEach(() => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(20000);
  let n = 0;
  hub = new PartyHub(
    () => Date.now(),
    () => String(++n),
  );
  room = hub.create(user('h'), playback, sources);
});
afterEach(() => {
  hub.disable();
  jest.useRealTimers();
});

it('重置仅废止旧邀请，替换会话后旧连接与操作均失效，踢出后禁止再入', () => {
  const first = join('a');
  const send = jest.fn();
  const cleanup = connect('a', first.sessionId, send);
  const code = host('resetInvite').inviteCode;
  expect(() => join('b')).toThrow('邀请');
  const second = join('a', '');
  expect(second.inviteCode).toBeUndefined();
  expect(send).toHaveBeenCalledWith('closed', { reason: 'replaced' });
  connect('a', second.sessionId, send);
  cleanup();
  expect(() =>
    hub.action('a', { ...first, roomId: room.roomId, action: 'sync' }, sources),
  ).toThrow(expect.objectContaining({ code: 'SESSION_REPLACED' }));
  host('kick', { memberId: 'a' });
  expect(send).toHaveBeenCalledWith('closed', { reason: 'kicked' });
  expect(() => join('a', code)).toThrow('邀请');
  expect(join('b', code).snapshot.members).toHaveLength(2);
});
it('失败邀请按账号限流，正确邀请仍能加入', () => {
  for (let i = 0; i < 10; i++) expect(() => join('a', 'bad')).toThrow('邀请');
  expect(() => hub.join(user('a'), 'missing', 'bad', sources)).toThrow(
    expect.objectContaining({ status: 429 }),
  );
  expect(join('a').sessionId).toBeTruthy();
});
it('重复序号不广播，时间夹取且换源失败不消耗版本', () => {
  const send = jest.fn();
  connect('h', room.sessionId, send);
  expect(room.snapshot.playback.serverAt).toBe(15000);
  const next = { ...playback, sampledAt: 23000, seq: 1 };
  expect(() =>
    host('playback', { playback: { ...next, source: 'b' } }),
  ).toThrow('访问权限');
  expect(host('playback', { playback: next }).playback).toMatchObject({
    serverAt: 20000,
    revision: 2,
  });
  expect(host('playback', { playback }).playback?.revision).toBe(2);
  expect(
    send.mock.calls.filter(([event]) => event === 'playback'),
  ).toHaveLength(1);
});
it.each([
  { position: Infinity },
  { position: -1 },
  { seq: 1.1 },
  { sampledAt: NaN },
  { rate: 0.09 },
  { rate: 4.1 },
  { episode: { index: -1 } },
  { title: 'a'.repeat(301) },
  { blockAd: 1 },
])('拒绝异常播放字段 %j', (patch) => {
  expect(() =>
    host('playback', { playback: { ...playback, ...patch } }),
  ).toThrow('参数');
});
it('消息按 Unicode 计数，跨会话限流，保留最后一百条', () => {
  connect();
  const text = '𠮷'.repeat(300);
  for (const invalid of ['  ', text + '字'])
    expect(() => host('message', { text: invalid })).toThrow('参数');
  for (let i = 0; i < 5; i++) host('message', { text });
  room.sessionId = join('h').sessionId;
  connect();
  expect(() => host('message', { text })).toThrow(
    expect.objectContaining({ status: 429 }),
  );
  for (let i = 0; i < 101; i++) {
    jest.advanceTimersByTime(5000);
    host('message', { text: ` ${i} ` });
  }
  const { messages } = join('h').snapshot;
  expect(messages).toHaveLength(100);
  expect(messages[0]).toMatchObject({ text: '1', kind: 'chat' });
});
it('断线保留资格，房主超时按加入而非连线顺序移交', () => {
  const leave = connect();
  const a = join('a');
  const b = join('b');
  connect('b', b.sessionId);
  connect('a', a.sessionId);
  connect('c', join('c').sessionId)();
  join('d');
  leave();
  jest.advanceTimersByTime(30000);
  expect(() => join('c', '')).toThrow('邀请');
  expect(() => join('d', '')).toThrow('邀请');
  jest.advanceTimersByTime(89999);
  expect(host('sync').inviteCode).toBe(room.inviteCode);
  jest.advanceTimersByTime(1);
  expect(join('b', '').snapshot.hostId).toBe('a');
});
it('主动离开立即移交，无在线成员时关房', () => {
  const a = join('a');
  connect('a', a.sessionId);
  host('leave');
  hub.action(
    'a',
    { roomId: room.roomId, sessionId: a.sessionId, action: 'leave' },
    sources,
  );
  expect(() => join('a')).toThrow('邀请');
  expect(jest.getTimerCount()).toBe(0);
});
it('房间满员允许重入，新房关闭原房，满十二小时结束', () => {
  for (let i = 0; i < 7; i++) join(String(i));
  expect(() => join('new')).toThrow('已满');
  const send = jest.fn();
  connect('1', join('1').sessionId, send);
  room = hub.create(user('h'), playback, sources);
  expect(send).toHaveBeenCalledWith('closed', { reason: 'ended' });
  connect();
  jest.advanceTimersByTime(12 * 3600_000);
  expect(() => host('sync')).toThrow('不在');
  expect(jest.getTimerCount()).toBe(0);
});
it('全站最多两百间，达到上限仍可替换自己的房间', () => {
  for (let i = 0; i < 199; i++) hub.create(user(String(i)), playback, sources);
  expect(() => hub.create(user('other'), playback, sources)).toThrow('上限');
  expect(hub.create(user('h'), playback, sources).roomId).not.toBe(room.roomId);
});
