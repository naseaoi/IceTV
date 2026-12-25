import {
  getSeasonSkinPeriod,
  normalizeSeasonSkinMode,
  resolveSeasonSkin,
  seasonSkinPeriodStartAt,
} from './season-skin';

const start = Date.parse('2027-01-29T16:00:00Z');
const end = Date.parse('2027-02-20T16:00:00Z');

it('北京时间首日零点开启，末日结束后关闭', () => {
  expect(getSeasonSkinPeriod(start - 1)).toBeNull();
  const period = getSeasonSkinPeriod(start);
  expect(period?.skin).toBe('spring');
  expect(seasonSkinPeriodStartAt(period!)).toBe(start);
  expect(getSeasonSkinPeriod(end - 1)).toEqual(period);
  expect(getSeasonSkinPeriod(end)).toBeNull();
});

it.each([
  ['off', null, null],
  ['auto', 'spring', null],
  ['always', 'spring', 'spring'],
])('模式 %s 在档期内外解析为对应皮肤', (mode, inside, outside) => {
  expect(resolveSeasonSkin(mode, start)).toBe(inside);
  expect(resolveSeasonSkin(mode, end)).toBe(outside);
});

it.each([undefined, null, false, 'invalid'])('非法模式 %j 回退自动', (mode) => {
  expect(normalizeSeasonSkinMode(mode)).toBe('auto');
});

it('2027 至 2100 年每年都有一个从小年到元宵的春节档期', () => {
  const day = 24 * 60 * 60 * 1000;
  for (let year = 2027; year <= 2100; year++) {
    const starts = new Set<string>();
    let days = 0;
    for (let now = Date.UTC(year, 0, 1); now < Date.UTC(year + 1, 0, 1); ) {
      const period = getSeasonSkinPeriod(now);
      if (period) {
        starts.add(period.start);
        days += 1;
      }
      now += day;
    }
    expect(starts.size).toBe(1);
    // 腊月有大小月，小年距元宵 21 或 22 天，首尾都算
    expect([22, 23]).toContain(days);
  }
});

it.each([
  ['2030-01-26', '2030-02-17'],
  ['2033-01-23', '2033-02-14'],
  ['2100-02-01', '2100-02-23'],
])('春节档期 %s 至 %s', (start, end) => {
  const period = getSeasonSkinPeriod(Date.parse(`${start}T12:00:00+08:00`));
  expect(period).toEqual({ skin: 'spring', start, end });
});
