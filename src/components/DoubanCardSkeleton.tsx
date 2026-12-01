import HomePosterCardSkeleton from '@/components/HomePosterCardSkeleton';

interface DoubanCardSkeletonProps {
  subtitle?: boolean;
}

const DoubanCardSkeleton = ({ subtitle = false }: DoubanCardSkeletonProps) => (
  <HomePosterCardSkeleton
    className='w-full'
    variant={subtitle ? 'video' : 'poster'}
    subtitle={subtitle}
  />
);

export default DoubanCardSkeleton;
