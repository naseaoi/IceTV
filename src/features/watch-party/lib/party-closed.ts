import type { PartyClosedReason } from '@/features/watch-party/types';

export const PARTY_CLOSED_MESSAGES: Record<PartyClosedReason, string> = {
  ended: '观影室已关闭',
  kicked: '你已被移出观影室',
  replaced: '已在其他页面进入该观影室',
  disabled: '观影室功能已关闭',
  moderated: '观影室已被管理员关闭',
  restarting: '服务正在更新，观影室已关闭，稍后可重新创建',
  unauthorized: '登录状态已失效，已退出观影室',
};
