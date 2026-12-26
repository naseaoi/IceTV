import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { buildPlayPagePath } from '@/features/play/lib/playPageUrl';
import { PartyJoinErrorView } from '@/features/watch-party/components/PartyJoinErrorView';
import { locateParty } from '@/features/watch-party/lib/party-entry.server';
import { PARTY_PARAM } from '@/features/watch-party/lib/party-link';
import { getServerAuthSession } from '@/lib/auth-session.server';

// 短链接不含播放源，房主换源后仍然有效；进房本身由播放页完成
export default async function PartyPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  const session = await getServerAuthSession(
    (await cookies()).get('auth')?.value,
  );
  // 未登录与未设昵称由 layout 的门禁展示
  if (session.status !== 'authenticated' || !session.nickname) return null;
  const result = await locateParty(session.profileId, code);
  if ('failure' in result)
    return <PartyJoinErrorView failure={result.failure} />;
  redirect(
    `${buildPlayPagePath({ source: result.source, id: result.videoId })}?${PARTY_PARAM}=${result.code}`,
  );
}
