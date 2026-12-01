import type { SearchResult } from '@/lib/types';

// 只认分类标签（源站写法有「短剧」「微短剧」「爽文短剧」「短剧大全」等），不按标题、集数或源站 key 猜测作品类型。
export function isShortDrama(
  detail: Pick<SearchResult, 'type_name' | 'class'> | null | undefined,
): boolean {
  return [detail?.type_name, detail?.class].some((value) =>
    value?.split(/[,，、/|;；\s]+/).some((tag) => /短[剧劇]/.test(tag)),
  );
}
