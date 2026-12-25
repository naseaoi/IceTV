// 节日皮肤的档期与站长开关。每个档期含一套皮肤，首尾两天都生效，按北京时间切换
export type SeasonSkinId = 'spring';
export type SeasonSkinMode = 'off' | 'auto' | 'always';

export interface SeasonSkinPeriod {
  skin: SeasonSkinId;
  start: string;
  end: string;
}

export const DEFAULT_SEASON_SKIN_MODE: SeasonSkinMode = 'auto';
const DEFAULT_SEASON_SKIN: SeasonSkinId = 'spring';

// 春节：腊月廿三小年到正月十五元宵，2027 至 2100 年逐年排列，首行四年、其余每行五年。
// 取自香港天文台公历农历对照表；系统自带农历在 2027、2030 年差一天，不能用来推算
const SPRING_FIRST_YEAR = 2027;
const SPRING_DATES = `
  0130-0220 0119-0209 0206-0227 0126-0217
  0116-0206 0204-0225 0123-0214 0211-0305 0131-0222
  0120-0211 0207-0301 0127-0218 0117-0207 0205-0226
  0125-0215 0114-0205 0202-0224 0122-0213 0209-0303
  0129-0220 0118-0209 0206-0228 0126-0216 0116-0206
  0204-0225 0124-0215 0211-0305 0131-0222 0120-0211
  0208-0229 0127-0218 0117-0207 0205-0226 0126-0216
  0114-0204 0202-0223 0122-0212 0209-0302 0129-0219
  0118-0209 0206-0228 0127-0217 0115-0206 0203-0225
  0123-0214 0211-0304 0130-0221 0120-0210 0208-0301
  0128-0219 0117-0207 0205-0226 0125-0216 0114-0205
  0201-0223 0121-0212 0209-0303 0130-0220 0118-0209
  0206-0228 0127-0217 0116-0207 0203-0224 0123-0213
  0211-0304 0131-0221 0120-0210 0208-0301 0128-0219
  0118-0208 0204-0226 0124-0215 0113-0204 0201-0223
`;

const SEASON_SKIN_PERIODS: readonly SeasonSkinPeriod[] = SPRING_DATES.trim()
  .split(/\s+/)
  .map((range, index) => {
    const [start, end] = range
      .split('-')
      .map(
        (day) =>
          `${SPRING_FIRST_YEAR + index}-${day.slice(0, 2)}-${day.slice(2)}`,
      );
    return { skin: 'spring', start, end };
  });

export function normalizeSeasonSkinMode(value: unknown): SeasonSkinMode {
  return value === 'off' || value === 'always' || value === 'auto'
    ? value
    : DEFAULT_SEASON_SKIN_MODE;
}

function beijingDate(now: number): string {
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function getSeasonSkinPeriod(now: number): SeasonSkinPeriod | null {
  const date = beijingDate(now);
  return (
    SEASON_SKIN_PERIODS.find(
      (period) => period.start <= date && date <= period.end,
    ) ?? null
  );
}

// 档期首日北京时间零点
export function seasonSkinPeriodStartAt(period: SeasonSkinPeriod): number {
  return Date.parse(`${period.start}T00:00:00+08:00`);
}

export function resolveSeasonSkin(
  mode: unknown,
  now: number,
): SeasonSkinId | null {
  const normalized = normalizeSeasonSkinMode(mode);
  if (normalized === 'off') return null;
  const period = getSeasonSkinPeriod(now);
  if (period) return period.skin;
  return normalized === 'always' ? DEFAULT_SEASON_SKIN : null;
}
