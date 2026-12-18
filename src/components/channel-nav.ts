import {
  getCustomCategoryHref,
  getCustomCategoryName,
} from '@/features/douban/lib/custom-categories';
import type { RuntimeConfig } from '@/lib/runtime-config';

export const LIVE_ROUTE = '/live';
export const LIST_PLAZA_ROUTE = '/lists';

export type ChannelItem = { label: string; href: string };

// 首页与各内容频道，桌面顶栏与移动端频道条共用；「我的」在头像菜单与底部标签栏
export function getChannelItems(runtimeConfig?: RuntimeConfig): ChannelItem[] {
  const items: ChannelItem[] = [
    { label: '首页', href: '/' },
    { label: '电影', href: '/douban?type=movie' },
    { label: '剧集', href: '/douban?type=tv' },
    { label: '动漫', href: '/douban?type=anime' },
    { label: '综艺', href: '/douban?type=show' },
  ];

  const categories = runtimeConfig?.CUSTOM_CATEGORIES ?? [];
  const sourceChannelNames = new Set<string>();
  for (const category of categories) {
    if (category.channel) {
      const label = getCustomCategoryName(category);
      if (category.type === 'source') {
        if (sourceChannelNames.has(label)) continue;
        sourceChannelNames.add(label);
      }
      items.push({
        label,
        href: getCustomCategoryHref(category),
      });
    }
  }
  // 合并入口：未独立显示的精选分类与源站浏览
  if (
    categories.some((category) => !category.channel) ||
    runtimeConfig?.SOURCE_BROWSE_AVAILABLE
  ) {
    items.push({ label: '分类', href: '/douban?type=custom' });
  }
  items.push({ label: '片单', href: LIST_PLAZA_ROUTE });
  if (runtimeConfig?.ENABLE_LIVE_ENTRY) {
    items.push({ label: '直播', href: LIVE_ROUTE });
  }

  return items;
}

// 带频道条的页面：首页、豆瓣分类页与片单广场
export function isChannelPath(path: string): boolean {
  return (
    path === '/' || path.startsWith('/douban') || path === LIST_PLAZA_ROUTE
  );
}

// 分类页的筛选参数不在 pathname 中，靠页面传入的 activePath 区分类型
export function isNavItemActive(
  href: string,
  pathname: string,
  activePath: string,
): boolean {
  if (href === '/')
    return pathname === '/' || pathname === '/continue-watching';
  if (href.startsWith('/douban')) {
    if (pathname !== '/douban') return false;
    const target = new URLSearchParams(href.split('?')[1]);
    const active = new URLSearchParams(activePath.split('?')[1]);
    return (
      target.get('type') === active.get('type') &&
      target.get('c') === active.get('c')
    );
  }
  // 片单详情归属创建者，不高亮广场
  if (href === LIST_PLAZA_ROUTE) return pathname === LIST_PLAZA_ROUTE;
  return pathname.startsWith(href);
}

// 桌面顶栏放不下时从末尾收进「更多」，放得下时不显示「更多」；至少保留首页
export function getVisibleNavCount(
  itemWidths: number[],
  moreWidth: number,
  gap: number,
  available: number,
): number {
  const total =
    itemWidths.reduce((sum, width) => sum + width, 0) +
    gap * Math.max(0, itemWidths.length - 1);
  if (total <= available) return itemWidths.length;
  let used = moreWidth;
  let count = 0;
  for (const width of itemWidths) {
    if (used + gap + width > available) break;
    used += gap + width;
    count += 1;
  }
  return Math.max(1, count);
}
