import { buildPlayPagePath } from '@/features/play/lib/playPageUrl';

export const PARTY_PARAM = 'party';

export type PartyInvite = { roomId: string; inviteCode: string };

export function parsePartyParam(value: string | null): PartyInvite | null {
  const match = /^([\w-]+)\.([\w-]+)$/.exec(value ?? '');
  return match ? { roomId: match[1], inviteCode: match[2] } : null;
}

export function buildPartyInviteUrl(
  origin: string,
  target: { source: string; id: string },
  invite: PartyInvite,
): string {
  const url = new URL(buildPlayPagePath(target), origin);
  url.searchParams.set(PARTY_PARAM, `${invite.roomId}.${invite.inviteCode}`);
  return url.toString();
}

// 地址带上房间参数，刷新后能回到房间；state 传 null 的原因见 replacePlayPageUrl
export function writePartyParam(invite: PartyInvite | null): void {
  const url = new URL(window.location.href);
  if (invite) {
    url.searchParams.set(PARTY_PARAM, `${invite.roomId}.${invite.inviteCode}`);
  } else {
    if (!url.searchParams.has(PARTY_PARAM)) return;
    url.searchParams.delete(PARTY_PARAM);
  }
  window.history.replaceState(null, '', url.toString());
}
