'use client';

import { ChevronLeft, MessageSquareText, Trash2 } from 'lucide-react';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';

import { useAuthSession } from '@/components/AuthProvider';
import { ListEmptyState, ListLoadingState } from '@/components/ListState';
import Spinner from '@/components/Spinner';
import { getPersistedEpisodeId } from '@/features/play/lib/danmaku/episode-storage';
import { ExternalDanmakuContext } from '@/features/play/lib/danmaku/external-context';
import {
  deleteUserDanmaku,
  fetchMyUserDanmaku,
  USER_DANMAKU_SENT_EVENT,
} from '@/features/play/lib/danmaku/user-client';
import { useListLayoutMotion } from '@/hooks/useListLayoutMotion';
import { usePagedQuery } from '@/hooks/usePagedQuery';
import { buildUserDanmakuKey } from '@/lib/user-danmaku';
import { getErrorMessage, isAbortError } from '@/lib/user-facing-error';

interface MyDanmakuListProps {
  source: string;
  videoId: string;
  episodeIndex: number;
  scopeKey: string;
  // 绑定的弹幕集变化后递增，触发重新拉取
  refreshToken: number;
  onDeleted?: () => void;
  onBack: () => void;
}

// 加载与空状态共用同一留白，切换时高度不变
const STATE_CLASS = 'shrink-0 py-6';

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, '0')}`;
}

// 弹幕面板的二级视图，占满面板高度，不挤占弹幕匹配区。
export function MyDanmakuList({
  source,
  videoId,
  episodeIndex,
  scopeKey,
  refreshToken,
  onDeleted,
  onBack,
}: MyDanmakuListProps) {
  const externalDanmakuEnabled = useContext(ExternalDanmakuContext);
  const { session } = useAuthSession();
  const profileId =
    session.status === 'authenticated' ? session.profileId : null;
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState('');
  const keyRef = useRef<string | null>(null);
  const fetchPage = useCallback(
    async (cursor: string | undefined, signal: AbortSignal) => {
      const episodeId = externalDanmakuEnabled
        ? await getPersistedEpisodeId(source, videoId, episodeIndex)
        : null;
      const key = buildUserDanmakuKey(episodeId, scopeKey);
      if (!signal.aborted) keyRef.current = key;
      return fetchMyUserDanmaku(key, cursor, signal);
    },
    [source, videoId, episodeIndex, scopeKey, externalDanmakuEnabled],
  );
  const {
    data,
    currentData,
    initialLoading,
    refreshing,
    loadingMore,
    error: queryError,
    retry,
    loadMore,
    refresh,
    updateData,
  } = usePagedQuery({
    // 换集或重新绑定时立即隔离旧集，防止管理操作作用于旧列表。
    scopeKey: JSON.stringify([
      profileId,
      source,
      videoId,
      episodeIndex,
      scopeKey,
      refreshToken,
      externalDanmakuEnabled,
    ]),
    queryKey: 'mine',
    enabled: profileId !== null,
    fetchPage,
    getItemKey: (item) => item.id,
  });
  const items = data?.items ?? [];
  const containerRef = useListLayoutMotion<HTMLUListElement>(
    items.map((item) => item.id),
  );
  const error = mutationError || (queryError ? '弹幕加载失败，请重试' : '');
  const empty =
    items.length === 0 && !currentData?.nextCursor && !initialLoading && !error;

  useEffect(() => {
    keyRef.current = null;
    setMutationError('');
  }, [source, videoId, episodeIndex, scopeKey, refreshToken, profileId]);
  useEffect(() => {
    const onSent = (event: Event) => {
      if ((event as CustomEvent<string>).detail === keyRef.current) refresh();
    };
    window.addEventListener(USER_DANMAKU_SENT_EVENT, onSent);
    return () => window.removeEventListener(USER_DANMAKU_SENT_EVENT, onSent);
  }, [refresh]);

  const remove = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    setMutationError('');
    try {
      await deleteUserDanmaku(id);
      updateData(
        (previous) =>
          previous && {
            ...previous,
            items: previous.items.filter((item) => item.id !== id),
          },
      );
      onDeleted?.();
    } catch (err) {
      if (!isAbortError(err))
        setMutationError(getErrorMessage(err, '删除失败，请重试'));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className='flex min-h-0 flex-1 flex-col gap-2'>
      <div className='flex min-h-9 shrink-0 items-center gap-1'>
        <button
          type='button'
          aria-label='返回弹幕设置'
          onClick={onBack}
          className='-ml-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60 dark:text-gray-400 dark:hover:bg-gray-700/40 dark:hover:text-gray-100'
        >
          <ChevronLeft aria-hidden='true' className='h-4 w-4' />
        </button>
        <h3 className='text-[15px] font-semibold text-gray-900 dark:text-gray-50'>
          我的弹幕
        </h3>
      </div>
      {error && (
        <p role='alert' className='shrink-0 text-xs text-red-500'>
          {error}
          {queryError && (
            <button type='button' onClick={retry} className='ml-2 underline'>
              重试
            </button>
          )}
        </p>
      )}
      <div className='flex min-h-0 flex-1 flex-col overflow-y-auto'>
        {initialLoading && <ListLoadingState className={STATE_CLASS} />}
        {empty && (
          <ListEmptyState
            className={STATE_CLASS}
            icon={<MessageSquareText />}
            label='本集还没有发送过弹幕'
          />
        )}
        <ul
          aria-label='我发送的弹幕'
          aria-busy={refreshing || undefined}
          inert={refreshing || undefined}
          ref={containerRef}
          className='relative'
        >
          {items.map((item) => (
            <li
              key={item.id}
              data-list-motion-key={String(item.id)}
              className='flex items-center gap-3 rounded-lg py-1 pl-2.5 pr-1 hover:bg-gray-900/[0.04] dark:hover:bg-white/[0.05]'
            >
              <span className='w-10 shrink-0 text-xs tabular-nums text-gray-400 dark:text-gray-500'>
                {formatTime(item.time)}
              </span>
              <span className='min-w-0 flex-1 truncate text-sm text-gray-800 dark:text-gray-200'>
                {item.text}
              </span>
              <button
                type='button'
                aria-label={`删除弹幕：${item.text}`}
                disabled={deletingId !== null}
                onClick={() => void remove(item.id)}
                className='flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-gray-900/[0.06] hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.08]'
              >
                <Trash2 aria-hidden='true' className='h-3.5 w-3.5' />
              </button>
            </li>
          ))}
        </ul>
        {currentData?.nextCursor && !refreshing && !queryError && (
          <button
            type='button'
            disabled={loadingMore}
            onClick={loadMore}
            className='shrink-0 self-center py-2 text-xs text-gray-500 disabled:opacity-50'
          >
            {loadingMore ? (
              <Spinner label='加载中' className='h-4 w-4' />
            ) : (
              '加载更多'
            )}
          </button>
        )}
      </div>
    </section>
  );
}
