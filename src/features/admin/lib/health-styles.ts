export const HEALTH_DAILY_CLASS = {
  ok: 'bg-emerald-500 dark:bg-emerald-400',
  degraded: 'bg-yellow-500 dark:bg-yellow-400',
  down: 'bg-red-500 dark:bg-red-400',
  empty: 'bg-amber-400 dark:bg-amber-300',
  none: 'bg-gray-200 dark:bg-gray-700',
} as const;

export const HEALTH_UNSCORED_FILL_CLASS = 'bg-gray-400 dark:bg-gray-500';

export const HEALTH_SCORE_CLASS = {
  good: 'text-emerald-600 dark:text-emerald-400',
  normal: 'text-gray-700 dark:text-gray-300',
  poor: 'text-amber-600 dark:text-amber-400',
  offline: 'text-red-600 dark:text-red-400',
  insufficient: 'text-gray-400 dark:text-gray-500',
} as const;

export const HEALTH_CHIP_CLASS = {
  poor: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/20 dark:text-yellow-300',
  offline: 'bg-red-100 text-red-800 dark:bg-red-900/20 dark:text-red-300',
} as const;
