import { NextRequest, NextResponse } from 'next/server';

import { isGuardFailure, requireActiveUser } from '@/lib/api-auth';
import { getAvailableApiSites, getConfigForRead } from '@/lib/config';
import { getCachedSourceHealthReport } from '@/lib/source-health.server';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const guard = await requireActiveUser(request);
  if (isGuardFailure(guard)) return guard.response;

  try {
    const config = await getConfigForRead();
    const [sites, report] = await Promise.all([
      getAvailableApiSites(guard.username, config, guard.userAccess),
      getCachedSourceHealthReport(),
    ]);
    if (report === null)
      return NextResponse.json(
        { error: '播放源等级暂不可用' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } },
      );
    const tiers = new Map(report.map(({ source, tier }) => [source, tier]));
    return NextResponse.json(
      Object.fromEntries(
        sites.flatMap(({ key }) => {
          const tier = tiers.get(key);
          return tier ? [[key, tier]] : [];
        }),
      ),
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    console.error('Failed to load source selection tiers', error);
    return NextResponse.json({ error: '播放源等级暂不可用' }, { status: 503 });
  }
}
