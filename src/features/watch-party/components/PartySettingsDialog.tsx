'use client';

import { X } from 'lucide-react';
import { type FormEvent, useState } from 'react';

import {
  MODAL_CLOSE_BUTTON_CLASS,
  MODAL_INPUT_CLASS,
  MODAL_LABEL_CLASS,
  MODAL_PRIMARY_BUTTON_CLASS,
  MODAL_SECONDARY_BUTTON_CLASS,
  MODAL_TITLE_CLASS,
} from '@/components/modals/modal-styles';
import ModalShell from '@/components/modals/ModalShell';
import { OptionSwitchRow } from '@/components/OptionSwitchRow';
import {
  useParty,
  usePartyState,
} from '@/features/watch-party/hooks/party-context';
import { PARTY_PASSWORD_LENGTH } from '@/features/watch-party/types';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';

export function PartySettingsDialog({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  return (
    <ModalShell isOpen={isOpen} onClose={onClose} panelClassName='max-w-md'>
      <PartySettingsForm onClose={onClose} />
    </ModalShell>
  );
}

function PartySettingsForm({ onClose }: { onClose: () => void }) {
  const { session } = useParty();
  const currentListed = usePartyState((state) => state.listed);
  const hasPassword = usePartyState((state) => state.hasPassword);
  const currentPassword = usePartyState((state) => state.password) ?? '';
  const [listed, setListed] = useState(currentListed);
  // 刚接任房主时密码稍后才同步到，未编辑前一律跟随房间现状
  const [lockedDraft, setLocked] = useState<boolean>();
  const [passwordDraft, setPassword] = useState<string>();
  const edited = lockedDraft !== undefined || passwordDraft !== undefined;
  const locked = lockedDraft ?? hasPassword;
  const password = passwordDraft ?? currentPassword;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const nextPassword = locked ? password.trim() : '';
  const passwordChanged =
    edited && (locked !== hasPassword || nextPassword !== currentPassword);
  const incomplete = edited && locked && !nextPassword;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || incomplete) return;
    setSaving(true);
    setError('');
    try {
      await session.send({
        action: 'settings',
        listed,
        // 未改动时不提交：改密码会让暂离的人需要重新输入
        ...(passwordChanged ? { password: nextPassword || null } : {}),
      });
      showToast('观影室设置已保存', 'success');
      onClose();
    } catch (submitError) {
      setError(getErrorMessage(submitError, '保存失败，请稍后重试'));
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label='观影室设置' className='p-5 sm:p-6'>
      <div className='mb-4 flex items-center justify-between'>
        <h2 className={MODAL_TITLE_CLASS}>观影室设置</h2>
        <button
          type='button'
          aria-label='关闭'
          disabled={saving}
          onClick={onClose}
          className={MODAL_CLOSE_BUTTON_CLASS}
        >
          <X className='h-5 w-5' />
        </button>
      </div>
      <fieldset disabled={saving}>
        <OptionSwitchRow
          label='在广场展示'
          description='其他用户可以看到并加入'
          checked={listed}
          onChange={setListed}
          className='w-full'
        />
        <OptionSwitchRow
          label='进房密码'
          checked={locked}
          onChange={setLocked}
          className='w-full'
        />
        {locked && (
          <div className='mt-2'>
            <label htmlFor='party-password' className={MODAL_LABEL_CLASS}>
              密码
            </label>
            <input
              id='party-password'
              value={password}
              maxLength={PARTY_PASSWORD_LENGTH}
              autoComplete='off'
              onChange={(event) => setPassword(event.target.value)}
              className={MODAL_INPUT_CLASS}
            />
          </div>
        )}
      </fieldset>
      {error && (
        <p role='alert' className='mt-3 text-sm text-red-500'>
          {error}
        </p>
      )}
      <div className='mt-6 flex justify-end gap-2'>
        <button
          type='button'
          disabled={saving}
          onClick={onClose}
          className={MODAL_SECONDARY_BUTTON_CLASS}
        >
          取消
        </button>
        <button
          type='submit'
          disabled={saving || incomplete}
          className={MODAL_PRIMARY_BUTTON_CLASS}
        >
          保存
        </button>
      </div>
    </form>
  );
}
