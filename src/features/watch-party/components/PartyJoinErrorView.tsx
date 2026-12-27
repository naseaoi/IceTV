'use client';

import { LockKeyhole, UsersRound } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';

import LoadingStatePanel from '@/components/LoadingStatePanel';
import {
  MODAL_INPUT_CLASS,
  MODAL_PRIMARY_BUTTON_CLASS,
  MODAL_SECONDARY_BUTTON_CLASS,
} from '@/components/modals/modal-styles';
import PageLayout from '@/components/PageLayout';
import { PasswordInput } from '@/components/PasswordInput';
import Spinner from '@/components/Spinner';
import { PARTY_PASSWORD_LENGTH } from '@/features/watch-party/types';
import { useBackNavigation } from '@/hooks/useBackNavigation';

const PASSWORD_CODES = new Set([
  'PASSWORD_REQUIRED',
  'WRONG_PASSWORD',
  'PASSWORD_LOCKED',
]);
// 曾要求过密码后遇到临时错误时保留表单便于直接重试，确定性失败则切回错误页
const RETRYABLE_PASSWORD_CODES = new Set([
  '',
  'NETWORK',
  'INTERNAL_ERROR',
  'RATE_LIMITED',
  'RESTARTING',
]);

export type PartyJoinFailure = { message: string; code: string };

export function PartyJoinErrorView({
  failure,
  submitting = false,
  onWatchAlone,
  onSubmitPassword,
}: {
  failure: PartyJoinFailure;
  submitting?: boolean;
  // 尚未进入播放页时没有可单独观看的内容
  onWatchAlone?: () => void;
  onSubmitPassword?: (password: string) => void;
}) {
  const goBack = useBackNavigation('/');
  const formRef = useRef<HTMLFormElement>(null);
  const [password, setPassword] = useState('');
  const isPasswordCode = PASSWORD_CODES.has(failure.code);
  const [askedPassword, setAskedPassword] = useState(isPasswordCode);
  if (isPasswordCode && !askedPassword) {
    setAskedPassword(true);
  }
  const needsPassword =
    !!onSubmitPassword &&
    (isPasswordCode ||
      (askedPassword && RETRYABLE_PASSWORD_CODES.has(failure.code)));
  const passwordError =
    needsPassword && failure.code !== 'PASSWORD_REQUIRED'
      ? failure.message
      : '';

  const wasSubmittingRef = useRef(false);
  useEffect(() => {
    const finished = wasSubmittingRef.current && !submitting;
    wasSubmittingRef.current = submitting;
    if (needsPassword && !submitting && (finished || passwordError)) {
      formRef.current?.querySelector('input')?.focus();
    }
  }, [failure, needsPassword, passwordError, submitting]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (submitting || !password.trim()) return;
    onSubmitPassword?.(password.trim());
  };

  return (
    <PageLayout activePath='/play'>
      <div className='flex h-full items-center justify-center'>
        <LoadingStatePanel
          icon={needsPassword ? <LockKeyhole /> : <UsersRound />}
          tone={needsPassword ? 'brand' : 'red'}
          title={needsPassword ? '该观影室需要密码' : failure.message}
        >
          <form
            ref={formRef}
            onSubmit={submit}
            className='flex flex-col items-center gap-3'
          >
            {needsPassword && (
              <>
                <PasswordInput
                  autoFocus
                  disabled={submitting}
                  aria-label='观影室密码'
                  autoComplete='off'
                  value={password}
                  maxLength={PARTY_PASSWORD_LENGTH}
                  onChange={(event) => setPassword(event.target.value)}
                  wrapperClassName='w-full max-w-60'
                  className={`${MODAL_INPUT_CLASS} pr-10`}
                />
                {passwordError && (
                  <div className='min-h-5'>
                    {!submitting && (
                      <p
                        role='alert'
                        className='text-sm text-rose-600 dark:text-rose-400'
                      >
                        {passwordError}
                      </p>
                    )}
                  </div>
                )}
                <button
                  type='submit'
                  disabled={submitting || !password.trim()}
                  aria-busy={submitting}
                  className={`${MODAL_PRIMARY_BUTTON_CLASS} mt-1 w-full max-w-60`}
                >
                  {submitting && <Spinner className='mr-2 h-4 w-4' />}
                  进入
                </button>
              </>
            )}
            <div className='flex items-center justify-center gap-3'>
              <button
                type='button'
                onClick={goBack}
                className={MODAL_SECONDARY_BUTTON_CLASS}
              >
                返回前页
              </button>
              {onWatchAlone && (
                <button
                  type='button'
                  onClick={onWatchAlone}
                  className={
                    needsPassword
                      ? MODAL_SECONDARY_BUTTON_CLASS
                      : MODAL_PRIMARY_BUTTON_CLASS
                  }
                >
                  自己观看
                </button>
              )}
            </div>
          </form>
        </LoadingStatePanel>
      </div>
    </PageLayout>
  );
}
