/** @jest-environment node */
type PresenceInput = Parameters<
  typeof import('./viewer-presence.server').updateViewerPresence
>[0];

let updateViewerPresence: typeof import('./viewer-presence.server').updateViewerPresence;

const report = (input: Partial<PresenceInput>) =>
  updateViewerPresence({
    username: 'alice',
    sessionId: 'session-a',
    title: '测试电影',
    year: '2026',
    watching: true,
    now: 0,
    ...input,
  });
const bob = { username: 'bob', sessionId: 'session-b' };

beforeEach(() => {
  Reflect.deleteProperty(globalThis, 'viewerPresence');
  jest.resetModules();
  ({ updateViewerPresence } =
    require('./viewer-presence.server') as typeof import('./viewer-presence.server'));
});

it('同作品按归一化标题与年份合计，不同作品互不影响', () => {
  expect(report({})).toBe(1);
  expect(report({ ...bob, title: '测试 · 电影' })).toBe(2);
  expect(
    report({ username: 'carol', sessionId: 'session-c', year: '2025' }),
  ).toBe(1);
});

it('同账号多设备算一人，停掉其中一台仍在看', () => {
  report({});
  expect(report({ sessionId: 'session-a2' })).toBe(1);
  expect(report({ watching: false })).toBeNull();
  expect(report(bob)).toBe(2);
});

it('停止立即移除，断线超时移除，持续上报则续期', () => {
  report({});
  report(bob);
  report({ watching: false });
  expect(report({ ...bob, now: 60_000 })).toBe(1);
  expect(report({ now: 200_000 })).toBe(2);
  expect(report({ now: 210_000 })).toBe(1);
});

it('同一页面换作品后，迟到的旧作品撤下不影响新登记', () => {
  report({ title: '旧作品' });
  report({ title: '新作品' });
  expect(report({ title: '旧作品', watching: false })).toBeNull();
  expect(report({ ...bob, title: '新作品' })).toBe(2);
});

it('标题归一化后为空时不计数', () => {
  expect(report({ title: '···' })).toBeNull();
});

it('单账号会话数有上限，淘汰最久未上报的', () => {
  report({ title: '最旧' });
  for (let i = 0; i < 5; i += 1) {
    report({ sessionId: `session-${i}`, title: `作品${i}` });
  }
  expect(report({ ...bob, title: '最旧' })).toBe(1);
  expect(report({ ...bob, title: '作品4' })).toBe(2);
});

it('不同路由共享记录，切换作品、离开和过期通知原作品，退订清理定时器', () => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(0);
  try {
    report({});
    jest.resetModules();
    const { subscribeViewers, viewerWorkKey } =
      require('./viewer-presence.server') as typeof import('./viewer-presence.server');
    const listener = jest.fn();
    const unsubscribe = subscribeViewers(
      viewerWorkKey({ title: '测试 · 电影', year: '2026' }),
      listener,
    );
    expect(listener).toHaveBeenLastCalledWith(new Set(['alice']));
    report(bob);
    expect(listener).toHaveBeenLastCalledWith(new Set(['alice', 'bob']));
    report({ ...bob, title: '另一部' });
    expect(listener).toHaveBeenLastCalledWith(new Set(['alice']));
    report({ watching: false });
    expect(listener).toHaveBeenLastCalledWith(new Set());
    report({});
    jest.advanceTimersByTime(149999);
    expect(listener).toHaveBeenLastCalledWith(new Set(['alice']));
    jest.advanceTimersByTime(1);
    expect(listener).toHaveBeenLastCalledWith(new Set());
    report({ now: Date.now() });
    unsubscribe();
    expect(jest.getTimerCount()).toBe(0);
    listener.mockClear();
    report({ ...bob, now: Date.now() });
    expect(listener).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});
