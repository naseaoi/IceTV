import { updateProfile } from '@/lib/profile.client';
import { showToast } from '@/lib/toast';
import { getErrorMessage, isAbortError } from '@/lib/user-facing-error';

const SHARE_LINK_TOAST_KEY = 'share-link-copied';
const SHARE_LINK_ACTION_DURATION_MS = 8000;

async function allowGuests() {
  try {
    await updateProfile({ guestVisible: true });
    showToast('游客现在可以查看你的主页和已公开的年度报告', 'success', {
      key: SHARE_LINK_TOAST_KEY,
    });
  } catch (error) {
    if (!isAbortError(error))
      showToast(getErrorMessage(error, '设置失败，请稍后重试'), 'error');
  }
}

// 本人复制主页或年度报告链接后的提示：未对游客开放时说明对方需要登录，并可当场开放
export function notifyOwnLinkCopied(
  subject: '主页' | '报告',
  guestVisible: boolean,
) {
  if (guestVisible) {
    showToast(`已复制${subject}链接`, 'success', { key: SHARE_LINK_TOAST_KEY });
    return;
  }
  showToast(`已复制${subject}链接，仅登录用户可查看`, 'success', {
    key: SHARE_LINK_TOAST_KEY,
    duration: SHARE_LINK_ACTION_DURATION_MS,
    action: { label: '允许游客查看', onClick: () => void allowGuests() },
  });
}
