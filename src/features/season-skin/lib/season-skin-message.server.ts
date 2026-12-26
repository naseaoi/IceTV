import 'server-only';

import {
  getSeasonSkinPeriod,
  seasonSkinPeriodStartAt,
} from '@/features/season-skin/lib/season-skin';
import { getConfigForRead } from '@/lib/config';
import type { SeasonSkinUserMessage } from '@/lib/message-types';
import type { UserMessageState } from '@/lib/types';

export async function getSeasonSkinMessage(
  state: UserMessageState,
  enabledOnDevice: boolean,
  now = Date.now(),
): Promise<SeasonSkinUserMessage | null> {
  if (!enabledOnDevice) return null;
  const period = getSeasonSkinPeriod(now);
  if (!period) return null;
  const createdAt = seasonSkinPeriodStartAt(period);
  if (createdAt <= (state.seasonSkinReadAt ?? 0)) return null;
  const config = await getConfigForRead();
  if (config.SiteConfig.SeasonSkinMode === 'off') return null;
  return { id: `season-skin:${period.start}`, type: 'season-skin', createdAt };
}
