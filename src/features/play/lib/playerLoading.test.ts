import {
  hasReachedResumeTarget,
  hasStartupForwardBuffer,
  markPlayerLoadingSessionStarted,
  resetPlayerLoadingSessionState,
  shouldDismissLoadingFromCanPlay,
  shouldDismissLoadingFromReadyFrame,
} from '@/features/play/lib/playerLoading';

describe('playerLoading', () => {
  const readyVideo = {
    readyState: 4,
    videoWidth: 1920,
    currentTime: 0,
    ended: false,
    seeking: false,
    buffered: { length: 1, start: () => 0.023, end: () => 121 },
  };

  it('视频仍处于暂停态时，canplay 不能提前关闭加载遮罩', () => {
    expect(
      shouldDismissLoadingFromCanPlay({ ...readyVideo, paused: true }),
    ).toBe(false);
  });

  it('只有视频已经进入实际播放态时，canplay 才能兜底关闭遮罩', () => {
    expect(
      shouldDismissLoadingFromCanPlay({ ...readyVideo, paused: false }),
    ).toBe(true);
  });

  it('首帧已解码且当前位置有缓存时，可以关闭加载遮罩', () => {
    const video = {
      readyState: 4,
      videoWidth: 1920,
      currentTime: 0,
      ended: false,
      seeking: false,
      buffered: {
        length: 1,
        start: () => 0.023,
        end: () => 121,
      },
    };

    expect(shouldDismissLoadingFromReadyFrame(video)).toBe(true);
  });

  it('只有元数据或没有有效缓存时，不关闭加载遮罩', () => {
    const video = {
      readyState: 1,
      videoWidth: 0,
      currentTime: 0,
      ended: false,
      seeking: false,
      buffered: {
        length: 0,
        start: () => 0,
        end: () => 0,
      },
    };

    expect(shouldDismissLoadingFromReadyFrame(video)).toBe(false);
  });

  it.each([{ readyState: 0 }, { readyState: 1 }, { seeking: true }])(
    '未暂停但首帧或 seek 尚未就绪时保持遮罩：%j',
    (state) => {
      const video = { ...readyVideo, ...state, paused: false };
      expect(shouldDismissLoadingFromReadyFrame(video)).toBe(false);
      expect(shouldDismissLoadingFromCanPlay(video)).toBe(false);
    },
  );

  it('恢复进度允许目标附近的时间误差，到点本身不代表首帧就绪', () => {
    expect(hasReachedResumeTarget(299.4, 300)).toBe(true);
    expect(hasReachedResumeTarget(120, 300)).toBe(false);
  });

  describe('首次起播前向缓冲', () => {
    it.each([
      ['续播点在分片尾部', 1436, 1800, [[1432.47, 1436.36]], false],
      ['第二片连续写入后达标', 1436, 1800, [[1432.47, 1440.25]], true],
      ['从头完整首片', 0, 1800, [[0.023, 4]], true],
      ['恰好两秒', 10, 1800, [[9, 12]], true],
      ['普通位置不使用片尾误差', 10, 1800, [[9, 11.95]], false],
      ['片尾已完整缓冲', 99, 100, [[98, 100]], true],
      ['片尾容忍少量时长误差', 99, 100, [[98, 99.95]], true],
      ['片尾缺口过大', 99, 100, [[98, 99.8]], false],
      ['未知时长仍须两秒', 10, NaN, [[9, 11]], false],
      ['无限时长达标', 10, Infinity, [[9, 12]], true],
      ['时长尚未加载', 0, 0, [[0, 0.3]], false],
      ['空缓冲', 10, 100, [], false],
      ['其他位置的缓冲', 10, 100, [[20, 30]], false],
      ['结束于当前位置', 10, 100, [[0, 10]], false],
      ['起点误差边界', 10, 100, [[10.5, 12]], true],
      ['起点超出误差', 10, 100, [[10.51, 20]], false],
      [
        '间断区间不累计',
        10,
        100,
        [
          [9, 11],
          [12, 20],
        ],
        false,
      ],
      [
        '合并细小缝隙',
        10,
        100,
        [
          [9, 11],
          [11.05, 13],
        ],
        true,
      ],
      [
        '寻找覆盖当前位置的区间',
        10,
        100,
        [
          [0, 5],
          [9, 12],
        ],
        true,
      ],
    ] as const)('%s', (_label, currentTime, duration, ranges, expected) => {
      expect(
        hasStartupForwardBuffer({
          currentTime,
          duration,
          buffered: {
            length: ranges.length,
            start: (index) => ranges[index][0],
            end: (index) => ranges[index][1],
          },
        }),
      ).toBe(expected);
    });

    it('媒体尚未创建时保持等待', () => {
      expect(hasStartupForwardBuffer(null)).toBe(false);
      expect(hasStartupForwardBuffer(undefined)).toBe(false);
    });
  });

  it('新一轮切集加载会重置关闭遮罩的会话状态', () => {
    const state = {
      pendingInitialResumeTarget: 180,
      playbackStartNotified: true,
    };

    resetPlayerLoadingSessionState(state);

    expect(state.pendingInitialResumeTarget).toBeNull();
    expect(markPlayerLoadingSessionStarted(state)).toBe(true);
    expect(markPlayerLoadingSessionStarted(state)).toBe(false);
  });
});

it('准备阶段与媒体阶段共用扣除后台时间和有限前台宽限的时钟', () => {
  const { getVodStartupNow, beginVodStartupProgress } = jest.requireActual(
    '@/features/play/lib/playerLoading',
  );
  let now = 0;
  let hidden = false;
  jest.spyOn(performance, 'now').mockImplementation(() => now);
  jest.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  expect(getVodStartupNow()).toBe(0);
  now = 500;
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  now = 100_500;
  expect(getVodStartupNow()).toBe(500);
  const progress = beginVodStartupProgress(
    document.createElement('video'),
    'a',
  );
  expect(progress.startedAt).toBe(500);
  hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  now += 500;
  expect(getVodStartupNow()).toBe(500);
  now += 1500;
  expect(getVodStartupNow()).toBe(1500);
  jest.restoreAllMocks();
});
