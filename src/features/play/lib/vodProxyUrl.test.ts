import {
  buildVodProxyUrl,
  isVodM3u8Url,
  isVodMp4Url,
} from '@/features/play/lib/vodProxyUrl';
import { getSourcePlaybackRoute } from '@/lib/proxy-modes';

const rawUrl = 'https://cdn.example/show/master.m3u8?token=a%2Fb#part';

it.each(['browser', 'server', 'relay', 'auto'])(
  '%s 清单地址遵守完整线路语义',
  (mode) => {
    const url = buildVodProxyUrl({
      rawUrl,
      ...getSourcePlaybackRoute('demo', rawUrl, { demo: mode }),
      sourceKey: 'demo',
      playbackRequestMode: 'episode',
    });
    if (mode === 'browser' || mode === 'auto') {
      expect(url).toBe(rawUrl);
      return;
    }
    const parsed = new URL(url, 'http://localhost');
    expect(parsed.pathname).toBe('/api/proxy/m3u8');
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      url: rawUrl,
      [mode === 'server' ? 'forceServer' : 'allowCORS']: 'true',
      'icetv-source': 'demo',
      'icetv-switch': 'episode',
      'icetv-user-switch': '0',
    });
  },
);

it.each([
  ['https://cdn.example/a/index.m3u8?sign=1', true],
  ['https://cdn.example/m3u8/98882?auth_key=1-0-0-abc&.m3u8', true],
  ['https://cdn.example/play?.m3u8', true],
  ['https://cdn.example/play?file=a.m3u8', false],
  ['https://cdn.example/video/1?auth_key=1&.mp4', false],
  ['https://cdn.example/video/1', false],
])('识别 HLS 地址 %s', (url, expected) => {
  expect(isVodM3u8Url(url)).toBe(expected);
});

it('末尾独立参数也可标注 MP4', () => {
  expect(isVodMp4Url('https://cdn.example/video/1?auth_key=1&.mp4')).toBe(true);
});
