import { Star } from 'lucide-react';

import SkeletonText from '@/components/SkeletonText';
import Spinner from '@/components/Spinner';
import {
  liveHealthDescription,
  LiveLineHealthBadge,
} from '@/features/live/components/LiveLineHealthBadge';
import type { LiveChannelGroup } from '@/features/live/lib/liveChannelGroups';
import type { LiveChannel } from '@/features/live/types';

const LIVE_CHANNEL_ACTIONS_CLASS = 'flex min-h-9 min-w-0 items-center gap-2';

export function LiveChannelActionsSkeleton() {
  return (
    <div className={LIVE_CHANNEL_ACTIONS_CLASS}>
      <SkeletonText className='text-xs' barClassName='h-2.5 w-24 rounded' />
    </div>
  );
}

export function LiveChannelActions({
  group,
  currentLine,
  onSelectLine,
  favorited,
  favoriteReady,
  favoriteLoading = false,
  onFavorite,
}: {
  group: LiveChannelGroup;
  currentLine: LiveChannel;
  onSelectLine: (line: LiveChannel) => void;
  favorited: boolean;
  favoriteReady: boolean;
  favoriteLoading?: boolean;
  onFavorite: () => void;
}) {
  return (
    <div className={LIVE_CHANNEL_ACTIONS_CLASS}>
      <div className='flex min-w-0 items-center gap-1 overflow-x-auto py-1'>
        {group.lines.length === 1 ? (
          <span className='text-xs text-gray-500 dark:text-gray-400'>
            <LiveLineHealthBadge line={currentLine} />
          </span>
        ) : (
          group.lines.map((line, index) => (
            <button
              type='button'
              key={line.id}
              onClick={() => onSelectLine(line)}
              aria-pressed={line.id === currentLine.id}
              title={liveHealthDescription(line)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors ${line.id === currentLine.id ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300' : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700'}`}
            >
              <LiveLineHealthBadge line={line} dotOnly />
              线路 {index + 1}
            </button>
          ))
        )}
      </div>
      <button
        type='button'
        title={favorited ? '取消收藏' : '收藏频道'}
        aria-label={
          !favoriteReady
            ? favoriteLoading
              ? '正在读取收藏状态'
              : '重试收藏状态'
            : favorited
              ? '取消收藏当前频道'
              : '收藏当前频道'
        }
        aria-busy={favoriteLoading}
        aria-pressed={favorited}
        disabled={favoriteLoading}
        onClick={onFavorite}
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-gray-100 disabled:opacity-50 dark:hover:bg-gray-800 ${favorited ? 'text-amber-600 dark:text-amber-400' : 'text-gray-500 dark:text-gray-400'}`}
      >
        {!favoriteReady ? (
          favoriteLoading ? (
            <Spinner className='h-4 w-4' />
          ) : (
            <Star className='h-4 w-4' />
          )
        ) : (
          <Star className={`h-4 w-4 ${favorited ? 'fill-current' : ''}`} />
        )}
      </button>
    </div>
  );
}
