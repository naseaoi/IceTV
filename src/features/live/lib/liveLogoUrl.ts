// 原 Gitee 仓库已不可访问，GitHub 同名仓库路径一致。
export function normalizeLiveLogoUrl(url: string): string {
  return url.replace(
    /^https?:\/\/gitee\.com\/mytv-android\/myTVlogo\/raw\/main\//,
    'https://cdn.jsdelivr.net/gh/mytv-android/myTVlogo@main/',
  );
}
