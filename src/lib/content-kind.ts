export type ContentKind = 'film' | 'short-drama' | 'manju';

type ClassifiedDetail = { type_name?: unknown; class?: unknown };

// 漫剧整标签匹配：子串匹配会误伤「动漫剧场版」，「ai短剧」是部分源对漫剧的叫法
const MANJU_LABEL = /^(?:ai)?漫[剧劇]$|^ai短[剧劇]$/i;
const SHORT_DRAMA_LABEL = /短[剧劇]/;

function getLabels(detail: ClassifiedDetail | null | undefined): string[] {
  return [detail?.type_name, detail?.class].flatMap((value) =>
    typeof value === 'string'
      ? value
          .split(/[,，、/|\s]+/)
          .map((label) => label.trim())
          .filter(Boolean)
      : [],
  );
}

// 只认分类标签，不按标题、集数或源站猜测作品类型；同时标了短剧的漫剧归漫剧
export function getContentKind(
  detail: ClassifiedDetail | null | undefined,
): ContentKind {
  const labels = getLabels(detail);
  if (labels.some((label) => MANJU_LABEL.test(label))) return 'manju';
  if (labels.some((label) => SHORT_DRAMA_LABEL.test(label)))
    return 'short-drama';
  return 'film';
}
