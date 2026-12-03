import { usesSiteDanmakuOnly } from '../external-policy';

it.each([
  [{ type_name: '爽文短剧' }, true],
  [{ type_name: 'AI漫剧' }, true],
  [{ class: '漫剧' }, true],
  [{ type_name: '国产动漫', class: '动态漫' }, false],
  [null, false],
])('短剧与漫剧只用站内弹幕 %j', (detail, expected) => {
  expect(usesSiteDanmakuOnly(detail)).toBe(expected);
});
