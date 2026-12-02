const DAY_MS = 24 * 60 * 60 * 1000;

export function formatLastOkDate(
  bucketDate: string | null,
  now: number = Date.now(),
): string {
  if (!bucketDate) return '30 天内无';
  const today = Date.parse(new Date(now).toISOString().slice(0, 10));
  const days = Math.round((today - Date.parse(bucketDate)) / DAY_MS);
  if (!Number.isFinite(days) || days <= 0) return '今天';
  if (days === 1) return '昨天';
  return `${days} 天前`;
}
