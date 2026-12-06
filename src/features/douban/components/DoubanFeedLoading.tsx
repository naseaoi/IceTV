import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import {
  DOUBAN_GRID_CLASS,
  DOUBAN_SKELETON_CLIP_CLASS,
  DOUBAN_SKELETON_COUNT,
} from '@/features/douban/lib/grid-layout';

export function DoubanFeedLoading({
  subtitle = false,
}: {
  subtitle?: boolean;
}) {
  return (
    <div
      data-douban-feed-loading
      className={`${DOUBAN_GRID_CLASS} ${DOUBAN_SKELETON_CLIP_CLASS}`}
      role='status'
      aria-label='正在加载'
    >
      {Array.from({ length: DOUBAN_SKELETON_COUNT }, (_, index) => (
        <DoubanCardSkeleton key={index} subtitle={subtitle} />
      ))}
    </div>
  );
}
