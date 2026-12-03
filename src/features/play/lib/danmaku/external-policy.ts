import { getContentKind } from '@/lib/content-kind';

// 短剧与漫剧在外部弹幕库里基本搜不到，同名改编多，按标题匹配易串到别的作品
export function usesSiteDanmakuOnly(
  detail: Parameters<typeof getContentKind>[0],
): boolean {
  return getContentKind(detail) !== 'film';
}
