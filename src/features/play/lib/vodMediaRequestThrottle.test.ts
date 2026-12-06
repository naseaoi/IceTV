import {
  deferVodMediaRequests,
  queueVodMediaRequest,
} from '@/features/play/lib/vodMediaRequestThrottle';

const URL = 'https://xgct-video.bzcdn.net/segment.ts';
let clock = 2_000_000_000_000;

describe('page-scoped VOD media request throttle', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime((clock += 1_000_000));
  });
  afterEach(() => jest.useRealTimers());

  function request(url = URL, source = 'xigua') {
    const controller = new AbortController();
    let release: (() => void) | undefined;
    const grant = jest.fn((next: () => void) => {
      release = next;
    });
    const wait = jest.fn();
    queueVodMediaRequest(source, url, controller.signal, grant, wait);
    return { grant, wait, controller, release: () => release?.() };
  }

  it('serializes requests without limiting successful throughput', () => {
    const first = request();
    const second = request();
    expect(second.grant).not.toHaveBeenCalled();
    expect(second.wait).toHaveBeenCalledTimes(1);
    first.release();
    expect(second.grant).toHaveBeenCalledTimes(1);
    second.release();
    for (let i = 2; i < 40; i++) {
      const next = request();
      expect(next.grant).toHaveBeenCalledTimes(1);
      next.release();
    }
  });

  it('blocks new consumers after 429 until Retry-After expires', () => {
    deferVodMediaRequests('xigua', URL, 45_000);
    const queued = request();
    jest.advanceTimersByTime(44_999);
    expect(queued.grant).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(queued.grant).toHaveBeenCalledTimes(1);
    queued.release();
  });

  it('exempts playlists, unrelated hosts and unregistered sources', () => {
    deferVodMediaRequests('xigua', URL, 60_000);
    for (const [url, source] of [
      ['https://xgct-video.bzcdn.net/720.m3u8', 'xigua'],
      ['https://other.example/video.ts', 'xigua'],
      [URL, 'other'],
    ]) {
      const item = request(url, source);
      expect(item.grant).toHaveBeenCalledTimes(1);
      item.release();
    }
  });

  it('shares keys and proxy media with direct fragments in the same host queue', () => {
    const first = request(URL);
    const key = request('https://xgct-video.bzcdn.net/key.bin');
    const proxy = request('/api/proxy/segment?url=' + encodeURIComponent(URL));
    expect(key.grant).not.toHaveBeenCalled();
    first.release();
    expect(key.grant).toHaveBeenCalledTimes(1);
    expect(proxy.grant).not.toHaveBeenCalled();
    key.release();
    expect(proxy.grant).toHaveBeenCalledTimes(1);
    proxy.release();
  });

  it('cancels queued requests without blocking the next request', () => {
    const first = request();
    const canceled = request();
    canceled.controller.abort();
    first.release();
    expect(canceled.grant).not.toHaveBeenCalled();
    const next = request();
    expect(next.grant).toHaveBeenCalledTimes(1);
    next.release();
  });
});
