'use client';

import { LockKeyhole, UsersRound } from 'lucide-react';
import { type FormEvent, useState } from 'react';

import LoadingStatePanel from '@/components/LoadingStatePanel';
import {
  MODAL_INPUT_CLASS,
  MODAL_PRIMARY_BUTTON_CLASS,
  MODAL_SECONDARY_BUTTON_CLASS,
} from '@/components/modals/modal-styles';
import PageLayout from '@/components/PageLayout';
import { PasswordInput } from '@/components/PasswordInput';
import { PARTY_PASSWORD_LENGTH } from '@/features/watch-party/types';
import { useBackNavigation } from '@/hooks/useBackNavigation';

const PASSWORD_CODES = new Set([
  'PASSWORD_REQUIRED',
  'WRONG_PASSWORD',
  'PASSWORD_LOCKED',
]);

export type PartyJoinFailure = { message: string; code: string };

export function PartyJoinErrorView({
  failure,
  onWatchAlone,
  onSubmitPassword,
}: {
  failure: PartyJoinFailure;
  // 尚未进入播放页时没有可单独观看的内容
  onWatchAlone?: () => void;
  onSubmitPassword?: (password: string) => void;
}) {
  const goBack = useBackNavigation('/');
  const [password, setPassword] = useState('');
  const needsPassword = !!onSubmitPassword && PASSWORD_CODES.has(failure.code);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password.trim()) onSubmitPassword?.(password.trim());
  };

  return (
    <PageLayout activePath='/play'>
      <div className='flex h-full items-center justify-center'>
        <LoadingStatePanel
          icon={needsPassword ? <LockKeyhole /> : <UsersRound />}
          tone={needsPassword ? 'brand' : 'red'}
          title={
            failure.code === 'PASSWORD_REQUIRED'
              ? '该观影室需要密码'
              : failure.message
          }
        >
          <form onSubmit={submit} className='flex flex-col items-center gap-4'>
            {needsPassword && (
              <PasswordInput
                autoFocus
                aria-label='观影室密码'
                autoComplete='off'
                value={password}
                maxLength={PARTY_PASSWORD_LENGTH}
                onChange={(event) => setPassword(event.target.value)}
                wrapperClassName='w-full max-w-60'
                className={`${MODAL_INPUT_CLASS} pr-10`}
              />
            )}
            <div className='flex items-center justify-center gap-3'>
              <button
                type='button'
                onClick={goBack}
                className={MODAL_SECONDARY_BUTTON_CLASS}
              >
                返回前页
              </button>
              {needsPassword ? (
                <button
                  type='submit'
                  disabled={!password.trim()}
                  className={MODAL_PRIMARY_BUTTON_CLASS}
                >
                  进入
                </button>
              ) : (
                onWatchAlone && (
                  <button
                    type='button'
                    onClick={onWatchAlone}
                    className={MODAL_PRIMARY_BUTTON_CLASS}
                  >
                    自己观看
                  </button>
                )
              )}
            </div>
          </form>
        </LoadingStatePanel>
      </div>
    </PageLayout>
  );
}
