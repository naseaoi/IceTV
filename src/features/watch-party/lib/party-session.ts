import { ServerClock } from '@/features/watch-party/lib/party-sync';
import {
  type PartyAction,
  type PartyActionResult,
  type PartyClosedReason,
  type PartyCreateResult,
  type PartyEvents,
  type PartyJoinResult,
  type PartyMember,
  type PartyMessage,
  type PartyPlayback,
  type PartyPlaybackInput,
  type PartySnapshot,
  PARTY_MESSAGE_LIMIT,
} from '@/features/watch-party/types';
import { withAbortableTimeout } from '@/lib/concurrency';
import { DisplayableError } from '@/lib/user-facing-error';

// 服务端每 20 秒发一次 ping，连续错过两次视为连接已断但浏览器未察觉
const STREAM_SILENCE_MS = 45_000;
const WATCHDOG_INTERVAL_MS = 30_000;
const REJOIN_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 15_000];
const LEAVE_DELAYS_MS = [1_000, 3_000, 10_000];
const ENTRY_TIMEOUT_MS = 15_000;
const SYNC_TIMEOUT_MS = 8_000;
const CLOCK_SAMPLE_COUNT = 3;

export type PartyState = {
  status: 'idle' | 'joining' | 'joined';
  connected: boolean;
  roomId: string;
  code: string;
  listed: boolean;
  hasPassword: boolean;
  // 仅房主持有
  password: string | null;
  selfId: string;
  hostId: string;
  members: PartyMember[];
  messages: PartyMessage[];
  playback: PartyPlayback | null;
  // 被动离开房间的原因，下次进房时清空
  closedReason: PartyClosedReason | null;
};

const IDLE_STATE: PartyState = {
  status: 'idle',
  connected: false,
  roomId: '',
  code: '',
  listed: false,
  hasPassword: false,
  password: null,
  selfId: '',
  hostId: '',
  members: [],
  messages: [],
  playback: null,
  closedReason: null,
};

