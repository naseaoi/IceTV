'use client';

import ConfirmModal from '@/components/modals/ConfirmModal';
import { useParty } from '@/features/watch-party/hooks/party-context';
import { useRetainedValue } from '@/hooks/useRetainedValue';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

// new：先创建观影室再邀请；room：邀请进当前房间
export type PartyInviteViewersTarget = 'new' | 'room';

/** 房主邀请正在看同一作品的人；对方身份与是否接受都不反馈给房主。 */
export function PartyInviteViewersDialog({
  target,
  onCreate,
  onClose,
}: {
  target: PartyInviteViewersTarget | null;
  onCreate: () => Promise<boolean>;
  onClose: () => void;
}) {
  const { session } = useParty();
  const isNew = useRetainedValue(target) === 'new';

  const invite = async () => {
    if (target === 'new' && !(await onCreate())) return;
    try {
      await session.send({ action: 'invite' });
      showToast('已向在看的人发出邀请', 'success');
    } catch (error) {
      showToast(getErrorMessage(error, '邀请失败，请稍后重试'), 'error');
    }
  };

  return (
    <ConfirmModal
      isOpen={target !== null}
      title='邀请在看的人'
      message={
        isNew
          ? '将创建观影室，并向正在看这部作品的人发出邀请，对方会看到你的昵称和播放进度。'
          : '向正在看这部作品的人发出邀请，对方会看到你的昵称和播放进度。'
      }
      confirmText={isNew ? '创建并邀请' : '邀请'}
      onClose={onClose}
      onConfirm={invite}
    />
  );
}
