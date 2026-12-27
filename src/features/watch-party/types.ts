export const PARTY_MEMBER_LIMIT = 8;
export const PARTY_MESSAGE_LIMIT = 100;
export const PARTY_MESSAGE_LENGTH = 300;
export const PARTY_PASSWORD_LENGTH = 32;

export type PartyEpisode = {
  index: number;
  groupLabel?: string;
  groupIndex?: number;
  groupTotal?: number;
};
export type PartyPlaybackInput = {
  source: string;
  videoId: string;
  title: string;
  year: string;
  cover?: string;
  episode: PartyEpisode;
  position: number;
  playing: boolean;
  stalled?: boolean;
  rate: number;
  blockAd: boolean;
  sampledAt: number;
  seq: number;
};
export type PartyPlayback = Omit<PartyPlaybackInput, 'sampledAt' | 'seq'> & {
  serverAt: number;
  revision: number;
};
export type PartyMember = {
  id: string;
  nickname: string;
  avatar: string | null;
  isHost: boolean;
  online: boolean;
};
export type PartyMessage = {
  id: number;
  at: number;
  authorId: string;
  nickname: string;
  text: string;
  kind: 'chat' | 'system';
};
export type PartySnapshot = {
  // 当前房间码，重置后随 settings 事件同步给全员
  inviteCode: string;
  listed: boolean;
  hasPassword: boolean;
  roomId: string;
  selfId: string;
  hostId: string;
  members: PartyMember[];
  messages: PartyMessage[];
  playback: PartyPlayback;
  serverNow: number;
};
export type PartyClosedReason =
  | 'ended'
  | 'kicked'
  | 'replaced'
  | 'disabled'
  | 'moderated'
  | 'restarting'
  | 'unauthorized';
export type PartyEvents = {
  snapshot: PartySnapshot;
  settings: Pick<PartySnapshot, 'listed' | 'hasPassword' | 'inviteCode'>;
  members: Pick<PartySnapshot, 'members' | 'hostId'>;
  playback: PartyPlayback;
  message: PartyMessage;
  ping: { serverNow: number };
  closed: { reason: PartyClosedReason };
};
export type PartyAction =
  | { action: 'settings'; listed?: boolean; password?: string | null }
  | { action: 'playback'; playback: PartyPlaybackInput }
  | { action: 'message'; text: string }
  | { action: 'kick' | 'transferHost'; memberId: string }
  | { action: 'leave' | 'close' | 'resetInvite' | 'invite' | 'sync' };
export type PartyJoinResult = {
  sessionId: string;
  snapshot: PartySnapshot;
  // 仅下发给房主
  password?: string | null;
};
export type PartyCreateResult = PartyJoinResult & { roomId: string };
export type PartyActionResult = {
  serverNow: number;
  // 仅 resetInvite 返回，房主据此立即复制新链接
  inviteCode?: string;
  password?: string | null;
  playback?: PartyPlayback;
};

// GET /api/watch-party/rooms 的一项，仅含房主设为在广场展示的房间
export type PartyListing = {
  code: string;
  host: Pick<PartyMember, 'id' | 'nickname' | 'avatar'>;
  title: string;
  year: string;
  cover: string;
  episode: PartyEpisode;
  playing: boolean;
  memberCount: number;
  hasPassword: boolean;
};
export type PartyListingResponse = { rooms: PartyListing[] };

// 下发给正在看同一作品的账号，领取后凭房间码直接进房
export type PartyInviteOffer = {
  code: string;
  host: Pick<PartyMember, 'id' | 'nickname' | 'avatar'>;
  episode: PartyEpisode;
  // 下发时刻推算的房间播放位置，秒
  position: number;
};

// GET /api/watch-party/watching 的事件流，播放页可见期间保持连接
export type PartyWatchingEvents = {
  // 连接时、人数变化时与每 20 秒各发一次，兼作保活；人数含本人，不可计数的源为 0
  viewers: { viewerCount: number };
  invite: PartyInviteOffer;
};
