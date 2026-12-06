import { resolveVodMediaRequestPolicy } from '@/features/play/lib/vodSourcePlaybackPolicy';

type Policy = NonNullable<ReturnType<typeof resolveVodMediaRequestPolicy>>;
type Ticket = {
  grant: (release: () => void) => void;
  signal: AbortSignal;
  cancel: () => void;
};
type HostState = {
  blockedUntil: number;
  active: boolean;
  queue: Ticket[];
  timer: ReturnType<typeof setTimeout> | null;
};

// 页面级状态，换集、换路和重建播放器都保留主机阻断截止时间。
const hosts = new Map<string, HostState>();

function getState(policy: Policy): HostState {
  let state = hosts.get(policy.host);
  if (!state) {
    state = {
      blockedUntil: 0,
      active: false,
      queue: [],
      timer: null,
    };
    hosts.set(policy.host, state);
  }
  return state;
}

function pump(state: HostState) {
  if (state.timer !== null) clearTimeout(state.timer);
  state.timer = null;
  const now = Date.now();
  if (state.active || state.queue.length === 0) return;
  const retryAt = state.blockedUntil;
  if (retryAt > now) {
    state.timer = setTimeout(() => pump(state), retryAt - now);
    return;
  }
  const ticket = state.queue.shift()!;
  ticket.signal.removeEventListener('abort', ticket.cancel);
  if (ticket.signal.aborted) {
    pump(state);
    return;
  }
  state.active = true;
  let released = false;
  ticket.grant(() => {
    if (released) return;
    released = true;
    state.active = false;
    pump(state);
  });
}

export function queueVodMediaRequest(
  sourceKey: string,
  url: string,
  signal: AbortSignal,
  grant: (release: () => void) => void,
  onWaiting: () => void,
): void {
  if (signal.aborted) return;
  const policy = resolveVodMediaRequestPolicy(sourceKey, url);
  if (!policy) {
    grant(() => undefined);
    return;
  }
  const state = getState(policy);
  const ticket: Ticket = {
    grant,
    signal,
    cancel: () => {
      const index = state.queue.indexOf(ticket);
      if (index >= 0) state.queue.splice(index, 1);
      pump(state);
    },
  };
  signal.addEventListener('abort', ticket.cancel, { once: true });
  state.queue.push(ticket);
  pump(state);
  if (state.queue.includes(ticket)) onWaiting();
}

export function deferVodMediaRequests(
  sourceKey: string,
  url: string,
  delayMs: number,
): void {
  const policy = resolveVodMediaRequestPolicy(sourceKey, url);
  if (!policy) return;
  const state = getState(policy);
  state.blockedUntil = Math.max(state.blockedUntil, Date.now() + delayMs);
  pump(state);
}
