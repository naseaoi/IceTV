import { act, renderHook } from '@testing-library/react';
import type Artplayer from 'artplayer';

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import {
  type PlaybackSessionReport,
  PLAYBACK_BUCKET_MS,
} from '@/features/playback-stats/types';
import type { SearchResult } from '@/lib/types';

import {
  type PlaybackStatsEvent,
  usePlaybackStatsReporter,
} from './usePlaybackStatsReporter';

installCryptoPolyfill();

const START = Date.UTC(2026, 0, 1);
const originalFetch = global.fetch;
let monotonic = 0;
let wall = START;
let fetchMock: jest.Mock;

function response(historyId: string | null = 'history-1') {
  return { ok: true, json: async () => ({ success: true, historyId }) };
}

function deferred() {
  let resolve!: (value: ReturnType<typeof response>) => void;
  const promise = new Promise<ReturnType<typeof response>>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(episode = 0) {
  const player = {
    currentTime: 0,
    duration: 1200,
    video: {
      paused: false,
      seeking: false,
      ended: false,
      error: null,
      readyState: 4,
    },
  };
  const params = {
    artPlayerRef: { current: player as unknown as Artplayer },
    currentSourceRef: { current: 'source-a' },
    currentIdRef: { current: 'video-a' },
    videoTitleRef: { current: '测试剧' },
    detailRef: {
      current: {
        id: 'video-a',
        source: 'source-a',
        source_name: '源 A',
        title: '测试剧',
        poster: '',
        year: '2026',
        episodes: ['a', 'b', 'c', 'd'],
        episodes_titles: [],
        episode_groups: [
          { label: '第一组', count: 2 },
          { label: '第二组', count: 2 },
        ],
      } as SearchResult,
    },
    currentEpisodeIndexRef: { current: episode },
    stableCurrentTimeRef: { current: 0 },
    partyRoomId: '',
    acceptsPartyInvite: jest.fn(() => false),
    readMutedPartyHosts: jest.fn((): string[] => []),
    onPartyInvite: jest.fn(),
  };
  const hook = renderHook(() => usePlaybackStatsReporter(params));
  const event = (value: PlaybackStatsEvent) =>
    act(() => hook.result.current.handlePlaybackStatsEvent(value));
  const advance = (ms: number, progress = ms / 1000) => {
    monotonic += ms;
    wall += ms;
    jest.setSystemTime(wall);
    player.currentTime += progress;
  };
  const tick = (ms = 1000, progress = ms / 1000) => {
    advance(ms, progress);
    event('timeupdate');
  };
  const flush = async () => {
    await act(async () => {
      hook.result.current.reportPlaybackStats(true);
    });
  };
  return { ...hook, params, player, event, advance, tick, flush };
}

function reports(): (PlaybackSessionReport &
  Required<Pick<PlaybackSessionReport, 'buckets'>>)[] {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
}

beforeEach(() => {
  jest.useFakeTimers();
  monotonic = 0;
  wall = START;
  jest.setSystemTime(wall);
  jest.spyOn(performance, 'now').mockImplementation(() => monotonic);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  fetchMock = jest.fn().mockResolvedValue(response());
  global.fetch = fetchMock;
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  global.fetch = originalFetch;
});

describe('usePlaybackStatsReporter', () => {
  it('零观看不写入；倍速只按墙钟计时，停在同一帧不计时', async () => {
    const h = setup();
    act(() => h.result.current.startPlaybackStatsSession());
    await h.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    h.event('playing');
    h.tick(1000, 2);
    h.tick(1000, 0);
    h.tick(1000, 0.5);
    await h.flush();
    expect(reports()[0].buckets).toEqual([{ start: START, watch_ms: 2000 }]);
    expect(reports()[0].session).not.toHaveProperty('watch_seconds');
    expect(reports()[0].session).not.toHaveProperty('updated_at');
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
  });

  it.each([
    'pause',
    'waiting',
    'stalled',
    'seeking',
    'ended',
    'error',
  ] as const)('%s 停止计时，恢复播放后重新取样', async (stopEvent) => {
    const h = setup();
    h.event('playing');
    h.tick();
    h.event(stopEvent);
    h.tick(2000, 20);
    h.event('playing');
    h.tick();
    await h.flush();
    expect(reports().at(-1)?.buckets).toEqual([
      { start: START, watch_ms: 2000 },
    ]);
  });

  it('拖动跳跃不计时，seeked 后从新位置恢复；后退进度不用旧稳定位置覆盖', async () => {
    const h = setup();
    h.player.currentTime = 100;
    h.params.stableCurrentTimeRef.current = 100;
    h.event('playing');
    h.tick();
    h.player.video.seeking = true;
    h.event('seeking');
    h.tick(1000, 500);
    h.player.currentTime = 10;
    h.player.video.seeking = false;
    h.event('seeked');
    h.tick();
    await h.flush();
    expect(reports()[0].session.last_position).toBe(11);
    expect(reports()[0].buckets[0].watch_ms).toBe(2000);
  });

  it('原生暂停或低 readyState 也阻止 timeupdate 计时', async () => {
    const h = setup();
    h.event('playing');
    h.player.video.paused = true;
    h.tick();
    h.event('seeked');
    h.player.video.paused = false;
    h.player.video.readyState = 2;
    h.event('playing');
    h.tick();
    await h.flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('跨 15 分钟边界按实际时间分桶', async () => {
    wall = START + PLAYBACK_BUCKET_MS - 1000;
    jest.setSystemTime(wall);
    const h = setup();
    h.event('playing');
    h.tick(3000, 6);
    await h.flush();
    expect(reports()[0].buckets).toEqual([
      { start: START, watch_ms: 1000 },
      { start: START + PLAYBACK_BUCKET_MS, watch_ms: 2000 },
    ]);
  });

  it('超过 5 秒的 tick 丢弃，下一次正常 tick 恢复计时', async () => {
    const h = setup();
    h.event('playing');
    h.tick(5001);
    h.tick();
    h.tick(60_000);
    await h.flush();
    expect(reports()[0].buckets[0].watch_ms).toBe(1000);
  });

  it('每 60 秒发送变化的桶，强制重复上报不增加累计值', async () => {
    const h = setup();
    h.event('playing');
    h.tick();
    await act(async () => {
      jest.advanceTimersByTime(59_999);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(reports()[0].buckets[0].watch_ms).toBe(1000);
    await h.flush();
    await h.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    h.tick();
    await h.flush();
    expect(reports()[1].buckets[0].watch_ms).toBe(2000);
  });

  it.each(['pause', 'ended', 'stop'] as const)(
    '%s 立即补发，静止期间周期与退出事件保持去重',
    async (trigger) => {
      const h = setup();
      h.event('playing');
      h.tick();
      await act(async () => h.event(trigger));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(reports()[0].buckets[0].watch_ms).toBe(1000);
      await act(async () => {
        jest.advanceTimersByTime(180_000);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(async () => {
        window.dispatchEvent(new Event('pagehide'));
      });
      // 暂停仍算在看，离开时补发一次撤下；其余已在触发时撤下
      expect(reports().map((report) => report.watching)).toEqual(
        trigger === 'pause' ? [true, false] : [false],
      );
    },
  );

  it('一分钟内持续播放按实际时长累计，首次满 5 秒立即上报一次，之后由周期上报', async () => {
    const h = setup();
    h.event('playing');
    for (let second = 0; second < 60; second++) h.tick();
    await h.flush();
    expect(reports().map((report) => report.buckets)).toEqual([
      [{ start: START, watch_ms: 5_000 }],
      [{ start: START, watch_ms: 60_000 }],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('每部作品首次累计播放满 5 秒立即上报一次，切集仍算在看，播完续播与换作品重新登记', async () => {
    const h = setup();
    h.event('playing');
    for (let i = 0; i < 4; i++) h.tick();
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => h.tick());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reports()[0].buckets).toEqual([{ start: START, watch_ms: 5_000 }]);

    // 切集沿用同一登记，不重复触发
    h.params.currentEpisodeIndexRef.current = 1;
    h.player.currentTime = 0;
    await act(async () => h.event('playing'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockClear();
    for (let i = 0; i < 6; i++) h.tick();
    expect(fetchMock).not.toHaveBeenCalled();

    // 播完已撤下登记，续播须尽快恢复
    await act(async () => h.event('ended'));
    h.event('playing');
    for (let i = 0; i < 4; i++) h.tick();
    await act(async () => h.tick());
    expect(reports().map((report) => report.watching)).toEqual([false, true]);

    // 换作品后满 5 秒重新触发一次
    h.params.currentIdRef.current = 'video-b';
    h.params.videoTitleRef.current = '另一部剧';
    h.player.currentTime = 0;
    await act(async () => h.event('playing'));
    fetchMock.mockClear();
    for (let i = 0; i < 4; i++) h.tick();
    expect(fetchMock).not.toHaveBeenCalled();
    h.tick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('失败保留原累计值，下次上报重试', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    const h = setup();
    h.event('playing');
    h.tick();
    await h.flush();
    await h.flush();
    expect(reports()[1]).toEqual(reports()[0]);
    await h.flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('换集新建会话并强制上报旧会话，各会话失败积压互不覆盖', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    const h = setup();
    h.event('playing');
    h.tick();
    for (const episode of [1, 2]) {
      h.params.currentEpisodeIndexRef.current = episode;
      h.player.currentTime = 0;
      await act(async () => h.event('playing'));
      h.tick();
    }
    expect(reports().map((report) => report.session.episode_index)).toEqual([
      1, 2,
    ]);
    expect(new Set(reports().map((report) => report.session.id)).size).toBe(2);
    fetchMock.mockResolvedValue(response());
    await h.flush();
    const retried = reports().slice(2);
    expect(retried.map((report) => report.session.episode_index)).toEqual([
      1, 2, 3,
    ]);
    expect(retried.map((report) => report.buckets[0].watch_ms)).toEqual([
      1000, 1000, 1000,
    ]);
    expect(retried[0].session.last_position).toBe(1);
  });

  it('在途响应只确认发送快照，新增长在下次上报继续发送', async () => {
    const pending = deferred();
    fetchMock.mockReturnValueOnce(pending.promise);
    const h = setup();
    h.event('playing');
    h.tick();
    await h.flush();
    h.tick();
    await act(async () => pending.resolve(response()));
    await h.flush();
    expect(reports().map((report) => report.buckets[0].watch_ms)).toEqual([
      1000, 2000,
    ]);
  });

  it('在途期间强制上报排队，完成后发送最新累计值', async () => {
    const pending = deferred();
    fetchMock.mockReturnValueOnce(pending.promise);
    const h = setup();
    h.event('playing');
    h.tick();
    await h.flush();
    h.tick();
    h.event('pause');
    await act(async () => pending.resolve(response()));
    expect(reports().map((report) => report.buckets[0].watch_ms)).toEqual([
      1000, 2000,
    ]);
  });

  it('按作品复用 historyId，删除墓碑保留统计，换源隔离历史缓存', async () => {
    const h = setup(2);
    h.event('playing');
    h.tick();
    await h.flush();
    expect(reports()[0].history).toEqual({
      total_episodes: 4,
      group_label: '第二组',
      group_index: 1,
      group_total: 2,
    });
    h.params.currentEpisodeIndexRef.current = 3;
    h.event('playing');
    h.tick();
    fetchMock.mockResolvedValueOnce(response(null));
    await h.flush();
    expect(reports().at(-1)?.history).toEqual({
      id: 'history-1',
      total_episodes: 4,
      group_label: '第二组',
      group_index: 2,
      group_total: 2,
    });
    h.tick();
    await h.flush();
    expect(reports().at(-1)).not.toHaveProperty('history');
    expect(reports().at(-1)?.buckets[0].watch_ms).toBe(2000);
    h.params.currentSourceRef.current = 'source-b';
    h.event('playing');
    h.tick();
    await h.flush();
    expect(reports().at(-1)?.history).not.toHaveProperty('id');
  });

  it('首次请求返回 null 不标记删除，迟到成功响应不能覆盖删除墓碑', async () => {
    fetchMock.mockResolvedValueOnce(response(null));
    const h = setup();
    h.event('playing');
    h.tick();
    await h.flush();
    h.tick();
    await h.flush();
    expect(reports()[1].history).toBeDefined();
    const late = deferred();
    fetchMock.mockReturnValueOnce(late.promise);
    h.tick();
    await h.flush();
    h.params.currentEpisodeIndexRef.current = 1;
    h.event('playing');
    h.tick();
    fetchMock.mockResolvedValueOnce(response(null));
    await h.flush();
    await act(async () => late.resolve(response('history-1')));
    h.tick();
    await h.flush();
    expect(reports().at(-1)).not.toHaveProperty('history');
  });

  it.each(['pagehide', 'beforeunload', 'hidden', 'unmount'])(
    '%s 强制发送未上报桶',
    async (trigger) => {
      const h = setup();
      h.event('playing');
      h.tick();
      await act(async () => {
        if (trigger === 'unmount') h.unmount();
        else if (trigger === 'hidden') {
          jest
            .spyOn(document, 'visibilityState', 'get')
            .mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
        } else window.dispatchEvent(new Event(trigger));
      });
      expect(reports()[0].buckets[0].watch_ms).toBe(1000);
    },
  );

  it('同源同集恢复复用会话，stop 后 timeupdate 不再累加', async () => {
    const h = setup();
    h.event('playing');
    h.tick();
    await h.flush();
    h.event('stop');
    h.tick();
    h.event('playing');
    h.tick();
    await h.flush();
    const last = reports()[reports().length - 1];
    expect(last.session.id).toBe(reports()[0].session.id);
    expect(last.buckets[0].watch_ms).toBe(2000);
  });

  it('暂停时仍带 watching: true，播完、出错、停止与离开立即移除', async () => {
    const h = setup();
    h.event('playing');
    h.tick();
    await h.flush();
    h.tick();
    await act(async () => h.event('pause'));
    h.event('playing');
    h.tick();
    await act(async () => h.event('ended'));
    h.event('playing');
    h.tick();
    await act(async () => h.event('error'));
    h.event('playing');
    h.tick();
    await act(async () => h.event('stop'));
    h.event('playing');
    h.tick();
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(reports().map((report) => report.watching)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it('在看人数随上报更新，换集沿用，换作品清零并忽略旧作品响应', async () => {
    const counted = (viewerCount: number) => ({
      ok: true,
      json: async () => ({
        success: true,
        historyId: 'history-1',
        viewerCount,
      }),
    });
    fetchMock.mockResolvedValue(counted(3));
    const h = setup();
    h.event('playing');
    h.tick();
    await h.flush();
    expect(h.result.current.viewerCount).toBe(3);

    h.params.currentEpisodeIndexRef.current = 1;
    h.event('playing');
    expect(h.result.current.viewerCount).toBe(3);

    let resolve!: (value: ReturnType<typeof counted>) => void;
    fetchMock.mockReturnValue(new Promise((done) => (resolve = done)));
    h.tick();
    await h.flush();
    h.params.currentIdRef.current = 'video-b';
    h.params.videoTitleRef.current = '另一部剧';
    h.event('playing');
    expect(h.result.current.viewerCount).toBe(0);
    await act(async () => resolve(counted(4)));
    expect(h.result.current.viewerCount).toBe(0);
  });

  it('等待响应期间收到实时人数时不被旧响应覆盖', async () => {
    const h = setup();
    const pending = deferred();
    h.event('playing');
    h.tick();
    fetchMock.mockReturnValueOnce(pending.promise);
    await h.flush();
    h.advance(500, 0);
    act(() => h.result.current.updateViewerCount(3));
    await act(async () =>
      pending.resolve({
        ok: true,
        json: async () => ({
          success: true,
          historyId: 'history-1',
          viewerCount: 5,
        }),
      } as never),
    );
    expect(h.result.current.viewerCount).toBe(3);
  });

  it('暂停时已报完时长，离开只补发一次撤下，不带时长与历史', async () => {
    const h = setup();
    h.event('playing');
    h.tick();
    await act(async () => h.event('pause'));
    await act(async () => {
      window.dispatchEvent(new Event('beforeunload'));
      window.dispatchEvent(new Event('pagehide'));
    });
    const [paused, left, ...rest] = reports();
    expect(rest).toEqual([]);
    expect(paused.watching).toBe(true);
    expect(left).toEqual({
      session: expect.objectContaining({ id: paused.session.id }),
      presenceId: paused.presenceId,
      watching: false,
    });
  });

  it('可见且在看（含暂停）时声明接收邀请，隐藏或结束时不再声明', async () => {
    const h = setup();
    h.event('playing');
    h.tick();
    await h.flush();
    h.params.acceptsPartyInvite.mockReturnValue(true);
    h.params.readMutedPartyHosts.mockReturnValue(['pushy']);
    const partyInvite = { code: 'K7M2P9QX' };
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        historyId: 'history-1',
        partyInvite,
      }),
    });
    h.tick();
    await h.flush();
    expect(h.params.onPartyInvite).toHaveBeenCalledWith(partyInvite);

    fetchMock.mockResolvedValue(response());
    h.tick();
    await act(async () => h.event('pause'));

    // 页面隐藏时上报不声明接收邀请
    h.event('playing');
    h.tick();
    const visibilitySpy = jest
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    visibilitySpy.mockRestore();

    h.event('playing');
    h.tick();
    await act(async () => h.event('ended'));

    expect(reports().map((report) => report.acceptPartyInvite)).toEqual([
      undefined,
      true,
      true,
      undefined,
      undefined,
    ]);
    expect(reports().map((report) => report.mutedPartyHosts)).toEqual([
      undefined,
      ['pushy'],
      ['pushy'],
      undefined,
      undefined,
    ]);
    expect(h.params.onPartyInvite).toHaveBeenCalledTimes(1);
  });

  it('updateViewerCount 更新在看人数并沿用 150 秒过期隐藏', () => {
    const h = setup();
    act(() => h.result.current.updateViewerCount(5));
    expect(h.result.current.viewerCount).toBe(5);
    h.advance(120_000, 0);
    act(() => jest.advanceTimersByTime(60_000));
    expect(h.result.current.viewerCount).toBe(5);
    h.advance(60_000, 0);
    act(() => jest.advanceTimersByTime(60_000));
    expect(h.result.current.viewerCount).toBe(0);
  });

  it('换到不计数的来源后隐藏旧人数', async () => {
    const reply = (extra: object) => ({
      ok: true,
      json: async () => ({ success: true, historyId: 'history-1', ...extra }),
    });
    fetchMock.mockResolvedValue(reply({ viewerCount: 3 }));
    const h = setup();
    h.event('playing');
    h.tick();
    await h.flush();
    fetchMock.mockResolvedValue(reply({}));
    h.params.currentSourceRef.current = 'source-adult';
    h.event('playing');
    h.tick();
    await h.flush();
    expect(h.result.current.viewerCount).toBe(0);
  });

  it('长时间收不到新人数时隐藏旧人数', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        historyId: 'history-1',
        viewerCount: 2,
      }),
    });
    const h = setup();
    h.event('playing');
    h.tick();
    await h.flush();
    h.event('stop');
    h.advance(120_000, 0);
    act(() => jest.advanceTimersByTime(60_000));
    expect(h.result.current.viewerCount).toBe(2);
    h.advance(60_000, 0);
    act(() => jest.advanceTimersByTime(60_000));
    expect(h.result.current.viewerCount).toBe(0);
  });

  it('进出观影室时换新会话，在途与失败重发仍按原归属', async () => {
    const h = setup();
    const moveTo = async (roomId: string) => {
      h.params.partyRoomId = roomId;
      await act(async () => h.rerender());
    };
    const first = deferred();
    h.event('playing');
    h.tick(1000);
    fetchMock.mockReturnValueOnce(first.promise);
    await h.flush();
    h.tick(1000);
    await moveTo('room-1');
    await act(async () => first.resolve(response()));
    h.tick(3000);
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await moveTo('');
    h.tick(1000);
    await h.flush();
    expect(
      reports().map(({ partyRoomId, buckets }) => [
        partyRoomId,
        buckets[0].watch_ms,
      ]),
    ).toEqual([
      [undefined, 1000],
      [undefined, 2000],
      ['room-1', 3000],
      ['room-1', 3000],
      [undefined, 1000],
    ]);
    expect(reports().every((report) => report.watching)).toBe(true);
    // 换会话不换登记，离开时一次撤下
    expect(new Set(reports().map((report) => report.presenceId)).size).toBe(1);
  });
});
