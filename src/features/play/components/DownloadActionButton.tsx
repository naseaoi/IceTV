'use client';

import { Download, X } from 'lucide-react';
import { useState } from 'react';

import ConfirmModal from '@/components/modals/ConfirmModal';
import type { VodDownloadControl } from '@/features/play/hooks/useVodDownload';

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)}GB`;
  return `${Math.max(0, Math.round(bytes / 1024 ** 2))}MB`;
}

// 详情操作行的下载按钮；下载中显示进度，再次点击确认后取消
export function DownloadActionButton({
  download,
  className,
  iconOnly = false,
}: {
  download: VodDownloadControl;
  className: string;
  iconOnly?: boolean;
}) {
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const { state } = download;
  const progressText =
    state.status === 'preparing'
      ? '准备中'
      : state.status === 'downloading'
        ? state.percent !== null
          ? `${state.percent}%`
          : formatBytes(state.bytes)
        : '';
  const Icon = state.status === 'idle' ? Download : X;

  return (
    <>
      <button
        type='button'
        aria-label={
          state.status === 'idle' ? '下载当前集' : `取消下载（${progressText}）`
        }
        title={
          state.status === 'idle' ? '下载当前集' : `取消下载（${progressText}）`
        }
        className={className}
        onClick={() =>
          state.status === 'idle' ? download.start() : setConfirmingCancel(true)
        }
      >
        <Icon
          aria-hidden='true'
          className='h-3.5 w-3.5 text-gray-500 dark:text-gray-400'
        />
        {state.status === 'idle' ? (
          !iconOnly && '下载'
        ) : (
          <span className='tabular-nums'>{progressText}</span>
        )}
      </button>
      <ConfirmModal
        isOpen={confirmingCancel && state.status !== 'idle'}
        title='取消下载？'
        message={`已完成 ${progressText}，取消后需要重新下载。`}
        confirmText='取消下载'
        cancelText='继续下载'
        danger
        onClose={() => setConfirmingCancel(false)}
        onConfirm={() => {
          setConfirmingCancel(false);
          download.cancel();
        }}
      />
    </>
  );
}
