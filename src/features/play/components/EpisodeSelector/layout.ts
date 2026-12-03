import { PLAYER_PANEL_INSET_CLASS } from '@/components/PlayerPanelTabBar';

// 详情骨架与真实组件共用的布局尺寸
// 顶部对齐，避免右侧内容变高时把封面拉伸变形
export const INFO_COVER_CLASS = 'aspect-[2/3] w-24 self-start xl:w-[6.5rem]';
export const INFO_RATING_TEXT_CLASS = 'text-[15px] font-semibold tabular-nums';
// 星形图标框底留白约等于 1em 行高文字的基线下留白，底边对齐即星尖落在文字基线上
export const INFO_RATING_LINE_CLASS =
  'flex h-5 min-w-0 items-end gap-1.5 leading-none detail-tall:justify-center';

// 桌面详情页：头部 / 简介 / 选集三行，简介与选集按内容高度均分剩余空间。
// 头部是尺寸容器（容器名 play-detail，`detail-tall:` 变体在 tailwind.config.ts 按其高度生效），
// 尺寸包含使头部内容不参与行高计算，所以头部行的下限必须容纳左图右文版式的全部内容。
export const DESKTOP_MAIN_GRID_CLASS =
  'grid min-h-0 min-w-0 flex-1 overflow-hidden';
// 不分页：头部吃掉剩余高度，封面随之放大，高度足够时切成居中大海报
export const DESKTOP_MAIN_GRID_ELASTIC_ROWS_CLASS =
  'grid-rows-[minmax(14rem,1fr)_minmax(0,auto)_minmax(0,auto)]';
// 分页：各页集数与标题长度不同，翻页会改变选集高度；头部固定，余量留在选集下方，翻页时头部不跳动
export const DESKTOP_MAIN_GRID_FIXED_ROWS_CLASS =
  'grid-rows-[14rem_minmax(0,auto)_minmax(0,auto)] content-start';

export const DESKTOP_INFO_HEADER_CLASS = `flex min-h-0 min-w-0 flex-col justify-center pb-3 pt-5 [container-name:play-detail] [container-type:size] ${PLAYER_PANEL_INSET_CLASS}`;
export const INFO_HEADER_ROW_CLASS =
  'flex min-w-0 gap-4 detail-tall:min-h-0 detail-tall:flex-1 detail-tall:flex-col detail-tall:items-center detail-tall:justify-center';
// 高度单位只在桌面详情头部容器内有意义，移动端仍用 INFO_COVER_CLASS
export const DESKTOP_INFO_COVER_CLASS =
  'aspect-[2/3] h-[clamp(9rem,100cqh,min(16rem,66cqw))] self-start detail-tall:h-auto detail-tall:max-h-[22rem] detail-tall:min-h-0 detail-tall:flex-1 detail-tall:basis-0 detail-tall:self-center';
export const INFO_HEADER_TEXT_CLASS =
  'flex min-w-0 flex-1 flex-col justify-between gap-2 detail-tall:w-full detail-tall:flex-none detail-tall:text-center';
