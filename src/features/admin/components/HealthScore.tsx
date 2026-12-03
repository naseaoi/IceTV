export const HEALTH_SCORE_BLOCK_CLASS =
  'inline-flex w-8 shrink-0 items-center justify-end gap-1.5 md:w-[4.4375rem]';
export const HEALTH_SCORE_NUMBER_CLASS =
  'inline-block w-8 text-right text-sm font-semibold tabular-nums';
export const HEALTH_MINI_STRIP_CLASS =
  'hidden w-[2.0625rem] shrink-0 items-center gap-0.5 md:inline-flex';
export const HEALTH_MINI_DAY_CLASS = 'h-3 w-[3px] rounded-full';

export function HealthScore<Status extends string>({
  scoreLabel,
  daily,
  statuses,
}: {
  scoreLabel: string;
  daily: readonly { date: string; status: Status }[];
  statuses: Record<Status, { className: string }>;
}) {
  return (
    <span className={HEALTH_SCORE_BLOCK_CLASS}>
      <span className={HEALTH_SCORE_NUMBER_CLASS}>{scoreLabel}</span>
      <span className={HEALTH_MINI_STRIP_CLASS} aria-hidden='true'>
        {daily.map((day) => (
          <span
            key={day.date}
            className={`${HEALTH_MINI_DAY_CLASS} ${statuses[day.status].className}`}
          />
        ))}
      </span>
    </span>
  );
}
