import { PLAYER_PANEL_INSET_CLASS } from '@/components/PlayerPanelTabBar';
import SkeletonText from '@/components/SkeletonText';
import {
  DESKTOP_INFO_BODY_CLASS,
  DESKTOP_INFO_COVER_LARGE_CLASS,
  INFO_COVER_CLASS,
  INFO_HEADER_ROW_CLASS,
  INFO_HEADER_TEXT_CLASS,
  INFO_META_LINE_CLASS,
  INFO_RATING_LINE_CLASS,
  INFO_RATING_TEXT_CLASS,
  INFO_TITLE_BLOCK_CLASS,
  INFO_TITLE_BLOCK_LARGE_CLASS,
} from '@/features/play/components/EpisodeSelector/layout';

const infoSkeletonLineWidths = [
  'w-full',
  'w-[96%]',
  'w-[92%]',
  'w-[98%]',
  'w-[88%]',
  'w-[94%]',
  'w-[84%]',
  'w-[90%]',
  'w-[72%]',
];

export function InfoTabLoading({
  layout = 'mobile',
  withEpisodes = false,
}: {
  layout?: 'mobile' | 'desktop';
  withEpisodes?: boolean;
}) {
  const desktop = layout === 'desktop';
  const coverClass = !desktop
    ? INFO_COVER_CLASS
    : withEpisodes
      ? INFO_COVER_CLASS
      : DESKTOP_INFO_COVER_LARGE_CLASS;
  const headerRow = (
    <div className={`flex-shrink-0 ${INFO_HEADER_ROW_CLASS}`}>
      <div className={`skeleton flex-shrink-0 rounded-lg ${coverClass}`} />
      <div className={INFO_HEADER_TEXT_CLASS}>
        <div
          className={
            desktop && !withEpisodes
              ? INFO_TITLE_BLOCK_LARGE_CLASS
              : INFO_TITLE_BLOCK_CLASS
          }
        >
          <SkeletonText
            className='text-lg leading-snug'
            barClassName='h-4 w-2/3 rounded-md'
          />
          <SkeletonText
            className={INFO_META_LINE_CLASS}
            barClassName='h-3 w-1/3 rounded'
          />
          <SkeletonText
            className={INFO_META_LINE_CLASS}
            barClassName='h-3 w-1/4 rounded'
          />
          <div className='skeleton h-5 w-1/2 rounded' />
          <div className={INFO_RATING_LINE_CLASS}>
            <SkeletonText
              className={INFO_RATING_TEXT_CLASS}
              barClassName='h-3.5 w-24 rounded'
            />
          </div>
        </div>
        <div className='flex h-7 items-center gap-5'>
          <div className='skeleton h-3.5 w-12 rounded' />
          <div className='skeleton h-3.5 w-14 rounded' />
        </div>
      </div>
    </div>
  );
  const lineWidths =
    desktop && withEpisodes
      ? infoSkeletonLineWidths.slice(0, 3)
      : infoSkeletonLineWidths;
  const lines = (
    <div className='flex min-h-0 flex-col overflow-hidden'>
      {lineWidths.map((widthClass, index) => (
        <SkeletonText
          key={index}
          className='shrink-0 text-[13px] leading-[1.8]'
          barClassName={`h-3.5 rounded ${widthClass}`}
        />
      ))}
    </div>
  );

  return (
    <div
      data-play-detail-skeleton
      className={
        desktop
          ? DESKTOP_INFO_BODY_CLASS
          : `flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-hidden py-5 ${PLAYER_PANEL_INSET_CLASS}`
      }
    >
      {headerRow}
      {lines}
    </div>
  );
}
