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
const join = (id: string, code = room.snapshot.inviteCode, password?: string) =>
  hub.join(user(id), code, password, sources);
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

it('广播名单途中积压掉线，后面的成员最终看到离线状态', () => {
  connect();
  const first = jest.fn();
  const disconnect = connect('a', join('a').sessionId, first);
  const last = jest.fn();
  connect('b', join('b').sessionId, last);
  first.mockImplementation((event) => {
    if (event === 'members') disconnect();
  });
  join('c');
  const rosters = last.mock.calls.filter(([event]) => event === 'members');
  expect(rosters[rosters.length - 1][1].members).toContainEqual(
    expect.objectContaining({ id: 'a', online: false }),
  );
});
it('重置仅废止旧邀请，替换会话后旧连接与操作均失效，踢出后禁止再入', () => {
  const first = join('a');
  const send = jest.fn();
  const cleanup = connect('a', first.sessionId, send);
  const code = host('resetInvite').inviteCode;
  expect(() => join('b')).toThrow('邀请');
  const second = join('a');
  expect(second).not.toHaveProperty('inviteCode');
  expect(second.snapshot.inviteCode).toBe(code);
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
it('加入与定位共用失败限流，超限后仅已准入账号可重入', () => {
  connect();
  join('b');
  for (const id of ['a', 'b']) {
    for (let i = 0; i < 9; i++) expect(() => join(id, 'bad')).toThrow('邀请');
    expect(() => hub.locate(id, 'bad')).toThrow('邀请');
  }
  expect(() => hub.locate('a', room.snapshot.inviteCode)).toThrow(
    expect.objectContaining({ code: 'RATE_LIMITED' }),
  );
  expect(join('b').sessionId).toBeTruthy();
  expect(() => join('a')).toThrow(expect.objectContaining({ status: 429 }));
  jest.advanceTimersByTime(60000);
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
  { stalled: 'true' },
  { stalled: null },
  { blockAd: 1 },
])('拒绝异常播放字段 %j', (patch) => {
  expect(() =>
    host('playback', { playback: { ...playback, ...patch } }),
  ).toThrow('参数');
});
it('房主缓冲状态随播放广播与快照下发，旧客户端省略字段也可播放', () => {
  const send = jest.fn();
  connect('h', room.sessionId, send);
  host('playback', {
    playback: { ...playback, playing: false, stalled: true, seq: 1 },
  });
  expect(send).toHaveBeenCalledWith(
    'playback',
    expect.objectContaining({ stalled: true }),
  );
  expect(join('a').snapshot.playback.stalled).toBe(true);
  expect(
    host('playback', { playback: { ...playback, seq: 2 } }).playback?.playing,
  ).toBe(true);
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
  expect(host('sync').password).toBeNull();
  jest.advanceTimersByTime(1);
  expect(join('b').snapshot.hostId).toBe('a');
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
  jest.advanceTimersByTime(300000);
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
  jest.advanceTimersByTime(300000);
  expect(jest.getTimerCount()).toBe(0);
});
it('全站最多两百间，达到上限仍可替换自己的房间', () => {
  for (let i = 0; i < 199; i++) hub.create(user(String(i)), playback, sources);
  expect(() => hub.create(user('other'), playback, sources)).toThrow('上限');
  expect(hub.create(user('h'), playback, sources).roomId).not.toBe(room.roomId);
});

it('重置与改密码只保留现有成员，旧码仅供已准入成员重返', () => {
  const leave = (id: string, sessionId: string) =>
    hub.action(
      id,
      { roomId: room.roomId, sessionId, action: 'leave' },
      sources,
    );
  leave('a', join('a').sessionId);
  const b = join('b');
  const code = host('resetInvite').inviteCode!;
  expect(() => join('a')).toThrow('邀请');
  leave('b', b.sessionId);
  expect(hub.locate('b', room.snapshot.inviteCode)).toEqual({
    source: 'a',
    videoId: '1',
  });
  host('settings', { listed: true });
  leave('b', join('b').sessionId);
  join('c', code);
  host('settings', { password: 'abc' });
  expect(() => join('b')).toThrow('邀请');
  expect(() => join('b', code)).toThrow(
    expect.objectContaining({ code: 'PASSWORD_REQUIRED' }),
  );
  expect(join('c').snapshot.listed).toBe(true);
  host('kick', { memberId: 'c' });
  expect(() => hub.locate('c', code)).toThrow('邀请');
  expect(() => join('c', code, 'abc')).toThrow('邀请');
});
it('连续五次密码错误锁定账号十分钟，其他成员与房间不受影响', () => {
  connect();
  host('settings', { password: 'abc' });
  const attempt = (password: string) => () =>
    join('a', room.snapshot.inviteCode, password);
  for (let i = 0; i < 4; i++)
    expect(attempt('bad')).toThrow(
      expect.objectContaining({ code: 'WRONG_PASSWORD' }),
    );
  expect(attempt('bad')).toThrow(
    expect.objectContaining({ code: 'PASSWORD_LOCKED' }),
  );
  expect(join('b', room.snapshot.inviteCode, 'abc').sessionId).toBeTruthy();
  const other = hub.create(user('z'), playback, sources);
  expect(join('a', other.snapshot.inviteCode).sessionId).toBeTruthy();
  jest.advanceTimersByTime(599999);
  expect(attempt('abc')).toThrow(
    expect.objectContaining({ code: 'PASSWORD_LOCKED' }),
  );
  jest.advanceTimersByTime(1);
  expect(attempt('abc')).not.toThrow();
});
it('设置事件与快照共享当前码，密码仅回房主', () => {
  const send = jest.fn();
  connect('h', room.sessionId, send);
  expect(room.password).toBeNull();
  for (const password of ['', '字'.repeat(33), true])
    expect(() => host('settings', { password })).toThrow('参数');
  const password = '密'.repeat(32);
  const result = host('settings', { listed: true, password });
  expect(result.password).toBe(password);
  expect(room).not.toHaveProperty('inviteCode');
  expect(send).toHaveBeenCalledWith('settings', {
    inviteCode: room.snapshot.inviteCode,
    listed: true,
    hasPassword: true,
  });
  expect(JSON.stringify(send.mock.calls)).not.toContain(password);
  const member = join('a', room.snapshot.inviteCode, password);
  expect(member.snapshot).toMatchObject({ listed: true, hasPassword: true });
  expect(JSON.stringify(member)).not.toContain(password);
  expect(member.snapshot.inviteCode).toBe(room.snapshot.inviteCode);
  expect(host('sync').password).toBe(password);
  const receive = jest.fn();
  connect('a', member.sessionId, receive);
  const reset = host('resetInvite');
  expect(receive).toHaveBeenCalledWith('settings', {
    inviteCode: reset.inviteCode,
    listed: true,
    hasPassword: true,
  });
  expect(JSON.stringify(receive.mock.calls)).not.toContain(password);
  expect(host('settings', { password: null }).password).toBeNull();
});
it('多人统计核实作品、成员与九十秒宽限，结束后保留五分钟', () => {
  const stats = () => hub.stats('h', room.roomId, playback);
  connect();
  expect(stats()).toBeUndefined();
  join('a');
  expect(stats()).toMatchObject({ isHost: true, maxMembers: 2 });
  expect(hub.stats('b', room.roomId, playback)).toBeUndefined();
  expect(
    hub.stats('a', room.roomId, { ...playback, year: '2020' }),
  ).toBeUndefined();
  expect(
    hub.stats('a', room.roomId, { ...playback, title: '另一作品' }),
  ).toBeUndefined();
  host('kick', { memberId: 'a' });
  jest.advanceTimersByTime(90001);
  expect(stats()).toBeUndefined();
  join('b');
  host('close');
  jest.advanceTimersByTime(299999);
  expect(stats()).toBeDefined();
  jest.advanceTimersByTime(1);
  expect(stats()).toBeUndefined();
});

it('离开超过九十秒后的迟到上报不再计入，房主移交后撤回未领取的邀请', () => {
  connect();
  const a = join('a');
  connect('a', a.sessionId);
  const b = join('b');
  connect('b', b.sessionId);
  host('invite');
  host('leave');
  expect(hub.hasOpenInvite(playback)).toBe(false);
  expect(hub.stats('h', room.roomId, playback)).toBeDefined();
  jest.advanceTimersByTime(90001);
  expect(hub.stats('h', room.roomId, playback)).toBeUndefined();
  expect(hub.stats('a', room.roomId, playback)).toBeDefined();
});

it('同伴不含本人，三人房按掉线与主动离开的实际时刻计算宽限，关房冻结名单', () => {
  const disconnectHost = connect();
  const companions = (id: string) =>
    hub.stats(id, room.roomId, playback)?.companionIds;
  const a = join('a');
  connect('a', a.sessionId);
  expect(companions('h')).toEqual(['a']);
  const b = join('b');
  connect('b', b.sessionId);
  expect(companions('a')).toEqual(['h', 'b']);
  disconnectHost();
  jest.advanceTimersByTime(90000);
  expect(companions('a')).toEqual(['h', 'b']);
  jest.advanceTimersByTime(1);
  expect(companions('a')).toEqual(['b']);
  hub.action(
    'b',
    { roomId: room.roomId, sessionId: b.sessionId, action: 'leave' },
    sources,
  );
  expect(companions('a')).toEqual(['b']);
  jest.advanceTimersByTime(90001);
  expect(companions('a')).toBeUndefined();
  join('c');
  hub.action(
    'a',
    { roomId: room.roomId, sessionId: a.sessionId, action: 'close' },
    sources,
  );
  jest.advanceTimersByTime(200000);
  expect(companions('a')).toEqual(['c']);
});

it('广场只列在线且已公开的可用房间，按人数和创建时间排序，踢出后隐藏', () => {
  const list = () => hub.list('viewer', sources).map((item) => item.code);
  const disconnect = connect();
  expect(list()).toEqual([]);
  host('settings', { listed: true, password: 'secret' });
  expect(hub.list('viewer', new Set())).toEqual([]);
  disconnect();
  expect(list()).toEqual([]);
  connect();
  const code = host('resetInvite').inviteCode;
  expect(hub.list('viewer', sources)).toEqual([
    {
      code,
      host: user('h'),
      title: '影片',
      year: '',
      cover: '',
      episode: { index: 0 },
      playing: true,
      memberCount: 1,
      hasPassword: true,
    },
  ]);
  expect(() => join('viewer', code)).toThrow('密码');
  jest.advanceTimersByTime(1);
  const other = hub.create(user('other'), playback, sources);
  hub.action('other', { ...other, action: 'settings', listed: true }, sources);
  hub.connect('other', other.roomId, other.sessionId, jest.fn());
  expect(list()).toEqual([other.snapshot.inviteCode, code]);
  connect('viewer', join('viewer', code, 'secret').sessionId);
  expect(list()).toEqual([code, other.snapshot.inviteCode]);
  host('kick', { memberId: 'viewer' });
  expect(list()).toEqual([other.snapshot.inviteCode]);
});
it.each([
  'http://example.com/a',
  'https://example.com/b',
  '/a',
  '/' + 'a'.repeat(2047),
])('合法封面 %#: 创建和播放更新保留', (cover) => {
  expect(
    hub.create(user('b'), { ...playback, cover }, sources).snapshot.playback
      .cover,
  ).toBe(cover);
  expect(
    host('playback', { playback: { ...playback, seq: 1, cover } }).playback
      ?.cover,
  ).toBe(cover);
});
it.each([
  42,
  '//bad',
  '/\\bad',
  'data:x',
  'javascript:x',
  'https://',
  '/' + 'a'.repeat(2048),
])('不合规封面 %# 降级为空', (cover) => {
  expect(
    host('playback', { playback: { ...playback, seq: 1, cover } }).playback
      ?.cover,
  ).toBe('');
});
const claim = (id = 'guest') =>
  hub.claimInvite(id, { title: '影 · 片', year: 'unknown' }, sources);
it('同作品邀请按当前锚点投影，领取不广播，免密入房', () => {
  const send = jest.fn();
  connect('h', room.sessionId, send);
  host('settings', { password: 'secret' });
  send.mockClear();
  expect(host('invite')).toEqual({ serverNow: 20000 });
  expect(hub.hasOpenInvite({ ...playback, year: '2026' })).toBe(false);
  expect(hub.hasOpenInvite({ ...playback, title: '其他' })).toBe(false);
  expect(claim()).toEqual({
    code: room.snapshot.inviteCode,
    host: user('h'),
    episode: { index: 0 },
    position: 17,
  });
  expect(send).not.toHaveBeenCalled();
  expect(join('guest').sessionId).toBeTruthy();
});
it.each(['resetInvite', 'settings'])('%s 收回未进房邀请', (action) => {
  host('settings', { password: 'secret' });
  host('invite');
  expect(claim()).toBeDefined();
  const result = host(action, { password: 'new' });
  expect(hub.hasOpenInvite(playback)).toBe(false);
  if (action === 'resetInvite') expect(() => join('guest')).toThrow('邀请');
  expect(() => join('guest', result.inviteCode)).toThrow('密码');
});
it('在房、被踢、无房主源权限及满员均不发邀请', () => {
  host('invite');
  hub.create(user('other'), playback, sources);
  expect(claim('other')).toBeUndefined();
  join('guest');
  host('kick', { memberId: 'guest' });
  expect(claim()).toBeUndefined();
  expect(hub.claimInvite('viewer', playback, new Set())).toBeUndefined();
  for (let i = 0; i < 7; i++) join(String(i));
  expect(claim('viewer')).toBeUndefined();
  host('kick', { memberId: '0' });
  expect(claim('viewer')).toBeDefined();
});
it('每分钟可发一轮，每人每轮一次，领取间隔一分钟，邀请三分钟失效', () => {
  connect();
  host('invite');
  jest.advanceTimersByTime(59999);
  expect(claim()).toBeDefined();
  expect(() => host('invite')).toThrow('刚邀请过，请 1 分钟后再试');
  jest.advanceTimersByTime(1);
  host('invite');
  expect(claim()).toBeUndefined();
  jest.advanceTimersByTime(59999);
  expect(claim()?.code).toBe(room.snapshot.inviteCode);
  jest.advanceTimersByTime(120000);
  expect(claim()).toBeUndefined();
  expect(claim('new')).toBeDefined();
  jest.advanceTimersByTime(1);
  expect(hub.hasOpenInvite(playback)).toBe(false);
});
it('接受后退出不受间隔限制', () => {
  connect();
  host('invite');
  jest.advanceTimersByTime(60000);
  expect(claim()).toBeDefined();
  const guest = join('guest');
  hub.action(
    'guest',
    { roomId: room.roomId, sessionId: guest.sessionId, action: 'leave' },
    sources,
  );
  host('invite');
  expect(claim()).toBeDefined();
});
it('主动移交仅限在线他人，撤下邀请并广播新房主，原房主保留成员身份', () => {
  const send = jest.fn();
  connect('h', room.sessionId, send);
  const guest = join('a');
  for (const memberId of ['h', 'a', 'missing'])
    expect(() => host('transferHost', { memberId })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  connect('a', guest.sessionId);
  host('settings', { password: 'secret' });
  host('invite');
  host('transferHost', { memberId: 'a' });
  expect(hub.hasOpenInvite(playback)).toBe(false);
  expect(send).toHaveBeenCalledWith(
    'message',
    expect.objectContaining({ text: '昵称a 成为房主' }),
  );
  expect(send).toHaveBeenCalledWith('members', {
    hostId: 'a',
    members: [
      expect.objectContaining({ id: 'h', isHost: false }),
      expect.objectContaining({ id: 'a', isHost: true }),
    ],
  });
  expect(host('sync')).not.toHaveProperty('password');
  expect(() => host('invite')).toThrow('仅房主');
  expect(
    hub.action(
      'a',
      { roomId: room.roomId, sessionId: guest.sessionId, action: 'sync' },
      sources,
    ).password,
  ).toBe('secret');
  expect(hub.stats('a', room.roomId)?.isHost).toBe(true);
});
it('间隔跨房间生效，进其他房间或自行建房不算接受', () => {
  connect();
  host('invite');
  expect(claim()?.host.id).toBe('h');
  const other = hub.create(user('other'), playback, sources);
  hub.connect('other', other.roomId, other.sessionId, jest.fn());
  hub.action('other', { ...other, action: 'invite' }, sources);
  expect(claim()).toBeUndefined();

  const joined = join('guest', other.snapshot.inviteCode);
  hub.action(
    'guest',
    { roomId: other.roomId, sessionId: joined.sessionId, action: 'leave' },
    sources,
  );
  const own = hub.create(user('guest'), playback, sources);
  hub.action('guest', { ...own, action: 'leave' }, sources);
  expect(claim()).toBeUndefined();
});
it('静默的房主不下发也不占用间隔', () => {
  host('invite');
  const muted = new Set(['h']);
  const work = { title: '影片', year: '' };
  expect(hub.claimInvite('guest', work, sources, muted)).toBeUndefined();
  const other = hub.create(user('other'), playback, sources);
  hub.action('other', { ...other, action: 'invite' }, sources);
  expect(hub.claimInvite('guest', work, sources, muted)?.host.id).toBe('other');
});
it('服务退出时通知房内成员、断开在看订阅，之后不再接受新房间与订阅', () => {
  const member = join('a');
  const sendHost = jest.fn();
  const sendMember = jest.fn();
  connect('h', room.sessionId, sendHost);
  expect(hub.activity()).toEqual({ rooms: 1, members: 1 });
  connect('a', member.sessionId, sendMember);
  expect(hub.activity()).toEqual({ rooms: 1, members: 2 });
  const params = new URLSearchParams({ title: '影片', source: 'a' });
  const watch = (close: () => void) =>
    hub.watch('w', 'w', params, sources, () => true, close);
  const close = jest.fn();
  watch(close);

  hub.shutdown();
  for (const send of [sendHost, sendMember])
    expect(send).toHaveBeenLastCalledWith('closed', { reason: 'restarting' });
  expect(close).toHaveBeenCalledTimes(1);
  expect(hub.activity()).toEqual({ rooms: 0, members: 0 });
  const restarting = expect.objectContaining({
    status: 503,
    code: 'RESTARTING',
  });
  expect(() => watch(close)).toThrow(restarting);
  expect(() => hub.create(user('b'), playback, sources)).toThrow(restarting);
});
