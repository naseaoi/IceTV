import type { AdminConfig, RegisterChannels } from '@/types/admin';

// 缺省字段按需要邀请码处理，与旧版对全部通道统一生效的行为一致
export function isInviteCodeRequired(
  userConfig: AdminConfig['UserConfig'],
  channel: keyof RegisterChannels,
): boolean {
  return (
    !!userConfig.RequireInviteCode &&
    userConfig.InviteCodeChannels?.[channel] !== false
  );
}
