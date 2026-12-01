import { getContentKind } from '@/lib/content-kind';

it.each([
  { type_name: '短剧' },
  { class: '短剧,古装仙侠', type_name: '古装仙侠' },
  { class: '爱情，短劇 / 都市' },
  { type_name: '微短剧' },
  { type_name: '爽文短剧' },
  { type_name: '短剧大全' },
  { type_name: 123, class: '都市,短劇' },
])('识别短剧分类标签 %j', (detail) => {
  expect(getContentKind(detail)).toBe('short-drama');
});

it.each([
  { type_name: 'AI漫剧' },
  { type_name: 'ai漫劇' },
  { class: '漫剧' },
  { type_name: 'ai短剧' },
  { type_name: 'AI漫剧', class: '短剧' },
  { type_name: '短剧', class: '玄幻,漫剧' },
])('识别漫剧分类标签，漫剧优先于短剧 %j', (detail) => {
  expect(getContentKind(detail)).toBe('manju');
});

it.each([
  null,
  undefined,
  {},
  { type_name: '国产剧', class: '爱情,都市' },
  { class: '短片' },
  { type_name: '动漫剧场版' },
  { type_name: '国产动漫', class: '动态漫' },
  { type_name: 123, class: ['短剧'] },
  { type_name: null, class: { tag: '短劇' } },
])('其余归影视 %j', (detail) => {
  expect(getContentKind(detail)).toBe('film');
});
