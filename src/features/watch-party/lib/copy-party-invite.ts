import { buildPartyInviteUrl } from '@/features/watch-party/lib/party-link';
import type { PartySession } from '@/features/watch-party/lib/party-session';
import { copyTextToClipboard } from '@/lib/clipboard';

/** 复制当前房间的邀请链接；未在房内或浏览器拒绝时返回 false。 */
export async function copyPartyInvite(
  session: Pick<PartySession, 'getState'>,
): Promise<boolean> {
  const { invite, playback } = session.getState();
  if (!invite || !playback) return false;
  return copyTextToClipboard(
    buildPartyInviteUrl(
      window.location.origin,
      { source: playback.source, id: playback.videoId },
      invite,
    ),
  );
}
