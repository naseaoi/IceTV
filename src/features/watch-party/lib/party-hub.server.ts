import 'server-only';

import { randomBytes, timingSafeEqual } from 'crypto';

import {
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
  PARTY_MEMBER_LIMIT,
  PARTY_MESSAGE_LENGTH,
  PARTY_MESSAGE_LIMIT,
} from '@/features/watch-party/types';
import { FixedWindowRateLimiter } from '@/lib/fixed-window-rate-limit';

type Identity = Pick<PartyMember, 'id' | 'nickname' | 'avatar'>;
type Send = <K extends keyof PartyEvents>(
  event: K,
  data: PartyEvents[K],
) => void;
type Session = {
  user: Identity;
  sessionId: string;
  seq: number;
  send?: Send;
  timeout?: NodeJS.Timeout;
};
type Room = {
  id: string;
  inviteCode: string;
  hostId: string;
  sessions: Map<string, Session>;
  kicked: Set<string>;
  playback: PartyPlayback;
  messages: PartyMessage[];
  messageId: number;
  expiry: NodeJS.Timeout;
};

export class PartyError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PartyError';
  }
}
export function invalid(): never {
  throw new PartyError(400, 'INVALID_REQUEST', '观影室请求参数有误');
}
function limited(): never {
  throw new PartyError(429, 'RATE_LIMITED', '操作过于频繁，请稍后再试');
}
export function partyObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number, empty = false) {
  if (typeof value !== 'string') invalid();
  const result = value.trim();
  if (
    (!result && !empty) ||
    result.length > max * 2 ||
    Array.from(result).length > max
  )
    invalid();
  return result;
}
function numeric(
  value: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  integer = true,
) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (integer && !Number.isSafeInteger(value))
  )
    invalid();
  return value;
}
function parsePlayback(value: unknown): PartyPlaybackInput {
  const p = partyObject(value);
  const episode = partyObject(p.episode);
  if (typeof p.playing !== 'boolean' || typeof p.blockAd !== 'boolean')
    invalid();
  return {
    source: text(p.source, 128),
    videoId: text(p.videoId, 512),
    title: text(p.title, 300),
    year: text(p.year, 32, true),
    episode: {
      index: numeric(episode.index, 0, 1_000_000),
      groupLabel:
        episode.groupLabel === undefined
          ? undefined
          : text(episode.groupLabel, 128, true),
      groupIndex:
        episode.groupIndex === undefined
          ? undefined
          : numeric(episode.groupIndex, 0, 1_000_000),
      groupTotal:
        episode.groupTotal === undefined
          ? undefined
          : numeric(episode.groupTotal, 1, 1_000_000),
    },
    position: numeric(p.position, 0, 604800, false),
    playing: p.playing,
    rate: numeric(p.rate, 0.1, 4, false),
    blockAd: p.blockAd,
    sampledAt: numeric(p.sampledAt, 0, Number.MAX_SAFE_INTEGER, false),
    seq: numeric(p.seq),
  };
}
function anchor(
  { sampledAt, seq: _seq, ...input }: PartyPlaybackInput,
  now: number,
  revision: number,
): PartyPlayback {
  return {
    ...input,
    serverAt: Math.max(now - 5000, Math.min(sampledAt, now)),
    revision,
  };
}
function checkSource(sources: ReadonlySet<string>, source: string) {
  if (!sources.has(source))
    throw new PartyError(403, 'NO_SOURCE_ACCESS', '没有该源的访问权限');
}
function matches(code: unknown, expected: string) {
  if (typeof code !== 'string' || code.length !== expected.length) return false;
  const bytes = Buffer.from(code);
  return (
    bytes.length === Buffer.byteLength(expected) &&
    timingSafeEqual(bytes, Buffer.from(expected))
  );
}
function later(ms: number, fn: () => void) {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return timer;
}

export class PartyHub {
  private rooms = new Map<string, Room>();
  private failedJoins = new FixedWindowRateLimiter(10, 60_000);
  private chats = new FixedWindowRateLimiter(5, 5000);
  constructor(
    private now = () => Date.now(),
    private token = () => randomBytes(24).toString('base64url'),
  ) {}

