'use client';

import { AlertTriangle, ArrowLeft, RefreshCw } from 'lucide-react';

import LoadingStatePanel from '@/components/LoadingStatePanel';
import {
  MODAL_PRIMARY_BUTTON_CLASS,
  MODAL_SECONDARY_BUTTON_CLASS,
} from '@/components/modals/modal-styles';
import PageLayout from '@/components/PageLayout';

interface PlayErrorViewProps {
  error: string;
  onBack: () => void;
  onRetry: () => void;
}

export function PlayErrorView({ error, onBack, onRetry }: PlayErrorViewProps) {
  const message =
    error === '缺少必要参数'
      ? '缺少播放目标参数，请从搜索结果、收藏或历史记录重新进入。'
      : '请检查网络连接或稍后重试。';

  return (
    <PageLayout activePath='/play'>
      <div className='flex h-full items-center justify-center'>
        <LoadingStatePanel
          icon={<AlertTriangle />}
          tone='red'
          title={error}
          message={message}
        >
          <div className='flex items-center justify-center gap-3'>
            <button
              type='button'
              onClick={onBack}
              className={`gap-1.5 ${MODAL_SECONDARY_BUTTON_CLASS}`}
            >
              <ArrowLeft className='h-4 w-4' />
              返回前页
            </button>
            <button
              type='button'
              onClick={onRetry}
              className={`gap-1.5 ${MODAL_PRIMARY_BUTTON_CLASS}`}
            >
              <RefreshCw className='h-4 w-4' />
              重新尝试
            </button>
          </div>
        </LoadingStatePanel>
      </div>
    </PageLayout>
  );
}
