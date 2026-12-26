import { buildPartyPath } from '@/features/watch-party/lib/party-link';
import type { PartySession } from '@/features/watch-party/lib/party-session';
import { copyTextToClipboard } from '@/lib/clipboard';

/** 复制当前房间的邀请；未在房内或浏览器拒绝时返回 false。 */
export async function copyPartyInvite(
  session: Pick<PartySession, 'getState'>,
): Promise<boolean> {
  const { code, password } = session.getState();
  if (!code) return false;
  const url = `${window.location.origin}${buildPartyPath(code)}`;
  return copyTextToClipboard(password ? `${url}\n密码：${password}` : url);
}

/** 复制当前房间码；未在房内或浏览器拒绝时返回 false。 */
export async function copyPartyCode(
  session: Pick<PartySession, 'getState'>,
): Promise<boolean> {
  const { code } = session.getState();
  if (!code) return false;
  return copyTextToClipboard(code);
}