  create(
    user: Identity,
    value: unknown,
    sources: ReadonlySet<string>,
  ): PartyCreateResult {
    const input = parsePlayback(value);
    checkSource(sources, input.source);
    for (const room of this.rooms.values())
      if (room.hostId === user.id) this.end(room);
    if (this.rooms.size >= 200)
      throw new PartyError(409, 'ROOM_LIMIT', '观影室数量已达上限');
    const room: Room = {
      id: this.token(),
      inviteCode: this.token(),
      hostId: user.id,
      sessions: new Map(),
      kicked: new Set(),
      playback: anchor(input, this.now(), 1),
      messages: [],
      messageId: 0,
      expiry: later(12 * 3600_000, () => this.end(room)),
    };
    this.rooms.set(room.id, room);
    return {
      ...this.admit(room, user, input.seq),
      roomId: room.id,
      inviteCode: room.inviteCode,
    };
  }

  join(
    user: Identity,
    roomId: unknown,
    code: unknown,
    sources: ReadonlySet<string>,
  ): PartyJoinResult {
    const room =
      typeof roomId === 'string' ? this.rooms.get(roomId) : undefined;
    if (
      !room ||
      room.kicked.has(user.id) ||
      (!room.sessions.has(user.id) && !matches(code, room.inviteCode))
    ) {
      if (!this.failedJoins.check(user.id, this.now()).allowed) limited();
      throw new PartyError(404, 'INVALID_INVITE', '观影室不存在或邀请已失效');
    }
    checkSource(sources, room.playback.source);
    if (!room.sessions.has(user.id) && room.sessions.size >= PARTY_MEMBER_LIMIT)
      throw new PartyError(409, 'ROOM_FULL', '观影室已满');
    return this.admit(room, user, -1);
  }

  private admit(room: Room, user: Identity, seq: number): PartyJoinResult {
    const old = room.sessions.get(user.id);
    const session: Session = { user, sessionId: this.token(), seq };
    // 覆盖同一键保留首次加入顺序，旧连接的清理不能影响新会话。
    room.sessions.set(user.id, session);
    if (old) this.stop(old, 'replaced');
    else this.message(room, user, 'system', `${user.nickname} 加入了观影室`);
    session.timeout = later(30_000, () => this.remove(room, session));
    this.members(room);
    return {
      sessionId: session.sessionId,
      snapshot: this.snapshot(room, user.id),
      ...(room.hostId === user.id ? { inviteCode: room.inviteCode } : {}),
    };
  }

  private lookup(id: string, roomId: unknown, sessionId: unknown) {
    const room =
      typeof roomId === 'string' ? this.rooms.get(roomId) : undefined;
    const session = room?.sessions.get(id);
    if (!room || !session)
      throw new PartyError(403, 'NOT_MEMBER', '已不在该观影室');
    if (!matches(sessionId, session.sessionId))
      throw new PartyError(
        409,
        'SESSION_REPLACED',
        '观影室会话已失效，请重新加入',
      );
    return { room, session };
  }

  action(
    id: string,
    body: Record<string, unknown>,
    sources: ReadonlySet<string>,
  ): PartyActionResult {
    const { room, session } = this.lookup(id, body.roomId, body.sessionId);
    const serverNow = this.now();
    switch (body.action) {
      case 'sync':
        return {
          serverNow,
          playback: room.playback,
          ...(id === room.hostId ? { inviteCode: room.inviteCode } : {}),
        };
      case 'leave':
        this.remove(room, session);
        return { serverNow };
      case 'message': {
        const content = text(body.text, PARTY_MESSAGE_LENGTH);
        if (!this.chats.check(id, serverNow).allowed) limited();
        this.message(room, session.user, 'chat', content);
        return { serverNow };
      }
    }
    if (id !== room.hostId)
      throw new PartyError(403, 'HOST_ONLY', '仅房主可执行此操作');
    switch (body.action) {
      case 'playback': {
        const input = parsePlayback(body.playback);
        if (input.seq > session.seq) {
          checkSource(sources, input.source);
          session.seq = input.seq;
          room.playback = anchor(input, serverNow, room.playback.revision + 1);
          this.broadcast(room, 'playback', room.playback);
        }
        return { serverNow, playback: room.playback };
      }
      case 'resetInvite':
        room.inviteCode = this.token();
        return { serverNow, inviteCode: room.inviteCode };
      case 'close':
        this.end(room);
        return { serverNow };
      case 'kick': {
        const target = room.sessions.get(text(body.memberId, 128));
        if (!target || target === session) invalid();
        room.kicked.add(target.user.id);
        this.remove(room, target, 'kicked');
        return { serverNow };
      }
      default:
        invalid();
    }
  }

