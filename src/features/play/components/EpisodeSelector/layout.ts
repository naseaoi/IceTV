import {
  PLAYER_PANEL_INSET_CLASS,
  PLAYER_PANEL_SURFACE_CLASS,
} from '@/components/PlayerPanelTabBar';

// 详情骨架与真实组件共用的布局尺寸
// 顶部对齐，避免右侧内容变高时把封面拉伸变形
// 两端同尺寸：右侧标题、元数据、评分与操作的总高度约等于该封面高度，底边才能对齐
export const INFO_COVER_CLASS = 'aspect-[2/3] w-28 self-start';
export const DESKTOP_INFO_COVER_LARGE_CLASS = 'aspect-[2/3] w-36 self-start';
export const INFO_RATING_TEXT_CLASS = 'text-[15px] font-semibold tabular-nums';
// 360px 手机上这一行只有约 160px，加宽间距或文案会截断内容
// 星形图标框底留白约等于 1em 行高文字的基线下留白，底边对齐即星尖落在文字基线上
export const INFO_RATING_LINE_CLASS =
  'flex h-5 min-w-0 items-end gap-1 leading-none';
export const INFO_DOUBAN_LINK_CLASS =
  'text-gray-500 transition-colors hover:text-gray-900 dark:text-gray-400 dark:hover:text-white';
export const INFO_META_LINE_CLASS =
  'truncate text-[13px] leading-5 text-gray-600 dark:text-gray-300';
export const INFO_HEADER_ROW_CLASS = 'flex min-w-0 gap-4';
export const INFO_HEADER_TEXT_CLASS =
  'flex min-w-0 flex-1 flex-col justify-between gap-2';
// 大封面旁行数相同但高度更多，加宽行距分摊余量，避免评分与操作之间留出空白
export const INFO_TITLE_BLOCK_CLASS = 'min-w-0 space-y-1.5';
export const INFO_TITLE_BLOCK_LARGE_CLASS = 'min-w-0 space-y-3';
export const INFO_CREDITS_CLASS =
  'grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px] leading-5';
// 操作与元数据同为无底色文字，悬停才显出底色；行左移内边距让首个图标与上方文字左缘对齐
export const INFO_ACTION_ROW_CLASS =
  '-ml-2.5 flex min-w-0 flex-wrap items-center gap-0.5';
export const INFO_ACTION_BUTTON_CLASS =
  'inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs text-gray-600 transition-colors hover:bg-gray-900/[0.05] hover:text-gray-900 dark:text-gray-300 dark:hover:bg-white/[0.07] dark:hover:text-white';
// 开启下载后操作按钮增多，改为纯图标排成一行；分数与下载进度仍跟在图标后
export const INFO_ACTION_ICON_ROW_CLASS =
  '-ml-1.5 flex min-w-0 items-center gap-0.5';
export const INFO_ACTION_ICON_BUTTON_CLASS =
  'inline-flex h-7 min-w-[1.75rem] shrink-0 items-center justify-center gap-1 rounded-full px-1.5 text-xs text-gray-600 transition-colors hover:bg-gray-900/[0.05] hover:text-gray-900 dark:text-gray-300 dark:hover:bg-white/[0.07] dark:hover:text-white';

// 桌面详情与选集同在一个滚动容器内按内容自然排布；选集标题与分页吸顶，
// 所以容器不能加顶部渐隐遮罩，否则吸顶条也会被淡出
export const DESKTOP_DETAIL_SCROLL_CLASS =
  'relative min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden';
export const DESKTOP_INFO_BODY_CLASS = `relative flex min-w-0 flex-col gap-4 pb-5 pt-5 ${PLAYER_PANEL_INSET_CLASS}`;

// 面板外框与窄屏操作行：路由 loading 与真实面板共用，导航提交到页面首帧之间不跳动
export const EPISODE_SELECTOR_ROOT_CLASS =
  '-mx-4 flex h-full flex-col overflow-hidden px-4 md:mx-0 md:ml-1 md:px-0';
export const MOBILE_PANEL_CLASS = 'flex min-h-0 flex-1 flex-col md:hidden';
export const MOBILE_ACTION_ROW_CLASS =
  'scrollbar-hide -mx-4 flex shrink-0 items-center gap-1.5 overflow-x-auto px-4 py-1';
export const MOBILE_ICON_BUTTON_CLASS =
  'flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800';
export const MOBILE_ACTION_BUTTON_CLASS =
  'flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-gray-900/[0.05] px-3 text-xs text-gray-700 transition-colors active:bg-gray-900/[0.09] dark:bg-white/[0.06] dark:text-gray-200 dark:active:bg-white/[0.1]';
export const MOBILE_INFO_SURFACE_CLASS = `mt-3 flex min-h-0 flex-1 flex-col ${PLAYER_PANEL_SURFACE_CLASS}`;
export const DESKTOP_PANEL_CLASS = `relative isolate hidden min-h-0 flex-1 flex-col md:flex ${PLAYER_PANEL_SURFACE_CLASS}`;
