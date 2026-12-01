import { render } from '@testing-library/react';

import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import HomePosterCardSkeleton from '@/components/HomePosterCardSkeleton';
import {
  POSTER_CARD_FIXED_TITLE_ROW_CLASS,
  POSTER_CARD_SUBTITLE_ROW_CLASS,
  POSTER_CARD_TITLE_ROW_CLASS,
} from '@/components/poster-card-layout';
import {
  POSTER_VIRTUAL_GRID_LAYOUT,
  POSTER_VIRTUAL_GRID_WITH_SUBTITLE_LAYOUT,
} from '@/components/poster-grid-layout';
import { SKELETON_TEXT_STRUT } from '@/components/SkeletonText';
import { VideoCardTitle } from '@/components/video-card/VideoCardTitle';
import {
  DOUBAN_GRID_LAYOUT,
  DOUBAN_GRID_WITH_SUBTITLE_LAYOUT,
} from '@/features/douban/lib/grid-layout';

const classes = (value: string) => value.split(' ');

function cardRows(container: HTMLElement) {
  return container.firstElementChild?.firstElementChild?.children;
}

describe('HomePosterCardSkeleton', () => {
  it('标题行与 VideoCardTitle 共用同一几何类，并由文字行高撑开', () => {
    const { container: real } = render(<VideoCardTitle title='测试影片' />);
    const { container } = render(<HomePosterCardSkeleton />);
    const titleRow = cardRows(container)?.[1];

    expect(real.querySelector('[data-video-card-title]')).toHaveClass(
      ...classes(POSTER_CARD_TITLE_ROW_CLASS),
    );
    expect(titleRow).toHaveClass(...classes(POSTER_CARD_TITLE_ROW_CLASS));
    expect(titleRow?.textContent).toBe(SKELETON_TEXT_STRUT);
    expect(container.querySelectorAll('.skeleton')).toHaveLength(2);
    expect(container.querySelector('.skeleton .skeleton')).toBeNull();
  });

  it('poster 变体沿用 PosterCard 的固定标题行', () => {
    const { container } = render(<HomePosterCardSkeleton variant='poster' />);
    expect(cardRows(container)?.[1]).toHaveClass(
      ...classes(POSTER_CARD_FIXED_TITLE_ROW_CLASS),
    );
  });

  it('副标题行与历史、排行卡片共用几何类', () => {
    const { container } = render(
      <HomePosterCardSkeleton className='w-full' subtitle />,
    );

    expect(container.firstElementChild).toHaveClass('w-full');
    expect(cardRows(container)?.[1]).toHaveClass(
      ...classes(POSTER_CARD_TITLE_ROW_CLASS),
    );
    expect(cardRows(container)?.[2]).toHaveClass(
      ...classes(POSTER_CARD_SUBTITLE_ROW_CLASS),
    );
    expect(container.querySelectorAll('.skeleton')).toHaveLength(3);
    expect(container.querySelector('.skeleton .skeleton')).toBeNull();
  });

  it('分类骨架与虚拟网格布局在有无副标题时均与共享常量对齐', () => {
    const { container: plain } = render(<DoubanCardSkeleton />);
    expect(cardRows(plain)?.[1]).toHaveClass(
      ...classes(POSTER_CARD_FIXED_TITLE_ROW_CLASS),
    );
    expect(cardRows(plain)?.[2]).toBeUndefined();
    expect(DOUBAN_GRID_LAYOUT).toBe(POSTER_VIRTUAL_GRID_LAYOUT);

    const { container: withSub } = render(<DoubanCardSkeleton subtitle />);
    expect(cardRows(withSub)?.[1]).toHaveClass(
      ...classes(POSTER_CARD_TITLE_ROW_CLASS),
    );
    expect(cardRows(withSub)?.[2]).toHaveClass(
      ...classes(POSTER_CARD_SUBTITLE_ROW_CLASS),
    );
    expect(DOUBAN_GRID_WITH_SUBTITLE_LAYOUT).toBe(
      POSTER_VIRTUAL_GRID_WITH_SUBTITLE_LAYOUT,
    );
  });
});
