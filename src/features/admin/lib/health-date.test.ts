import { formatLastOkDate } from './health-date';

it.each([
  ['2026-12-02', '今天'],
  ['2026-12-01', '昨天'],
  ['2026-11-26', '6 天前'],
  [null, '30 天内无'],
])('按 UTC 今天格式化日期 %s', (date, expected) => {
  // 本地已到 12 月 3 日，UTC 仍是 12 月 2 日。
  const now = Date.parse('2026-12-03T01:00:00+08:00');
  expect(formatLastOkDate(date, now)).toBe(expected);
});

it('UTC 跨日后切换到昨天', () => {
  expect(
    formatLastOkDate('2026-12-02', Date.parse('2026-12-03T00:00:00Z')),
  ).toBe('昨天');
});
