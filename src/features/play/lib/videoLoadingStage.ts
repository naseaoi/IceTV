import type { VideoLoadingStage } from '@/features/play/hooks/usePlayPageState';

export const VIDEO_LOADING_STAGE_CONFIG: Record<
  VideoLoadingStage,
  { title: string; timeoutTitle: string }
> = {
  initing: { title: '正在加载视频', timeoutTitle: '加载视频超时' },
  sourceChanging: { title: '正在切换源站', timeoutTitle: '切换播放源超时' },
  episodeChanging: { title: '正在切换剧集', timeoutTitle: '切换剧集超时' },
};

// 起播测速尚无样本时的状态文字，播放页与路由 loading 的首帧共用
export const INITIAL_LOAD_SPEED_TEXT = '测速中...';