  connect(id: string, roomId: unknown, sessionId: unknown, send: Send) {
    const { room, session } = this.lookup(id, roomId, sessionId);
    this.stop(session, 'replaced');
    session.send = send;
    send('snapshot', this.snapshot(room, id));
    this.members(room, session);
    return (reason?: 'unauthorized' | 'disabled') => {
      if (session.send !== send) return;
      if (reason === 'disabled') this.disable();
      else if (reason) this.remove(room, session, reason);
      else {
        session.send = undefined;
        session.timeout = later(room.hostId === id ? 120_000 : 30_000, () =>
          this.remove(room, session),
        );
        this.members(room);
      }
    };
  }

  disable() {
    for (const room of this.rooms.values()) this.end(room, 'disabled');
  }
  private stop(session: Session, reason: PartyClosedReason) {
    clearTimeout(session.timeout);
    const send = session.send;
    session.send = undefined;
    send?.('closed', { reason });
  }
  private end(room: Room, reason: PartyClosedReason = 'ended') {
    clearTimeout(room.expiry);
    this.rooms.delete(room.id);
    for (const session of room.sessions.values()) this.stop(session, reason);
    room.sessions.clear();
  }
  private remove(
    room: Room,
    session: Session,
    reason: PartyClosedReason = 'ended',
  ) {
    const { user } = session;
    if (room.sessions.get(user.id) !== session) return;
    room.sessions.delete(user.id);
    this.stop(session, reason);
    this.message(
      room,
      user,
      'system',
      `${user.nickname} ${reason === 'kicked' ? '被移出' : '离开了'}观影室`,
    );
    if (room.hostId === user.id) {
      const next = Array.from(room.sessions.values()).find((s) => s.send);
      if (!next) return this.end(room);
      room.hostId = next.user.id;
      this.message(room, next.user, 'system', `${next.user.nickname} 成为房主`);
    }
    this.members(room);
  }
  private roster(room: Room) {
    return {
      hostId: room.hostId,
      members: Array.from(room.sessions.values(), ({ user, send }) => ({
        id: user.id,
        nickname: user.nickname,
        avatar: user.avatar,
        isHost: user.id === room.hostId,
        online: !!send,
      })),
    };
  }
  private snapshot(room: Room, selfId: string): PartySnapshot {
    return {
      roomId: room.id,
      selfId,
      ...this.roster(room),
      messages: room.messages.slice(),
      playback: room.playback,
      serverNow: this.now(),
    };
  }
  private members(room: Room, except?: Session) {
    this.broadcast(room, 'members', this.roster(room), except);
  }
  private message(
    room: Room,
    user: Identity,
    kind: PartyMessage['kind'],
    text: string,
  ) {
    const message = {
      id: ++room.messageId,
      at: this.now(),
      authorId: user.id,
      nickname: user.nickname,
      kind,
      text,
    };
    room.messages.push(message);
    if (room.messages.length > PARTY_MESSAGE_LIMIT) room.messages.shift();
    this.broadcast(room, 'message', message);
  }
  private broadcast<K extends keyof PartyEvents>(
    room: Room,
    event: K,
    data: PartyEvents[K],
    except?: Session,
  ) {
    for (const session of room.sessions.values())
      if (session !== except) session.send?.(event, data);
  }
}

// 各路由独立打包，同一进程内必须共享房间与限流桶。
const shared = globalThis as typeof globalThis & { watchPartyHub?: PartyHub };
export const partyHub = (shared.watchPartyHub ??= new PartyHub());
