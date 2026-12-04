import { cleanupCategoryHealth } from '@/lib/category-health.server';
import { db } from '@/lib/db';
import { cleanupSourceHealth } from '@/lib/source-health.server';
import { SOURCE_ROUTE_STATS_RETENTION_DAYS } from '@/lib/source-quality-policy';

import { refreshSubscribedConfig } from './config-refresh';
import { cleanupInviteCodes } from './invite-code-retention';
import { probeConfiguredLiveLines } from './live-health';
import { refreshConfiguredLiveChannels } from './live-refresh';
import { refreshRecordAndFavorites } from './metadata-refresh';
import { cleanupPlaybackSessions } from './playback-retention';
import { probeConfiguredSources } from './source-health';
import type { CronTask } from './types';

export async function executeCronTask(task: CronTask): Promise<void> {
  if (task === 'all' || task === 'config') {
    await refreshSubscribedConfig();
  }
  if (task === 'all' || task === 'live') {
    await refreshConfiguredLiveChannels();
  }
  if (task === 'all' || task === 'live' || task === 'live-health') {
    await probeConfiguredLiveLines();
  }
  if (task === 'all' || task === 'metadata') {
    await refreshRecordAndFavorites();
    await cleanupPlaybackSessions();
    await cleanupInviteCodes();
    await db.purgeUserNotices(Date.now() - 30 * 86400000);
    await cleanupSourceHealth();
    await cleanupCategoryHealth();
    const cutoff = new Date();
    cutoff.setUTCDate(cutoff.getUTCDate() - SOURCE_ROUTE_STATS_RETENTION_DAYS);
    await db.purgeSourceRouteStatsBefore(cutoff.toISOString().slice(0, 10));
    await db.purgeSourceProxyFailuresBefore(cutoff.toISOString().slice(0, 10));
    await db.purgeSourcePlayFailuresBefore(cutoff.toISOString().slice(0, 10));
  }
  // Existing production and development schedulers both dispatch metadata.
  if (task === 'all' || task === 'metadata' || task === 'source-health') {
    await probeConfiguredSources();
  }
}
