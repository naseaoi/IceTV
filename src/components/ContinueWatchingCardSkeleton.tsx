import {
  CONTINUE_CARD_CLASS,
  CONTINUE_CARD_COVER_CLASS,
  CONTINUE_CARD_FLUID_CLASS,
  CONTINUE_CARD_META_ROW_CLASS,
  CONTINUE_CARD_TITLE_ROW_CLASS,
} from '@/components/continue-card/layout';
import SkeletonText from '@/components/SkeletonText';

export default function ContinueWatchingCardSkeleton({
  fluid = false,
}: {
  fluid?: boolean;
}) {
  return (
    <div
      aria-hidden='true'
      data-continue-skeleton
      className={fluid ? CONTINUE_CARD_FLUID_CLASS : CONTINUE_CARD_CLASS}
    >
      <div className={`skeleton ${CONTINUE_CARD_COVER_CLASS}`} />
      <SkeletonText className={CONTINUE_CARD_TITLE_ROW_CLASS} />
      <SkeletonText
        className={CONTINUE_CARD_META_ROW_CLASS}
        barClassName='h-3 w-1/2 rounded'
      />
    </div>
  );
}
