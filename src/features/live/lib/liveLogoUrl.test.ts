import { normalizeLiveLogoUrl } from './liveLogoUrl';

it.each(['http', 'https'])('替换 %s 台标前缀并保留原始路径和参数', (scheme) => {
  const suffix = 'img/央视%2B高清.png?v=%2f#logo';
  expect(
    normalizeLiveLogoUrl(
      `${scheme}://gitee.com/mytv-android/myTVlogo/raw/main/${suffix}`,
    ),
  ).toBe(`https://cdn.jsdelivr.net/gh/mytv-android/myTVlogo@main/${suffix}`);
});

it.each([
  '',
  'https://gitee.com/mytv-android/myTVlogo/raw/main2/img/logo.png',
  'https://example.org/?url=https://gitee.com/mytv-android/myTVlogo/raw/main/a',
  'https://cdn.jsdelivr.net/gh/mytv-android/myTVlogo@main/img/logo.png',
])('保留其他地址：%s', (url) => {
  expect(normalizeLiveLogoUrl(url)).toBe(url);
});
