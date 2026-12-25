'use client';

import { UsersRound } from 'lucide-react';

import LoadingStatePanel from '@/components/LoadingStatePanel';
import {
  MODAL_PRIMARY_BUTTON_CLASS,
  MODAL_SECONDARY_BUTTON_CLASS,
} from '@/components/modals/modal-styles';
import PageLayout from '@/components/PageLayout';
import { useBackNavigation } from '@/hooks/useBackNavigation';

export function PartyJoinErrorView({
  error,
  onWatchAlone,
}: {
  error: string;
  onWatchAlone: () => void;
}) {
  const goBack = useBackNavigation('/');
  return (
    <PageLayout activePath='/play'>
      <div className='flex h-full items-center justify-center'>
        <LoadingStatePanel icon={<UsersRound />} tone='red' title={error}>
          <div className='flex items-center justify-center gap-3'>
            <button
              type='button'
              onClick={goBack}
              className={MODAL_SECONDARY_BUTTON_CLASS}
            >
              返回前页
            </button>
            <button
              type='button'
              onClick={onWatchAlone}
              className={MODAL_PRIMARY_BUTTON_CLASS}
            >
              自己观看
            </button>
          </div>
        </LoadingStatePanel>
      </div>
    </PageLayout>
  );
}
