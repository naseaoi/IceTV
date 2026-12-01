import { isShortDrama } from '../external-policy';

it.each([
  { type_name: '短剧' },
  { class: '短剧,古装仙侠', type_name: '古装仙侠' },
  { class: '爱情，短劇 / 都市' },
  { type_name: '微短剧' },
  { type_name: '爽文短剧' },
  { type_name: '短剧大全' },
])('识别明确的短剧分类标签 %j', (detail) => {
  expect(isShortDrama(detail)).toBe(true);
});

it.each([
  null,
  undefined,
  {},
  { type_name: '国产剧', class: '爱情,都市' },
  { class: '短片' },
])('未知分类与普通作品保留外部弹幕 %j', (detail) => {
  expect(isShortDrama(detail)).toBe(false);
});
