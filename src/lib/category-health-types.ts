export type CategoryHealthLevel =
  | 'good'
  | 'normal'
  | 'poor'
  | 'offline'
  | 'empty'
  | 'insufficient';
export type CategoryHealthDailyStatus =
  | 'ok'
  | 'degraded'
  | 'down'
  | 'empty'
  | 'none';
export interface CategoryHealthDaily {
  date: string;
  status: CategoryHealthDailyStatus;
}
export interface CategoryHealthReportItem {
  query: string; // 与 CustomCategories[].query 相同（type 固定 source）
  level: CategoryHealthLevel;
  score: number | null; // insufficient 时为 null
  total: number;
  okCount: number;
  emptyCount: number;
  errorCount: number;
  availability: number | null; // (ok+empty)/total，0~1
  avgLatencyMs: number | null;
  lastContentDate: string | null; // 最近一次有内容的 UTC 日
  daily: CategoryHealthDaily[]; // 窗口内每天，旧到新
}
export interface CategoryHealthReport {
  days: number;
  items: CategoryHealthReportItem[];
}
export interface CategoryHealthCheckResult {
  query: string;
  outcome: 'ok' | 'empty' | 'error';
  latencyMs: number;
  itemCount: number;
  error?: string;
}
