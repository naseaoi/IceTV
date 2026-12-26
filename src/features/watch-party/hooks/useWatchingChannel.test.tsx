import { act, renderHook } from '@testing-library/react';

import type { PartyInviteOffer } from '@/features/watch-party/types';

import { useWatchingChannel } from './useWatchingChannel';

let mockWatchPartyEnabled = true;
jest.mock('@/components/RuntimeConfigProvider', () => ({
  useRuntimeConfig: () => ({ ENABLE_WATCH_PARTY: mockWatchPartyEnabled }),
}));

class FakeEventSource extends EventTarget {
  static CLOSED = 2;
  static all: FakeEventSource[] = [];
  static get latest() {
    return FakeEventSource.all[FakeEventSource.all.length - 1];
  }
  readyState = 1;
  closed = false;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    super();
    FakeEventSource.all.push(this);
  }
  close() {
    this.readyState = 2;
    this.closed = true;
  }
  emit(name: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
  }
  fail(readyState: number) {
    this.readyState = readyState;
    this.onerror?.();
  }
}

const originalEventSource = globalThis.EventSource;
let visibilityState: DocumentVisibilityState = 'visible';

function setVisibility(state: DocumentVisibilityState) {
  visibilityState = state;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

const OFFER: PartyInviteOffer = {
  code: 'K7M2P9QX',
  host: { id: 'host-1', nickname: '小冰', avatar: null },
  episode: { index: 1 },
  position: 120,
};

beforeEach(() => {
  jest.useFakeTimers();
  mockWatchPartyEnabled = true;
  visibilityState = 'visible';
  jest
    .spyOn(document, 'visibilityState', 'get')
    .mockImplementation(() => visibilityState);
  FakeEventSource.all = [];
  (globalThis as unknown as { EventSource: unknown }).EventSource =
    FakeEventSource;
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  (globalThis as unknown as { EventSource: unknown }).EventSource =
    originalEventSource;
});

it('仅在观影室开启、详情已加载、标题与源非空且页面可见时连接', () => {
  const onViewers = jest.fn();
  const onInvite = jest.fn();
  const base = {
    enabled: true,
    title: '测试剧',
    year: '2026',
    source: 'giri',
    accept: true,
    mutedHosts: [] as string[],
    onViewers,
    onInvite,
  };

  mockWatchPartyEnabled = false;
  const disabled = renderHook((props) => useWatchingChannel(props), {
    initialProps: base,
  });
  expect(FakeEventSource.all).toHaveLength(0);
  disabled.unmount();

  mockWatchPartyEnabled = true;
  const notReady = renderHook((props) => useWatchingChannel(props), {
    initialProps: { ...base, enabled: false },
  });
  expect(FakeEventSource.all).toHaveLength(0);
  notReady.rerender({ ...base, title: '  ' });
  expect(FakeEventSource.all).toHaveLength(0);
  notReady.rerender({ ...base, source: '' });
  expect(FakeEventSource.all).toHaveLength(0);

  visibilityState = 'hidden';
  notReady.rerender(base);
  expect(FakeEventSource.all).toHaveLength(0);

  setVisibility('visible');
  expect(FakeEventSource.all).toHaveLength(1);
  expect(FakeEventSource.latest.url).toBe(
    '/api/watch-party/watching?title=%E6%B5%8B%E8%AF%95%E5%89%A7&year=2026&source=giri&accept=1',
  );
  notReady.unmount();
});

it('分发 viewers 与 invite 事件，并在隐藏时关闭、恢复可见时重连', () => {
  const onViewers = jest.fn();
  const onInvite = jest.fn();
  const hook = renderHook((props) => useWatchingChannel(props), {
    initialProps: {
      enabled: true,
      title: '测试剧',
      year: '2026',
      source: 'giri',
      accept: true,
      mutedHosts: ['h1', 'h2'],
      onViewers,
      onInvite,
    },
  });

  const first = FakeEventSource.latest;
  expect(first.url).toBe(
    '/api/watch-party/watching?title=%E6%B5%8B%E8%AF%95%E5%89%A7&year=2026&source=giri&accept=1&muted=h1&muted=h2',
  );

  act(() => {
    first.emit('viewers', { viewerCount: 4 });
    first.emit('invite', OFFER);
  });
  expect(onViewers).toHaveBeenCalledWith(4);
  expect(onInvite).toHaveBeenCalledWith(OFFER);

  setVisibility('hidden');
  expect(first.closed).toBe(true);
  expect(FakeEventSource.all).toHaveLength(1);

  setVisibility('visible');
  expect(FakeEventSource.all).toHaveLength(2);
  expect(FakeEventSource.latest.closed).toBe(false);

  hook.unmount();
  expect(FakeEventSource.latest.closed).toBe(true);
});

it('作品、源、接收偏好或静默名单变化时关闭旧连接并重连', () => {
  const base = {
    enabled: true,
    title: '作品 A',
    year: '2025',
    source: 'src-a',
    accept: true,
    mutedHosts: [] as string[],
    onViewers: jest.fn(),
    onInvite: jest.fn(),
  };
  const hook = renderHook((props) => useWatchingChannel(props), {
    initialProps: base,
  });
  expect(FakeEventSource.all).toHaveLength(1);

  hook.rerender({ ...base, title: '作品 B' });
  expect(FakeEventSource.all[0].closed).toBe(true);
  expect(FakeEventSource.all).toHaveLength(2);

  hook.rerender({ ...base, title: '作品 B', source: 'src-b' });
  expect(FakeEventSource.all[1].closed).toBe(true);
  expect(FakeEventSource.all).toHaveLength(3);

  hook.rerender({
    ...base,
    title: '作品 B',
    source: 'src-b',
    mutedHosts: ['pushy'],
  });
  expect(FakeEventSource.all[2].closed).toBe(true);
  expect(FakeEventSource.all).toHaveLength(4);
  expect(FakeEventSource.latest.url).toContain('muted=pushy');

  hook.rerender({
    ...base,
    title: '作品 B',
    source: 'src-b',
    accept: false,
    mutedHosts: ['pushy'],
  });
  expect(FakeEventSource.all[3].closed).toBe(true);
  expect(FakeEventSource.all).toHaveLength(5);
  expect(FakeEventSource.latest.url).not.toContain('accept=');
  expect(FakeEventSource.latest.url).not.toContain('muted=');

  hook.unmount();
});

it('普通断线交由浏览器重连；CLOSED 按 10/30/60 秒退避并在收到事件后重置，卸载时清理', () => {
  const hook = renderHook(() =>
    useWatchingChannel({
      enabled: true,
      title: '测试剧',
      year: '2026',
      source: 'giri',
      accept: true,
      mutedHosts: [],
      onViewers: jest.fn(),
      onInvite: jest.fn(),
    }),
  );

  // 普通断线（CONNECTING = 0）不重建 EventSource
  act(() => FakeEventSource.latest.fail(0));
  act(() => jest.advanceTimersByTime(60_000));
  expect(FakeEventSource.all).toHaveLength(1);

  // 第 1 次 CLOSED -> 10 秒后重连
  act(() => FakeEventSource.latest.fail(FakeEventSource.CLOSED));
  act(() => jest.advanceTimersByTime(9_999));
  expect(FakeEventSource.all).toHaveLength(1);
  act(() => jest.advanceTimersByTime(1));
  expect(FakeEventSource.all).toHaveLength(2);

  // 第 2 次 CLOSED -> 30 秒后重连
  act(() => FakeEventSource.latest.fail(FakeEventSource.CLOSED));
  act(() => jest.advanceTimersByTime(29_999));
  expect(FakeEventSource.all).toHaveLength(2);
  act(() => jest.advanceTimersByTime(1));
  expect(FakeEventSource.all).toHaveLength(3);

  // 第 3 次 CLOSED -> 60 秒后重连
  act(() => FakeEventSource.latest.fail(FakeEventSource.CLOSED));
  act(() => jest.advanceTimersByTime(59_999));
  expect(FakeEventSource.all).toHaveLength(3);
  act(() => jest.advanceTimersByTime(1));
  expect(FakeEventSource.all).toHaveLength(4);

  // 收到事件后退避重置回 10 秒
  act(() => FakeEventSource.latest.emit('viewers', { viewerCount: 2 }));
  act(() => FakeEventSource.latest.fail(FakeEventSource.CLOSED));
  act(() => jest.advanceTimersByTime(10_000));
  expect(FakeEventSource.all).toHaveLength(5);

  // 卸载取消待执行的退避定时器
  act(() => FakeEventSource.latest.fail(FakeEventSource.CLOSED));
  hook.unmount();
  act(() => jest.advanceTimersByTime(60_000));
  expect(FakeEventSource.all).toHaveLength(5);
});
