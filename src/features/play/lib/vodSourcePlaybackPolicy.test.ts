import {
  getVodHlsBufferOverrides,
  getVodHlsLoadingOverrides,
  resolveVodM3U8ProxyTimeoutMs,
  resolveVodMediaRequestPolicy,
  resolveVodPlayerLoadingTimeoutSeconds,
  resolveVodSegmentProxyTimeoutMs,
  resolveVodSourceFragmentTimeoutMs,
  resolveVodStartupTimeouts,
  shouldSkipVodSpeculativeMedia,
} from '@/features/play/lib/vodSourcePlaybackPolicy';

describe('VOD source playback policy', () => {
  it('uses the xigua forward buffer observed on the source player', () => {
    expect(getVodHlsBufferOverrides('xigua')).toEqual({
      maxBufferLength: 240,
      maxMaxBufferLength: 600,
      maxBufferSize: 120 * 1000 * 1000,
    });
  });

  it.each([30, 60])(
    'preserves constrained shared buffer target %s',
    (maxBufferLength) => {
      expect(getVodHlsBufferOverrides('xigua', { maxBufferLength })).toEqual(
        {},
      );
    },
  );

  it('keeps other sources on shared buffer defaults', () => {
    expect(getVodHlsBufferOverrides('other')).toEqual({});
  });

  it('counts only xigua CDN media and keys, including proxy URLs, not playlists', () => {
    const media = 'https://xgct-video.bzcdn.net/video.ts';
    expect(resolveVodMediaRequestPolicy('xigua', media)).toEqual({
      host: 'xgct-video.bzcdn.net',
    });
    expect(
      resolveVodMediaRequestPolicy(
        'xigua',
        '/api/proxy/segment?url=' + encodeURIComponent(media),
      ),
    ).not.toBeNull();
    expect(
      resolveVodMediaRequestPolicy(
        'xigua',
        'https://xgct-video.bzcdn.net/key.bin',
      ),
    ).not.toBeNull();
    expect(
      resolveVodMediaRequestPolicy(
        'xigua',
        'https://xgct-video.bzcdn.net/720.m3u8',
      ),
    ).toBeNull();
    expect(resolveVodMediaRequestPolicy('other', media)).toBeNull();
    expect(
      resolveVodMediaRequestPolicy('xigua', 'https://other.example/video.ts'),
    ).toBeNull();
    expect(shouldSkipVodSpeculativeMedia('xigua')).toBe(true);
    expect(shouldSkipVodSpeculativeMedia('other')).toBe(false);
  });

  it('raises only the xigua segment proxy timeout floor', () => {
    expect(resolveVodSegmentProxyTimeoutMs('xigua', 15_000)).toBe(28_000);
    expect(resolveVodSegmentProxyTimeoutMs('xigua', 45_000)).toBe(45_000);
    expect(resolveVodSegmentProxyTimeoutMs('other', 15_000)).toBe(15_000);
  });

  it('raises xigua manifest and player loading timeouts', () => {
    expect(getVodHlsLoadingOverrides('xigua')).toEqual({
      manifestLoadingTimeOut: 30_000,
      levelLoadingTimeOut: 30_000,
    });
    expect(getVodHlsLoadingOverrides('other')).toEqual({});
    expect(resolveVodM3U8ProxyTimeoutMs('xigua', 15_000)).toBe(28_000);
    expect(resolveVodM3U8ProxyTimeoutMs('other', 15_000)).toBe(15_000);
    expect(resolveVodPlayerLoadingTimeoutSeconds('xigua', 15)).toBe(35);
    expect(resolveVodPlayerLoadingTimeoutSeconds('other', 15)).toBe(15);
  });

  it('无进展窗口遵守源站和分片超时下限，总上限为四倍窗口', () => {
    expect(resolveVodStartupTimeouts('other', 15, 10)).toEqual({
      idleMs: 15_000,
      totalMs: 60_000,
    });
    expect(resolveVodStartupTimeouts('other', 15, 45)).toEqual({
      idleMs: 45_000,
      totalMs: 180_000,
    });
    expect(resolveVodStartupTimeouts('xigua', 15, 10)).toEqual({
      idleMs: 35_000,
      totalMs: 140_000,
    });
  });

  it('keeps xigua fragment requests on a 30 second first byte floor', () => {
    expect(resolveVodSourceFragmentTimeoutMs('xigua', 10_000)).toBe(30_000);
    expect(resolveVodSourceFragmentTimeoutMs('xigua', 45_000)).toBe(45_000);
    expect(resolveVodSourceFragmentTimeoutMs('other', 10_000)).toBe(10_000);
    expect(resolveVodSourceFragmentTimeoutMs(undefined, 10_000)).toBe(10_000);
  });
});
