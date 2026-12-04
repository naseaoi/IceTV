import {
  POSTER_GRID_CLASS,
  POSTER_VIRTUAL_GRID_LAYOUT,
  POSTER_VIRTUAL_GRID_WITH_SUBTITLE_LAYOUT,
} from '@/components/poster-grid-layout';

export const DOUBAN_PAGE_SIZE = 25;

// 首屏骨架按整行铺满视口：72 是 3、4、6、8、9 列的公倍数，5、7 列的残行也远在视口之下；
// 骨架网格限高一屏，列数再多也看不到最后一行的缺口
export const DOUBAN_SKELETON_COUNT = 72;
export const DOUBAN_SKELETON_CLIP_CLASS = 'max-h-[100svh] overflow-hidden';

export const DOUBAN_GRID_WRAPPER_CLASS = 'px-0';

export const DOUBAN_GRID_CLASS = POSTER_GRID_CLASS;

export const DOUBAN_GRID_ITEM_CLASS = 'w-full';

export const DOUBAN_GRID_LAYOUT = POSTER_VIRTUAL_GRID_LAYOUT;

export const DOUBAN_GRID_WITH_SUBTITLE_LAYOUT =
  POSTER_VIRTUAL_GRID_WITH_SUBTITLE_LAYOUT;
