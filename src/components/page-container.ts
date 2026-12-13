// 顶栏与页面内容共用的水平容器，保证导航与内容左边缘对齐
export const PAGE_CONTAINER_CLASS =
  'mx-auto w-full max-w-[1680px] px-4 sm:px-8 xl:px-12';

// PageLayout 的导航与安全区之外的可用视口；频道页额外顶栏由外壳提供。
export const PAGE_VIEWPORT_CLASS =
  'flex min-h-[calc(100dvh-6.5rem-var(--page-channel-header-height,0rem)-env(safe-area-inset-top)-env(safe-area-inset-bottom))] flex-col md:min-h-[calc(100dvh-4rem-env(safe-area-inset-bottom))]';
