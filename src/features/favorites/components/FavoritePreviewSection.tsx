'use client';

import { AlertCircle, LibraryBig } from 'lucide-react';
import Link from 'next/link';

import { ListEmptyState } from '@/components/ListState';
import {
  HOME_POSTER_CARD_CLASS,
  POSTER_CARD_TITLE_ROW_CLASS,
  POSTER_DASHED_SLOT_CLASS,
} from '@/components/poster-card-layout';
import ScrollableRow from '@/components/ScrollableRow';
import VideoCard from '@/components/VideoCard';
import {
  FavoritePreviewSkeleton,
  FavoriteShelfEmpty,
} from '@/features/favorites/components/FavoritePreviewSkeleton';
import type { FavoriteItem } from '@/features/favorites/types';
import { FAVORITE_PREVIEW_LIMIT } from '@/lib/favorites-count';

function FavoriteShelfEnd({ total }: { total: number }) {
  return (
    <div className={HOME_POSTER_CARD_CLASS}>
      <Link
        href='/me/favorites'
        className={`${POSTER_DASHED_SLOT_CLASS} group flex w-full flex-col items-center justify-center gap-2 text-center transition hover:border-gray-400 hover:bg-gray-100/80 dark:hover:border-white/20 dark:hover:bg-white/[0.04]`}
      >
        <LibraryBig
          aria-hidden='true'
          className='h-5 w-5 text-gray-400 transition group-hover:text-gray-700 dark:text-gray-500 dark:group-hover:text-gray-200'
        />
        <span className='text-xs text-gray-600 dark:text-gray-300 sm:text-sm'>
          全部收藏
          <span className='ml-1 tabular-nums text-gray-400 dark:text-gray-500'>
            {total}
          </span>
        </span>
      </Link>
    </div>
  );
}

function FavoriteShelfError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div
      role='alert'
      aria-label={message}
      title={message}
      className={HOME_POSTER_CARD_CLASS}
    >
      <div
        className={`${POSTER_DASHED_SLOT_CLASS} flex flex-col items-center justify-center gap-2 px-2 text-center`}
      >
        <ListEmptyState label='加载失败' icon={<AlertCircle />} />
        <button
          type='button'
          onClick={onRetry}
          className='rounded-lg px-3 py-1 text-sm text-brand-600 hover:bg-brand-500/10 dark:text-brand-400'
        >
          重试
        </button>
      </div>
      <p aria-hidden='true' className={POSTER_CARD_TITLE_ROW_CLASS}>
        &nbsp;
      </p>
    </div>
  );
}

export function FavoritePreviewSection({
  items,
  total,
  loading,
  skeletonCount = 0,
  error,
  onRetry,
}: {
  items: FavoriteItem[];
  total: number;
  loading: boolean;
  skeletonCount?: number;
  error: string | null;
  onRetry: () => void;
}) {
  if (loading && items.length === 0) {
    return <FavoritePreviewSkeleton count={skeletonCount} />;
  }

  if (!error && items.length === 0) return <FavoriteShelfEmpty />;

  return (
    <ScrollableRow>
      {error && <FavoriteShelfError message={error} onRetry={onRetry} />}
      {items.slice(0, FAVORITE_PREVIEW_LIMIT).map((item, index) => (
        <div key={item.id + item.source} className={HOME_POSTER_CARD_CLASS}>
          <VideoCard
            query={item.search_title}
            {...item}
            from='favorite'
            type={item.episodes > 1 ? 'tv' : ''}
            priority={index < 4}
          />
        </div>
      ))}
      {items.length > 0 && <FavoriteShelfEnd total={total} />}
    </ScrollableRow>
  );
}
