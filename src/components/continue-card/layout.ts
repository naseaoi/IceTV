import {
  HOME_POSTER_CARD_CLASS,
  POSTER_CARD_COVER_CLASS,
  POSTER_CARD_SUBTITLE_ROW_CLASS,
  POSTER_CARD_TITLE_ROW_CLASS,
} from '@/components/poster-card-layout';

// ContinueCard 与其骨架共用的几何类，沿用海报卡尺寸，与首页其他海报横排对齐；改尺寸只改这里

// 横排滚动用首页海报卡宽度，网格页铺满所在格子
export const CONTINUE_CARD_CLASS = HOME_POSTER_CARD_CLASS;

export const CONTINUE_CARD_FLUID_CLASS = 'w-full';

export const CONTINUE_CARD_COVER_CLASS = POSTER_CARD_COVER_CLASS;

export const CONTINUE_CARD_TITLE_ROW_CLASS = POSTER_CARD_TITLE_ROW_CLASS;

export const CONTINUE_CARD_META_ROW_CLASS = POSTER_CARD_SUBTITLE_ROW_CLASS;
