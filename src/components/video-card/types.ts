import type { ResumeGroupIdentity } from '@/lib/episode-groups';
import type { SearchResult } from '@/lib/types';

export interface VideoCardProps {
  id?: string;
  source?: string;
  title?: string;
  query?: string;
  poster?: string;
  priority?: boolean;
  episodes?: number;
  source_name?: string;
  source_names?: string[];
  progress?: number;
  resumeTime?: number;
  year?: string;
  from: 'playrecord' | 'favorite' | 'search' | 'douban';
  /** 挂载时是否播放入场动画；搜索结果默认开启，已有骨架占位的分类页关闭 */
  animateEntrance?: boolean;
  currentEpisode?: number;
  hasUpdate?: boolean;
  trackingEnabled?: boolean;
  /** 收藏卡片的追更开关写到哪里；缺省时收藏卡片不提供追更 */
  trackingTarget?: 'record' | 'favorite';
  availableEpisodes?: number;
  /** 播放记录的真实集索引（0-based）；分组源展示集数与真实索引不一致时使用 */
  resumeEpisodeIndex?: number;
  /** 分组源的分组身份；上游更新后据此重新对齐集索引 */
  resumeGroup?: ResumeGroupIdentity;
  douban_id?: number;
  onDelete?: () => void;
  rate?: string;
  /** 当前用户对该作品的评分（1.0–10.0） */
  myRating?: number;
  type?: string;
  isBangumi?: boolean;
  isAggregate?: boolean;
  origin?: 'vod' | 'live';
  aggregateGroup?: SearchResult[];
  /** 经播放页 URL 传递的竖版弱提示 */
  portraitHint?: boolean;
  /** 分类配置提供的父分类与选中子分类标签，不使用竖版提示推断弹幕策略 */
  categoryLabels?: string;
}

export interface VideoCardDisplayConfig {
  showSourceName: boolean;
  showProgress: boolean;
  showPlayButton: boolean;
  showHeart: boolean;
  showCheckCircle: boolean;
  showDoubanLink: boolean;
  showRating: boolean;
  showYear: boolean;
}

export type VideoCardHandle = {
  setEpisodes: (episodes?: number) => void;
  setSourceNames: (names?: string[]) => void;
  setDoubanId: (id?: number) => void;
};
