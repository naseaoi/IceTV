import type { ResumeGroupIdentity } from '@/lib/episode-groups';

// 追更条目：服务端只给事实，与「今天」相关的文案在客户端按本地时区计算
export interface TrackingCalendarItem {
  key: string;
  source: string;
  id: string;
  title: string;
  searchTitle: string;
  year: string;
  cover: string;
  origin: 'record' | 'favorite';
  // 1 起的当前集与总集数；收藏没有观看进度时为 null
  episodeIndex: number | null;
  totalEpisodes: number | null;
  hasUpdate: boolean;
  updateDetectedAt: number | null;
  // Bangumi 日历命中时的播出星期，1 为周一
  airWeekday: number | null;
  sourceName: string;
  // 源站明确标为连载中；只有播放记录带作品状态
  ongoing: boolean;
  // 用户手动开启过追更（显式开关，非默认值）
  trackingPinned: boolean;
  // 最近一次保存时间，用于没有更新与播出日的作品排序
  activityAt: number;
  // 播放记录的续播位置；收藏没有观看进度时为 null
  resume: TrackingResume | null;
}

export interface TrackingResume {
  // 0 起的真实集索引
  episodeIndex: number;
  group?: ResumeGroupIdentity;
  playTime: number;
  totalTime: number;
}

// 服务端首屏结果，供客户端判断是否需要重新验证
export interface TrackingListSeed {
  items: TrackingCalendarItem[];
  // false 表示日历未在等待上限内返回，播出日可能缺失
  complete: boolean;
  // 0 表示没有完成查询
  fetchedAt: number;
}

export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const WEEKDAY_LABELS: Record<Weekday, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

export function toWeekday(date: Date): Weekday {
  const day = date.getDay();
  return (day === 0 ? 7 : day) as Weekday;
}

function isWeekday(value: number | null): value is Weekday {
  return value !== null && Number.isInteger(value) && value >= 1 && value <= 7;
}

// 追更开关缺省开启，状态未知的电影、完结旧剧与收藏也会开着；列表只收有证据仍在更新的作品：
// 已发现新集、有可靠播出日、源站明确连载中，或用户手动开启。更新发现时间不是播出时间，不据此推测星期
export function isTrackingListItem(item: TrackingCalendarItem): boolean {
  return (
    item.hasUpdate ||
    isWeekday(item.airWeekday) ||
    item.ongoing ||
    item.trackingPinned
  );
}

// 顺序不依赖「今天」，服务端与客户端渲染一致：有更新在前，其次按周一到周日，其余按最近观看
export function sortTrackingList(
  items: TrackingCalendarItem[],
): TrackingCalendarItem[] {
  const weekdayRank = (item: TrackingCalendarItem) =>
    isWeekday(item.airWeekday) ? item.airWeekday : 8;
  return [...items].sort((a, b) => {
    if (a.hasUpdate !== b.hasUpdate) return a.hasUpdate ? -1 : 1;
    if (a.hasUpdate) {
      const updatedDiff = (b.updateDetectedAt ?? 0) - (a.updateDetectedAt ?? 0);
      if (updatedDiff !== 0) return updatedDiff;
    } else {
      const weekdayDiff = weekdayRank(a) - weekdayRank(b);
      if (weekdayDiff !== 0) return weekdayDiff;
      const activityDiff = b.activityAt - a.activityAt;
      if (activityDiff !== 0) return activityDiff;
    }
    return a.title.localeCompare(b.title, 'zh-CN');
  });
}

export interface TrackingStatus {
  tone: 'update' | 'today' | 'scheduled';
  label: string;
}

// today 为 null 时（服务端与水合前）只给出星期，避免与客户端时区不一致
export function getTrackingStatus(
  item: TrackingCalendarItem,
  today: Weekday | null,
): TrackingStatus | null {
  if (item.hasUpdate) return { tone: 'update', label: '有更新' };
  if (!isWeekday(item.airWeekday)) return null;
  if (today !== null) {
    const distance = (item.airWeekday - today + 7) % 7;
    if (distance === 0) return { tone: 'today', label: '今天更新' };
    if (distance === 1) return { tone: 'scheduled', label: '明天更新' };
  }
  return {
    tone: 'scheduled',
    label: `${WEEKDAY_LABELS[item.airWeekday]}更新`,
  };
}
