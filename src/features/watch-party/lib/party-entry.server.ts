import 'server-only';

import type { PartyJoinFailure } from '@/features/watch-party/components/PartyJoinErrorView';
import { getConfigForRead } from '@/lib/config';

import { partyHub } from './party-hub.server';
import { parsePartyCode } from './party-link';

export async function locateParty(
  profileId: string,
  value: string,
): Promise<
  | { source: string; videoId: string; code: string }
  | { failure: PartyJoinFailure }
> {
  const { SiteConfig } = await getConfigForRead();
  if (!SiteConfig.EnableWatchParty)
    return { failure: { code: 'PARTY_DISABLED', message: '观影室未开启' } };
  const code = parsePartyCode(value);
  try {
    if (code) return { ...partyHub.locate(profileId, code), code };
  } catch (error) {
    // hub 可能由其他路由的 bundle 创建，不能用 instanceof 判断
    if (!(error instanceof Error) || error.name !== 'PartyError') throw error;
    const { code: errorCode } = error as Error & { code: string };
    return { failure: { code: errorCode, message: error.message } };
  }
  return {
    failure: {
      code: 'INVALID_INVITE',
      message: '观影室不存在或邀请已失效',
    },
  };
}
