import HomeRouteLoading from '@/features/home/components/HomeRouteLoading';
import { predictHomeHeroBackdrop } from '@/features/home/lib/home.server';
import { getContinueWatchingSkeletonCount } from '@/lib/continue-watching.server';

export default async function HomeLoading() {
  const [continueWatchingCount, heroBackdrop] = await Promise.all([
    getContinueWatchingSkeletonCount(),
    predictHomeHeroBackdrop(),
  ]);

  return (
    <HomeRouteLoading
      continueWatchingCount={continueWatchingCount}
      heroBackdrop={heroBackdrop}
    />
  );
}
