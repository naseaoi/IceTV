import 'server-only';

import { randomBytes, timingSafeEqual } from 'crypto';

import {
  subscribeViewers,
  viewerWorkKey,
} from '@/features/playback-stats/lib/viewer-presence.server';
import {
  type PartyActionResult,
  type PartyClosedReason,
  type PartyCreateResult,
  type PartyEvents,
  type PartyInviteOffer,
  type PartyJoinResult,
  type PartyListing,
  type PartyMember,
  type PartyMessage,
  type PartyPlayback,
  type PartyPlaybackInput,
  type PartySnapshot,
  type PartyWatchingEvents,
  PARTY_MEMBER_LIMIT,
  PARTY_MESSAGE_LENGTH,
  PARTY_MESSAGE_LIMIT,
  PARTY_PASSWORD_LENGTH,
} from '@/features/watch-party/types';
import { FixedWindowRateLimiter } from '@/lib/fixed-window-rate-limit';
import type { PartyStatsContext } from '@/lib/types';
import { normalizeWorkTitle, normalizeWorkYear } from '@/lib/work-identity';

import {
  normalizePartyCode,
  PARTY_CODE_ALPHABET,
  PARTY_CODE_LENGTH,
} from './party-code';
import { projectPartyPosition } from './party-sync';

const INVITE_DURATION = 3 * 60_000;
const INVITE_COOLDOWN = 60_000;
const OFFER_INTERVAL = 60_000;
type Watcher = { workKey: string; offer: () => void; close: () => void };
type Work = Pick<PartyPlayback, 'title' | 'year'>;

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
type Attendance = {
  participants: Map<string, { joinedAt: number; isHost: boolean }>;
  maxMembers: number;
  lastOnline: Map<string, number>;
};
// 保留最后在线时刻而非移出时刻，避免把掉线宽限期叠加到统计窗口。
function recentMembers(attendance: Attendance, now: number) {
  const ids: string[] = [];
  for (const [id, at] of attendance.lastOnline) {
    if (now - at <= 90_000) ids.push(id);
    else attendance.lastOnline.delete(id);
  }
  return ids;
}
type Room = {
  createdAt: number;
  lastInviteAt?: number;
  offered: Set<string>;
  attendance: Attendance;
  codes: Set<string>;
  admitted: Set<string>;
  attempts: Map<string, { count: number; lockedUntil: number }>;
  listed: boolean;
  password: string | null;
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
function readCover(value: unknown) {
  if (typeof value !== 'string') return '';
  const url = value.trim();
  if (url.length > 2048 || /[\\\r\n\t]/.test(url)) return '';
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  return /^https?:\/\/[^/]/i.test(url) && URL.canParse(url) ? url : '';
}
function parsePlayback(value: unknown): PartyPlaybackInput {
  const p = partyObject(value);
  const episode = partyObject(p.episode);
  if (
    typeof p.playing !== 'boolean' ||
    typeof p.blockAd !== 'boolean' ||
    (p.stalled !== undefined && typeof p.stalled !== 'boolean')
  )
    invalid();
  return {
    source: text(p.source, 128),
    videoId: text(p.videoId, 512),
    title: text(p.title, 300),
    year: text(p.year, 32, true),
    cover: readCover(p.cover),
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
    stalled: p.stalled,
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

function settings(room: Room) {
  return {
    inviteCode: room.inviteCode,
    listed: room.listed,
    hasPassword: room.password !== null,
  };
}
function secrets(room: Room, id: string) {
  return room.hostId === id ? { password: room.password } : {};
}
function newCode() {
  // 每个随机字节取低 5 位，恰好对应 32 个字符。
  return Array.from(
    randomBytes(PARTY_CODE_LENGTH),
    (byte) => PARTY_CODE_ALPHABET[byte & 31],
  ).join('');
}
function readPassword(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > PARTY_PASSWORD_LENGTH * 2 ||
    Array.from(value).length > PARTY_PASSWORD_LENGTH
  )
    invalid();
  return value;
}

export class PartyHub {
  private watchers = new Map<string, Set<Watcher>>();
  private openInvites = new Map<Room, number>();
  private recentOffers = new Map<string, { roomId: string; until: number }>();
  private byCode = new Map<string, Room>();
  private ended = new Map<
    string,
    {
      attendance: Attendance;
      title: string;
      year: string;
      expires: number;
      recent: string[];
    }
  >();
  private rooms = new Map<string, Room>();
  private failedJoins = new FixedWindowRateLimiter(10, 60_000);
  private chats = new FixedWindowRateLimiter(5, 5000);
  private stopping = false;
  constructor(
    private now = () => Date.now(),
    private token = () => randomBytes(24).toString('base64url'),
  ) {}

  private revokeInvites(room: Room) {
    this.openInvites.delete(room);
    room.admitted = new Set(room.sessions.keys());
  }

  private issueCode(room: Room) {
    let code = newCode();
    while (this.byCode.has(code)) code = newCode();
    this.byCode.set(code, room);
    room.codes.add(code);
    room.inviteCode = code;
    this.revokeInvites(room);
  }

  list(id: string, sources: ReadonlySet<string>): PartyListing[] {
    return Array.from(this.rooms.values())
      .filter(
        (room) =>
          room.listed &&
          sources.has(room.playback.source) &&
          !room.kicked.has(id) &&
          Array.from(room.sessions.values()).some((session) => session.send),
      )
      .sort(
        (a, b) =>
          b.sessions.size - a.sessions.size || b.createdAt - a.createdAt,
      )
      .map((room) => {
        const { title, year, cover, episode, playing } = room.playback;
        return {
          code: room.inviteCode,
          host: room.sessions.get(room.hostId)!.user,
          title,
          year,
          cover: cover ?? '',
          episode,
          playing,
          memberCount: room.sessions.size,
          hasPassword: room.password !== null,
        };
      });
  }

  closeByCode(raw: unknown) {
    const code = typeof raw === 'string' ? normalizePartyCode(raw) : '';
    const room = this.byCode.get(code);
    if (!room || room.inviteCode !== code)
      throw new PartyError(404, 'INVALID_INVITE', '观影室不存在或邀请已失效');
    this.end(room, 'moderated');
    return room.playback.title;
  }

  private findInvite(
    work: Work,
    now: number,
    eligible?: (room: Room) => boolean,
  ) {
    if (!this.openInvites.size) return;
    const title = normalizeWorkTitle(work.title);
    const year = normalizeWorkYear(work.year);
    if (!title) return;
    for (const [room, expires] of this.openInvites) {
      if (expires <= now) {
        this.openInvites.delete(room);
        continue;
      }
      if (
        room.sessions.size < PARTY_MEMBER_LIMIT &&
        normalizeWorkTitle(room.playback.title) === title &&
        normalizeWorkYear(room.playback.year) === year &&
        (!eligible || eligible(room))
      )
        return room;
    }
  }

  hasOpenInvite(work: Work) {
    return !!this.findInvite(work, this.now());
  }

  claimInvite(
    id: string,
    work: Work,
    sources: ReadonlySet<string>,
    mutedHosts: ReadonlySet<string> = new Set(),
    deliver?: (invite: PartyInviteOffer) => boolean,
  ): PartyInviteOffer | undefined {
    const now = this.now();
    // 领取时间有序，每次仅清理已到期的前缀。
    for (const [recipient, { until }] of this.recentOffers) {
      if (until > now) break;
      this.recentOffers.delete(recipient);
    }
    if (this.recentOffers.has(id)) return;
    for (const room of this.rooms.values()) if (room.sessions.has(id)) return;
    const room = this.findInvite(
      work,
      now,
      (candidate) =>
        sources.has(candidate.playback.source) &&
        !mutedHosts.has(candidate.hostId) &&
        !candidate.kicked.has(id) &&
        !candidate.offered.has(id),
    );
    if (!room) return;
    const invite = {
      code: room.inviteCode,
      host: room.sessions.get(room.hostId)!.user,
      episode: room.playback.episode,
      position: projectPartyPosition(room.playback, now),
    };
    // 断开的标签页写入失败时，其他标签页仍可领取。
    if (deliver && !deliver(invite)) return;
    room.offered.add(id);
    room.admitted.add(id);
    this.recentOffers.set(id, {
      roomId: room.id,
      until: now + OFFER_INTERVAL,
    });
    return invite;
  }

  create(
    user: Identity,
    value: unknown,
    sources: ReadonlySet<string>,
  ): PartyCreateResult {
    this.assertRunning();
    const input = parsePlayback(value);
    checkSource(sources, input.source);
    for (const room of this.rooms.values())
      if (room.hostId === user.id) this.end(room);
    if (this.rooms.size >= 200)
      throw new PartyError(409, 'ROOM_LIMIT', '观影室数量已达上限');
    const room: Room = {
      id: this.token(),
      createdAt: this.now(),
      offered: new Set(),
      inviteCode: '',
      codes: new Set(),
      listed: false,
      password: null,
      attempts: new Map(),
      admitted: new Set(),
      attendance: {
        participants: new Map(),
        maxMembers: 0,
        lastOnline: new Map(),
      },
      hostId: user.id,
      sessions: new Map(),
      kicked: new Set(),
      playback: anchor(input, this.now(), 1),
      messages: [],
      messageId: 0,
      expiry: later(12 * 3600_000, () => this.end(room)),
    };
    this.issueCode(room);
    this.rooms.set(room.id, room);
    return {
      ...this.admit(room, user, input.seq),
      roomId: room.id,
    };
  }

  private resolve(id: string, raw: unknown) {
    const now = this.now();
    const code = typeof raw === 'string' ? normalizePartyCode(raw) : '';
    if (this.failedJoins.isLimited(id, now)) {
      // 限流后只在已获准的房间内匹配，不查询全局码表。
      for (const room of this.rooms.values())
        if (room.admitted.has(id) && room.codes.has(code)) return room;
      limited();
    }
    const room = this.byCode.get(code);
    if (
      !room ||
      room.kicked.has(id) ||
      (room.inviteCode !== code && !room.admitted.has(id))
    ) {
      this.failedJoins.check(id, now);
      throw new PartyError(404, 'INVALID_INVITE', '观影室不存在或邀请已失效');
    }
    return room;
  }

  locate(id: string, code: unknown) {
    const { source, videoId } = this.resolve(id, code).playback;
    return { source, videoId };
  }

  private verifyPassword(room: Room, id: string, password: unknown) {
    if (room.password === null || room.admitted.has(id)) return;
    const now = this.now();
    const attempt = room.attempts.get(id);
    const locked = () =>
      new PartyError(429, 'PASSWORD_LOCKED', '密码错误次数过多，请稍后再试');
    if (attempt && attempt.lockedUntil > now) throw locked();
    if (password === undefined)
      throw new PartyError(403, 'PASSWORD_REQUIRED', '请输入观影室密码');
    if (matches(password, room.password)) {
      room.attempts.delete(id);
      return;
    }
    // 锁定已到期时从第一次错误重新计算。
    const count = attempt && !attempt.lockedUntil ? attempt.count + 1 : 1;
    room.attempts.set(id, {
      count,
      lockedUntil: count >= 5 ? now + 600_000 : 0,
    });
    if (count >= 5) throw locked();
    throw new PartyError(403, 'WRONG_PASSWORD', '观影室密码错误');
  }

  join(
    user: Identity,
    code: unknown,
    password: unknown,
    sources: ReadonlySet<string>,
  ): PartyJoinResult {
    const room = this.resolve(user.id, code);
    this.verifyPassword(room, user.id, password);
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
    room.admitted.add(user.id);
    // 接受后误退出的人不受间隔限制；进其他房间不算接受
    if (this.recentOffers.get(user.id)?.roomId === room.id)
      this.recentOffers.delete(user.id);
    room.attendance.lastOnline.set(user.id, this.now());
    const { participants } = room.attendance;
    if (!participants.has(user.id))
      participants.set(user.id, {
        joinedAt: this.now(),
        isHost: user.id === room.hostId,
      });
    room.attendance.maxMembers = Math.max(
      room.attendance.maxMembers,
      room.sessions.size,
    );
    if (old) this.stop(old, 'replaced');
    else this.message(room, user, 'system', `${user.nickname} 加入了观影室`);
    session.timeout = later(30_000, () => this.remove(room, session));
    this.members(room);
    return {
      sessionId: session.sessionId,
      snapshot: this.snapshot(room, user.id),
      ...secrets(room, user.id),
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
          ...secrets(room, id),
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
      case 'invite': {
        if (
          room.lastInviteAt !== undefined &&
          serverNow - room.lastInviteAt < INVITE_COOLDOWN
        )
          throw new PartyError(
            429,
            'INVITE_COOLDOWN',
            '刚邀请过，请 1 分钟后再试',
          );
        room.lastInviteAt = serverNow;
        room.offered.clear();
        this.openInvites.set(room, serverNow + INVITE_DURATION);
        const key = viewerWorkKey(room.playback);
        for (const connections of this.watchers.values())
          for (const watcher of connections)
            if (watcher.workKey === key) watcher.offer();
        return { serverNow };
      }
      case 'resetInvite':
        this.issueCode(room);
        this.broadcast(room, 'settings', settings(room));
        return { serverNow, inviteCode: room.inviteCode, ...secrets(room, id) };
      case 'settings': {
        if (body.listed !== undefined && typeof body.listed !== 'boolean')
          invalid();
        const password =
          body.password === undefined
            ? room.password
            : body.password === null
              ? null
              : readPassword(body.password);
        if (password !== room.password) {
          room.password = password;
          this.revokeInvites(room);
        }
        if (body.listed !== undefined) room.listed = body.listed;
        this.broadcast(room, 'settings', settings(room));
        return { serverNow, ...secrets(room, id) };
      }
      case 'close':
        this.end(room);
        return { serverNow };
      case 'transferHost': {
        const target = room.sessions.get(text(body.memberId, 128));
        if (!target?.send || target === session) invalid();
        this.transferHost(room, target);
        return { serverNow };
      }
      case 'kick': {
        const target = room.sessions.get(text(body.memberId, 128));
        if (!target || target === session) invalid();
        room.kicked.add(target.user.id);
        room.admitted.delete(target.user.id);
        this.remove(room, target, 'kicked');
        return { serverNow };
      }
      default:
        invalid();
    }
  }

  watch(
    id: string,
    username: string,
    params: URLSearchParams,
    // 本人可用的非成人源
    sources: ReadonlySet<string>,
    send: <K extends keyof PartyWatchingEvents>(
      event: K,
      data: PartyWatchingEvents[K],
    ) => boolean,
    close: () => void,
  ) {
    this.assertRunning();
    const connections = this.watchers.get(id) ?? new Set<Watcher>();
    if (connections.size >= 8) limited();
    const work = {
      title: text(params.get('title'), 300),
      year: text(params.get('year') ?? '', 32, true),
    };
    const source = text(params.get('source'), 191);
    const workKey = viewerWorkKey(work);
    const accept = params.get('accept') === '1';
    const muted = new Set(params.getAll('muted').slice(0, 50));
    const countable = () => !!workKey && sources.has(source);
    const offer = () => {
      if (!accept || !countable() || !this.openInvites.size) return;
      this.claimInvite(id, work, sources, muted, (invite) =>
        send('invite', invite),
      );
    };
    const watcher = { workKey, offer, close };
    connections.add(watcher);
    this.watchers.set(id, connections);
    let count = 0;
    let last: number | undefined;
    const viewers = (force = false) => {
      const viewerCount = countable() ? count : 0;
      if (!force && viewerCount === last) return true;
      last = viewerCount;
      return send('viewers', { viewerCount });
    };
    const unsubscribe = subscribeViewers(workKey, (users) => {
      count = users.size + (users.has(username) ? 0 : 1);
      if (last !== undefined) viewers();
    });
    if (viewers()) offer();
    return {
      heartbeat() {
        if (viewers(true)) offer();
      },
      refresh(next: ReadonlySet<string>) {
        sources = next;
        if (viewers()) offer();
      },
      disconnect: () => {
        unsubscribe();
        connections.delete(watcher);
        if (!connections.size) this.watchers.delete(id);
      },
    };
  }

  connect(id: string, roomId: unknown, sessionId: unknown, send: Send) {
    const { room, session } = this.lookup(id, roomId, sessionId);
    this.stop(session, 'replaced');
    session.send = send;
    room.attendance.lastOnline.set(id, Infinity);
    send('snapshot', this.snapshot(room, id));
    this.members(room, session);
    return (reason?: 'unauthorized' | 'disabled') => {
      if (session.send !== send) return;
      if (reason === 'disabled') this.disable();
      else if (reason) this.remove(room, session, reason);
      else {
        room.attendance.lastOnline.set(id, this.now());
        session.send = undefined;
        session.timeout = later(room.hostId === id ? 120_000 : 30_000, () =>
          this.remove(room, session),
        );
        this.members(room);
      }
    };
  }

  stats(
    id: string,
    roomId: string,
    work?: { title: string; year: string },
  ): PartyStatsContext | undefined {
    const room = this.rooms.get(roomId);
    const ended = this.ended.get(roomId);
    const attendance = room?.attendance ?? ended?.attendance;
    const participant = attendance?.participants.get(id);
    const playback = room?.playback ?? ended;
    if (
      !participant ||
      !attendance ||
      !playback ||
      (ended && ended.expires <= this.now())
    )
      return;
    const titleNorm = normalizeWorkTitle(playback.title);
    const year = normalizeWorkYear(playback.year);
    if (!titleNorm || Array.from(titleNorm).length > 500) return;
    const recent = work
      ? (ended?.recent ?? recentMembers(attendance, this.now()))
      : [];
    if (
      work &&
      (normalizeWorkTitle(work.title) !== titleNorm ||
        normalizeWorkYear(work.year) !== year ||
        recent.length < 2 ||
        !recent.includes(id))
    )
      return;
    return {
      ...participant,
      companionIds: recent.filter((member) => member !== id),
      roomId,
      title: playback.title,
      titleNorm,
      year,
      maxMembers: attendance.maxMembers,
      lastAt: this.now(),
    };
  }

  activity() {
    let rooms = 0;
    let members = 0;
    for (const room of this.rooms.values()) {
      let online = 0;
      for (const session of room.sessions.values()) if (session.send) online++;
      if (!online) continue;
      rooms++;
      members += online;
    }
    return { rooms, members };
  }

  disable() {
    this.closeAll('disabled');
  }

  /** 进程退出前通知房内成员并断开全部事件流，否则服务会等长连接直到被强制结束。 */
  shutdown() {
    this.stopping = true;
    this.closeAll('restarting');
  }

  // 退出信号到达时仍在鉴权的请求，不能再建立新的长连接
  private assertRunning() {
    if (this.stopping)
      throw new PartyError(503, 'RESTARTING', '服务正在更新，请稍后再试');
  }

  private closeAll(reason: PartyClosedReason) {
    for (const connections of this.watchers.values())
      for (const watcher of connections) watcher.close();
    for (const room of this.rooms.values()) this.end(room, reason);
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
    this.openInvites.delete(room);
    for (const code of room.codes) this.byCode.delete(code);
    const {
      attendance,
      id,
      playback: { title, year },
    } = room;
    // 关房时冻结多人资格，末次上报可在五分钟内抵达。定时器只引用房间 ID。
    const recent = recentMembers(attendance, this.now());
    if (recent.length >= 2) {
      this.ended.set(id, {
        recent,
        attendance,
        title,
        year,
        expires: this.now() + 300_000,
      });
      later(300_000, () => this.ended.delete(id));
    }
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
    if (session.send) room.attendance.lastOnline.set(user.id, this.now());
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
      return this.transferHost(room, next);
    }
    this.members(room);
  }
  private transferHost(room: Room, next: Session) {
    room.hostId = next.user.id;
    this.openInvites.delete(room);
    room.attendance.participants.get(next.user.id)!.isHost = true;
    this.message(room, next.user, 'system', `${next.user.nickname} 成为房主`);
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
      ...settings(room),
      messages: room.messages.slice(),
      playback: room.playback,
      serverNow: this.now(),
    };
  }
  private members(room: Room, except?: Session) {
    // 发送可能因积压同步触发掉线和嵌套广播，后续成员须收到最新名单。
    for (const session of room.sessions.values())
      if (session !== except) session.send?.('members', this.roster(room));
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
  ) {
    for (const session of room.sessions.values()) session.send?.(event, data);
  }
}

// 各路由独立打包，同一进程内必须共享房间与限流桶。
const shared = globalThis as typeof globalThis & { watchPartyHub?: PartyHub };
export const partyHub = (shared.watchPartyHub ??= new PartyHub());

const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;
/** 退出流程由 Next 负责，此处只收尾观影室。 */
export function registerPartyShutdown() {
  for (const signal of SHUTDOWN_SIGNALS)
    process.once(signal, () => partyHub.shutdown());
}
