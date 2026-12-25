export const PARTY_MEMBER_LIMIT = 8;
export const PARTY_MESSAGE_LIMIT = 100;
export const PARTY_MESSAGE_LENGTH = 300;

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
  episode: PartyEpisode;
  position: number;
  playing: boolean;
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
  | 'unauthorized';
export type PartyEvents = {
  snapshot: PartySnapshot;
  members: Pick<PartySnapshot, 'members' | 'hostId'>;
  playback: PartyPlayback;
  message: PartyMessage;
  ping: { serverNow: number };
  closed: { reason: PartyClosedReason };
};
export type PartyAction =
  | { action: 'playback'; playback: PartyPlaybackInput }
  | { action: 'message'; text: string }
  | { action: 'kick'; memberId: string }
  | { action: 'leave' | 'close' | 'resetInvite' | 'sync' };
export type PartyJoinResult = {
  sessionId: string;
  snapshot: PartySnapshot;
  inviteCode?: string;
};
export type PartyCreateResult = PartyJoinResult & {
  roomId: string;
  inviteCode: string;
};
export type PartyActionResult = {
  serverNow: number;
  inviteCode?: string;
  playback?: PartyPlayback;
};
