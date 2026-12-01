import {
  computeProbeLoadSpeed,
  isInvalidMediaContentType,
  mapDimensionsToQuality,
  PROBE_SPEED_MIN_WINDOW_MS,
} from '@/features/play/lib/vodProbeMetrics';

describe('mapDimensionsToQuality', () => {
  it.each([
    [3840, 2160, '4K'],
    [3840, 1600, '4K'],
    [2880, 2160, '4K'],
    [2560, 1440, '2K'],
    [2560, 1080, '2K'],
    [1920, 1440, '2K'],
    [1920, 1080, '1080p'],
    [1920, 804, '1080p'],
    [1440, 1080, '1080p'],
    [1280, 720, '720p'],
    [1280, 536, '720p'],
    [960, 720, '720p'],
    [854, 480, '480p'],
    [854, 360, '480p'],
    [640, 480, '480p'],
    [352, 240, 'SD'],
    [1920, 0, '1080p'],
    [1280, 0, '720p'],
    [0, 0, '未知'],
    [-1, -1, '未知'],
    [Number.NaN, 0, '未知'],
  ])('(%s x %s) -> %s', (width, height, expected) => {
    expect(mapDimensionsToQuality(width, height)).toBe(expected);
  });
});

describe('computeProbeLoadSpeed', () => {
  it('字节或有效时间窗不足时返回未知', () => {
    expect(
      computeProbeLoadSpeed({
        bytes: 32 * 1024 - 1,
        elapsedMs: 200,
        minBytes: 32 * 1024,
      }),
    ).toBe('未知');
    expect(
      computeProbeLoadSpeed({
        bytes: 128 * 1024,
        elapsedMs: PROBE_SPEED_MIN_WINDOW_MS - 1,
        minBytes: 32 * 1024,
      }),
    ).toBe('未知');
  });

  it('有效样本按字节与时间窗计算速度', () => {
    expect(
      computeProbeLoadSpeed({
        bytes: 512 * 1024,
        elapsedMs: 250,
        minBytes: 64 * 1024,
      }),
    ).toBe('2.0 MB/s');
  });
});

describe('isInvalidMediaContentType', () => {
  it('拒绝 HTML 和 JSON 响应', () => {
    expect(isInvalidMediaContentType('text/html')).toBe(true);
    expect(isInvalidMediaContentType('text/html; charset=utf-8')).toBe(true);
    expect(isInvalidMediaContentType('application/json')).toBe(true);
    expect(isInvalidMediaContentType('Application/JSON; charset=utf-8')).toBe(
      true,
    );
  });

  it('允许缺失与常见媒体类型', () => {
    expect(isInvalidMediaContentType(null)).toBe(false);
    expect(isInvalidMediaContentType(undefined)).toBe(false);
    expect(isInvalidMediaContentType('')).toBe(false);
    expect(isInvalidMediaContentType('application/octet-stream')).toBe(false);
    expect(isInvalidMediaContentType('video/mp4')).toBe(false);
    expect(isInvalidMediaContentType('video/mp2t')).toBe(false);
  });
});