export class PartyError extends DisplayableError {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function post<T>(
  path: string,
  body: unknown,
  options: {
    signal?: AbortSignal;
    keepalive?: boolean;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const { signal, keepalive, timeoutMs } = options;
  const request = async (requestSignal?: AbortSignal) => {
    const response = await fetch(`/api/watch-party${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive,
      signal: requestSignal,
    });
    const data = await response.json().catch(() => null);
    return { response, data };
  };
  let result;
  try {
    result = timeoutMs
      ? await withAbortableTimeout(request, timeoutMs, '观影室请求超时', signal)
      : await request(signal);
  } catch {
    throw new PartyError('网络连接失败，请稍后重试', 'NETWORK', 0);
  }
  const { response, data } = result;
  if (!response.ok) {
    throw new PartyError(
      typeof data?.error === 'string' ? data.error : '操作失败，请稍后重试',
      typeof data?.code === 'string' ? data.code : '',
      response.status,
    );
  }
  return data as T;
}

// 重试只使用退出时的凭据，不读取随后加入的会话。
async function leaveRoom(roomId: string, sessionId: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await post(
        '/action',
        { roomId, sessionId, action: 'leave' },
        { keepalive: true },
      );
      return;
    } catch (error) {
      const delay = LEAVE_DELAYS_MS[attempt];
      if (
        delay === undefined ||
        !(error instanceof PartyError) ||
        (error.status !== 0 && error.status < 500)
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** 一次观影室会话：接口、事件流、重连与服务端时钟。与播放器无关。 */
export class PartySession {
  readonly clock = new ServerClock();
  private state = IDLE_STATE;
  private listeners = new Set<() => void>();
  private stream: EventSource | null = null;
  private sessionId = '';
  // 掉线过久被移出房间后重新加入时使用
  private joinPassword: string | undefined;
  private seq = 0;
  private generation = 0;
  private lastEventAt = 0;
  private rejoinAttempts = 0;
  private rejoining: 'join' | 'stream' | null = null;
  private rejoinTimer: ReturnType<typeof setTimeout> | null = null;
  private entry = new AbortController();
  private watchdog: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly onClosed: (reason: PartyClosedReason) => void) {}

  getState = (): PartyState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  isHost(): boolean {
    return (
      this.state.status === 'joined' && this.state.selfId === this.state.hostId
    );
  }

  async create(playback: Omit<PartyPlaybackInput, 'seq'>): Promise<void> {
    const generation = this.restart('joining');
    try {
      const sentAt = Date.now();
      const result = await post<PartyCreateResult>(
        '',
        { playback: { ...playback, seq: 0 } },
        { signal: this.entry.signal, timeoutMs: ENTRY_TIMEOUT_MS },
      );
      if (generation !== this.generation) return;
      this.enter(result, sentAt);
    } catch (error) {
      if (generation !== this.generation) return;
      this.dispose();
      throw error;
    }
  }

  async join(code: string, password?: string): Promise<void> {
    const generation = this.restart('joining');
    this.joinPassword = password;
    try {
      const sentAt = Date.now();
      const result = await post<PartyJoinResult>(
        '/join',
        { code, password },
        { signal: this.entry.signal, timeoutMs: ENTRY_TIMEOUT_MS },
      );
      if (generation !== this.generation) return;
      this.enter(result, sentAt);
    } catch (error) {
      if (generation !== this.generation) return;
      this.dispose();
      throw error;
    }
  }

  async send(action: PartyAction): Promise<PartyActionResult> {
    const { roomId } = this.state;
    if (!roomId) throw new PartyError('你已不在观影室中', 'NOT_IN_PARTY', 0);
    const { generation, sessionId } = this;
    const sentAt = Date.now();
    const result = await post<PartyActionResult>(
      '/action',
      { roomId, sessionId: this.sessionId, ...action },
      // 离开常伴随页面关闭，其余请求不必在页面消失后继续
      action.action === 'playback' || action.action === 'sync'
        ? { signal: this.entry.signal, timeoutMs: SYNC_TIMEOUT_MS }
        : { keepalive: action.action === 'leave' },
    );
    if (generation === this.generation && sessionId === this.sessionId) {
      this.clock.sample(sentAt, Date.now(), result.serverNow);
      if (this.isHost()) {
        if (result.password !== undefined)
          this.update({ password: result.password });
        // 重置后随即复制链接，不能等事件流送达新码
        if (result.inviteCode) this.update({ code: result.inviteCode });
      }
      // sync 用于切回前台时立即对齐，比等下一条推送快
      if (result.playback) this.applyPlayback(result.playback);
    }
    return result;
  }

  publish(playback: Omit<PartyPlaybackInput, 'seq'>): Promise<unknown> {
    this.seq += 1;
    return this.send({
      action: 'playback',
      playback: { ...playback, seq: this.seq },
    });
  }

  leave(): void {
    if (this.state.status === 'joined') {
      void leaveRoom(this.state.roomId, this.sessionId);
    }
    this.dispose();
  }

  dispose(closedReason: PartyClosedReason | null = null): void {
    this.generation += 1;
    this.closeStream();
    this.entry.abort();
    this.entry = new AbortController();
    this.stopRejoin();
    this.joinPassword = undefined;
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    this.setState({ ...IDLE_STATE, closedReason });
  }

  // 切回前台时旧时钟样本可能跨过休眠，重采后立即对齐
  resync(): void {
    if (this.state.status !== 'joined') return;
    this.clock.invalidate();
    this.sampleClock();
  }

  private restart(status: 'joining'): number {
    this.dispose();
    this.clock.invalidate();
    this.seq = 0;
    this.rejoinAttempts = 0;
    this.setState({ ...IDLE_STATE, status });
    return this.generation;
  }

  private enter(result: PartyJoinResult, sentAt: number): void {
    this.stopRejoin();
    this.sessionId = result.sessionId;
    this.seq = 0;
    this.clock.sample(sentAt, Date.now(), result.snapshot.serverNow);
    this.update({
      status: 'joined',
      roomId: result.snapshot.roomId,
      code: result.snapshot.inviteCode,
      password: result.password ?? null,
    });
    this.applySnapshot(result.snapshot);
    this.openStream();
    this.sampleClock();
    this.watchdog ??= setInterval(() => {
      if (this.rejoining) return;
      if (Date.now() - this.lastEventAt > STREAM_SILENCE_MS) this.openStream();
      else if (this.state.connected) this.sampleClock(1);
    }, WATCHDOG_INTERVAL_MS);
  }

  private sampleClock(count = CLOCK_SAMPLE_COUNT): void {
    const { generation, sessionId } = this;
    void this.send({ action: 'sync' })
      .then(() => {
        if (
          count > 1 &&
          generation === this.generation &&
          sessionId === this.sessionId
        )
          this.sampleClock(count - 1);
      })
      .catch((error: unknown) => {
        // 休眠期间会话可能已被服务端回收，此时事件流未必及时报错
        if (generation === this.generation && sessionId === this.sessionId)
          this.handleSessionLost(error);
      });
  }

  // 返回 false 表示不是会话失效
  private handleSessionLost(error: unknown): boolean {
    if (!(error instanceof PartyError)) return false;
    if (error.code === 'NOT_MEMBER') this.rejoin(this.generation);
    // 会话已被本账号的其他页面接管，重新加入会反过来把对方顶下线
    else if (error.code === 'SESSION_REPLACED') this.close('replaced');
    else if (error.code === 'PARTY_DISABLED') this.close('disabled');
    else if (error.status === 401) this.close('unauthorized');
    else return false;
    return true;
  }

  // 事件流被拒时浏览器不提供原因，先用接口确认会话状态再决定是否重新加入
  private recoverStream(stream: EventSource): void {
    this.send({ action: 'sync' }).then(
      () => {
        if (this.stream === stream) this.rejoin(this.generation, 'stream');
      },
      (error: unknown) => {
        if (this.stream === stream && !this.handleSessionLost(error))
          this.rejoin(this.generation, 'stream');
      },
    );
  }

  private openStream(): void {
    const { roomId } = this.state;
    if (!roomId) return;
    this.closeStream();
    this.lastEventAt = Date.now();
    const stream = new EventSource(
      `/api/watch-party/events?${new URLSearchParams({
        room: roomId,
        session: this.sessionId,
      })}`,
    );
    this.stream = stream;
    const on = <K extends keyof PartyEvents>(
      name: K,
      handler: (data: PartyEvents[K]) => void,
    ) => {
      stream.addEventListener(name, (event) => {
        if (this.stream !== stream) return;
        this.lastEventAt = Date.now();
        handler(JSON.parse((event as MessageEvent<string>).data));
      });
    };
    on('snapshot', (snapshot) => {
      this.rejoinAttempts = 0;
      const wasHost = this.isHost();
      this.applySnapshot(snapshot);
      this.update({ connected: true });
      if (!wasHost && this.isHost()) this.sampleClock(1);
    });
    on('members', ({ members, hostId }) => {
      const wasHost = this.isHost();
      this.update({ members, hostId });
      // 密码只通过房主的接口响应取得。
      if (!wasHost && this.isHost()) this.sampleClock(1);
    });
    on('playback', (playback) => this.applyPlayback(playback));
    on('settings', ({ inviteCode, listed, hasPassword }) =>
      this.update({ code: inviteCode, listed, hasPassword }),
    );
    on('message', (message) => this.appendMessage(message));
    on('ping', () => undefined);
    on('closed', ({ reason }) => this.close(reason));
    stream.onerror = () => {
      if (this.stream !== stream) return;
      this.update({ connected: false });
      // 普通断线由浏览器自动重连；CLOSED 说明服务端拒绝了连接
      if (stream.readyState === EventSource.CLOSED) this.recoverStream(stream);
    };
  }

  private close(reason: PartyClosedReason): void {
    this.dispose(reason);
    this.onClosed(reason);
  }

  private stopRejoin(): void {
    if (this.rejoinTimer) clearTimeout(this.rejoinTimer);
    this.rejoinTimer = null;
    this.rejoining = null;
  }

  // 同一时刻只允许一次重新加入：后到的加入会顶掉先建立的会话，把自己踢下线
  private rejoin(generation: number, mode: 'join' | 'stream' = 'join'): void {
    if (this.rejoining) {
      // 等待重开期间，前台复验可能发现会话已过期。
      if (mode === 'join') this.rejoining = 'join';
      return;
    }
    this.rejoining = mode;
    this.closeStream();
    this.update({ connected: false });
    const delay =
      REJOIN_DELAYS_MS[
        Math.min(this.rejoinAttempts, REJOIN_DELAYS_MS.length - 1)
      ];
    this.rejoinAttempts += 1;
    this.rejoinTimer = setTimeout(async () => {
      this.rejoinTimer = null;
      const { code } = this.state;
      if (generation !== this.generation || !code) return;
      if (this.rejoining === 'stream') {
        this.rejoining = null;
        this.openStream();
        return;
      }
      try {
        const sentAt = Date.now();
        const result = await post<PartyJoinResult>(
          '/join',
          { code, password: this.joinPassword },
          { signal: this.entry.signal, timeoutMs: ENTRY_TIMEOUT_MS },
        );
        if (generation === this.generation) this.enter(result, sentAt);
      } catch (error) {
        if (generation !== this.generation) return;
        const status = error instanceof PartyError ? error.status : 0;
        if (status === 0 || status === 429 || status >= 500) {
          this.rejoining = null;
          this.rejoin(generation);
          return;
        }
        this.close(status === 401 ? 'unauthorized' : 'ended');
      }
    }, delay);
  }

  private closeStream(): void {
    this.stream?.close();
    this.stream = null;
  }

  private applySnapshot(snapshot: PartySnapshot): void {
    const { selfId, hostId, members, messages, listed, hasPassword } = snapshot;
    this.update({
      selfId,
      hostId,
      members,
      messages,
      listed,
      hasPassword,
      code: snapshot.inviteCode,
    });
    this.applyPlayback(snapshot.playback);
  }

  private applyPlayback(playback: PartyPlayback): void {
    const current = this.state.playback;
    if (current && playback.revision <= current.revision) return;
    this.update({ playback });
  }

  private appendMessage(message: PartyMessage): void {
    const { messages } = this.state;
    if (messages.some((item) => item.id === message.id)) return;
    this.update({
      messages: [...messages, message].slice(-PARTY_MESSAGE_LIMIT),
    });
  }

  private update(patch: Partial<PartyState>): void {
    const next = { ...this.state, ...patch };
    if (next.selfId !== next.hostId) {
      if (this.isHost()) this.joinPassword = undefined;
      next.password = null;
    }
    this.setState(next);
  }

  private setState(state: PartyState): void {
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }
}
