import { act, renderHook } from '@testing-library/react';

import {
  type HistoryRestoreGate,
  isPlaybackCheckpointCompatibleWithDetail,
  isPlayRecordCompatibleWithDetail,
  peekHistoryRestoreEpisodeIndex,
  resolveNextStablePlaybackTime,
  resolvePlaybackRestoreCandidate,
  resolveProtectedPlaybackTime,
  saveCurrentPlayProgress,
  savePlaybackCheckpoint,
  shouldApplyHistoryRestore,
  usePlayProgress,
  waitForHistoryRestore,
} from '@/features/play/hooks/usePlayProgress';
import {
  clearMatchingPlaybackCheckpoint,
  readMatchingPlaybackCheckpoint,
  recordExplicitPlaybackSeek,
} from '@/features/play/lib/playProgressRestore';
import { PLAY_CHECKPOINT_KEY } from '@/features/play/lib/playTypes';
import type { ResumeMode } from '@/features/play/lib/resumePlayback';
import {
  readPlayRecordsForPlayback,
  reportPlaybackRecordsReadFailure,
  savePlayRecord,
} from '@/lib/db.client';
import { savePlayIntent } from '@/lib/play-intent';
import type { PlayRecord, SearchResult } from '@/lib/types';

jest.mock('@/lib/db.client', () => ({
  deletePlayRecord: jest.fn(),
  generateStorageKey: jest.fn(
    (source: string, id: string) => `${source}+${id}`,
  ),
  readPlayRecordsForPlayback: jest.fn(),
  reportPlaybackRecordsReadFailure: jest.fn(),
  savePlayRecord: jest.fn(),
}));

describe('usePlayProgress helpers', () => {
  const mockedSavePlayRecord = savePlayRecord as jest.MockedFunction<
    typeof savePlayRecord
  >;
  const detail = {
    id: 'id-a',
    title: '番剧A',
    poster: '',
    episodes: Array.from({ length: 12 }, (_, index) => `${index + 1}`),
    episodes_titles: [],
    source: 'source-a',
    source_name: '源A',
    year: '2024',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
  });

  it('异步历史读取不会覆盖已存在的 forced 恢复点', () => {
    expect(
      shouldApplyHistoryRestore({
        requestedSource: 'source-a',
        requestedId: 'id-a',
        requestedEpisodeIndex: 2,
        activeSource: 'source-a',
        activeId: 'id-a',
        activeEpisodeIndex: 2,
        allowAutoResume: true,
        pendingResumeTime: 456,
        pendingResumeMode: 'forced',
      }),
    ).toBe(false);
  });

  it('异步历史读取应用前会校验 source/id/episode 快照', () => {
    expect(
      shouldApplyHistoryRestore({
        requestedSource: 'source-a',
        requestedId: 'id-a',
        requestedEpisodeIndex: 2,
        activeSource: 'source-a',
        activeId: 'id-a',
        activeEpisodeIndex: 3,
        allowAutoResume: true,
        pendingResumeTime: null,
        pendingResumeMode: null,
      }),
    ).toBe(false);
  });

  it('快照一致且不存在 forced 恢复点时允许应用历史', () => {
    expect(
      shouldApplyHistoryRestore({
        requestedSource: 'source-a',
        requestedId: 'id-a',
        requestedEpisodeIndex: 2,
        activeSource: 'source-a',
        activeId: 'id-a',
        activeEpisodeIndex: 2,
        allowAutoResume: true,
        pendingResumeTime: 456,
        pendingResumeMode: 'history',
      }),
    ).toBe(true);
  });

  it('即使 forced 恢复点没有时间，也不能再让历史覆盖显式切集选择', () => {
    expect(
      shouldApplyHistoryRestore({
        requestedSource: 'source-a',
        requestedId: 'id-a',
        requestedEpisodeIndex: 8,
        activeSource: 'source-a',
        activeId: 'id-a',
        activeEpisodeIndex: 8,
        allowAutoResume: true,
        pendingResumeTime: 0,
        pendingResumeMode: 'forced',
      }),
    ).toBe(false);
  });

  it('首页记录比 checkpoint 更新时优先使用首页记录', () => {
    expect(
      resolvePlaybackRestoreCandidate({
        checkpoint: {
          source: 'source-a',
          id: 'id-a',
          episodeIndex: 7,
          currentTime: 1320,
          title: '番剧A',
          saveTime: 1000,
        },
        record: {
          title: '番剧A',
          source_name: '源A',
          year: '2024',
          cover: '',
          index: 8,
          total_episodes: 12,
          play_time: 180,
          total_time: 1500,
          save_time: 2000,
        },
        episodeCount: 12,
      }),
    ).toEqual({
      source: 'history',
      episodeIndex: 7,
      resumeTime: 180,
      resumeMode: 'history',
    });
  });

  it('分组源上游新增剧集后按分组标签恢复到原集', () => {
    expect(
      resolvePlaybackRestoreCandidate({
        checkpoint: null,
        record: {
          title: '番剧A',
          source_name: '源A',
          year: '2024',
          cover: '',
          index: 21,
          total_episodes: 22,
          group_index: 10,
          group_total: 11,
          group_label: '简中',
          play_time: 180,
          total_time: 1500,
          save_time: 2000,
        },
        episodeCount: 26,
        episodeGroups: [
          { label: '繁中', count: 13 },
          { label: '简中', count: 13 },
        ],
      }),
    ).toEqual({
      source: 'history',
      episodeIndex: 22,
      resumeTime: 180,
      resumeMode: 'history',
    });
  });

  it('checkpoint 更新时比首页记录更新时优先使用 checkpoint', () => {
    expect(
      resolvePlaybackRestoreCandidate({
        checkpoint: {
          source: 'source-a',
          id: 'id-a',
          episodeIndex: 7,
          currentTime: 240,
          title: '番剧A',
          saveTime: 3000,
        },
        record: {
          title: '番剧A',
          source_name: '源A',
          year: '2024',
          cover: '',
          index: 8,
          total_episodes: 12,
          play_time: 180,
          total_time: 1500,
          save_time: 2000,
        },
        episodeCount: 12,
      }),
    ).toEqual({
      source: 'checkpoint',
      episodeIndex: 7,
      resumeTime: 240,
      resumeMode: 'forced',
    });
  });

  it('零进度 checkpoint 不会覆盖首页已有进度', () => {
    expect(
      resolvePlaybackRestoreCandidate({
        checkpoint: {
          source: 'source-a',
          id: 'id-a',
          episodeIndex: 7,
          currentTime: 0,
          title: '番剧A',
          saveTime: 3000,
        },
        record: {
          title: '番剧A',
          source_name: '源A',
          year: '2024',
          cover: '',
          index: 8,
          total_episodes: 12,
          play_time: 180,
          total_time: 1500,
          save_time: 2000,
        },
        episodeCount: 12,
      }),
    ).toEqual({
      source: 'history',
      episodeIndex: 7,
      resumeTime: 180,
      resumeMode: 'history',
    });
  });

  it('历史记录集数越界时会裁剪到当前可播放范围', () => {
    expect(
      resolvePlaybackRestoreCandidate({
        checkpoint: null,
        record: {
          title: '番剧A',
          source_name: '源A',
          year: '2024',
          cover: '',
          index: 99,
          total_episodes: 99,
          play_time: 180,
          total_time: 1500,
          save_time: 2000,
        },
        episodeCount: 12,
      }),
    ).toEqual({
      source: 'history',
      episodeIndex: 11,
      resumeTime: 180,
      resumeMode: 'history',
    });
  });

  it('分组源缺少分组信息时会退化成过期绝对集索引', () => {
    const staleGroupedRecord = {
      title: '番剧A',
      source_name: '源A',
      year: '2024',
      cover: '',
      index: 32,
      total_episodes: 43,
      group_index: 10,
      group_total: 21,
      group_label: '第2季【全23话】',
      play_time: 180,
      total_time: 1500,
      save_time: 2000,
    };

    expect(
      resolvePlaybackRestoreCandidate({
        checkpoint: null,
        record: staleGroupedRecord,
        episodeCount: 59,
      }),
    ).toEqual({
      source: 'history',
      episodeIndex: 31,
      resumeTime: 180,
      resumeMode: 'history',
    });

    expect(
      resolvePlaybackRestoreCandidate({
        checkpoint: null,
        record: staleGroupedRecord,
        episodeCount: 59,
        episodeGroups: [
          { label: '第1季【全24话】', count: 24 },
          { label: '第2季【全23话】', count: 23 },
          { label: '第3季 前篇【全12话】', count: 12 },
        ],
      }),
    ).toEqual({
      source: 'history',
      episodeIndex: 33,
      resumeTime: 180,
      resumeMode: 'history',
    });
  });

  it('source/id 相同但标题不同时不使用历史记录', () => {
    expect(
      isPlayRecordCompatibleWithDetail(
        {
          title: '番剧B',
          source_name: '源A',
          year: '2024',
          cover: '',
          index: 1,
          total_episodes: 12,
          play_time: 1320,
          total_time: 1500,
          save_time: 2000,
        },
        detail,
      ),
    ).toBe(false);
  });

  it('source/id 相同但年份不同时不使用历史记录', () => {
    expect(
      isPlayRecordCompatibleWithDetail(
        {
          title: '番剧A',
          source_name: '源A',
          year: '2023',
          cover: '',
          index: 1,
          total_episodes: 12,
          play_time: 1320,
          total_time: 1500,
          save_time: 2000,
        },
        detail,
      ),
    ).toBe(false);
  });

  it('source/id 相同但 checkpoint 标题不同时不使用检查点', () => {
    expect(
      isPlaybackCheckpointCompatibleWithDetail(
        {
          source: 'source-a',
          id: 'id-a',
          episodeIndex: 0,
          currentTime: 1320,
          title: '番剧B',
          saveTime: 2000,
        },
        detail,
      ),
    ).toBe(false);
  });

  it('起播前预判续播的集与恢复取舍一致：不采用标题不符的记录，恢复点较新时取恢复点', () => {
    const record = {
      title: '番剧A',
      source_name: '源A',
      year: '2024',
      cover: '',
      index: 8,
      total_episodes: 12,
      play_time: 180,
      total_time: 1500,
      save_time: 2000,
    };
    const key = 'source-a+id-a';

    expect(peekHistoryRestoreEpisodeIndex(detail, null)).toBeNull();
    expect(peekHistoryRestoreEpisodeIndex(detail, { [key]: record })).toBe(7);
    expect(
      peekHistoryRestoreEpisodeIndex(detail, {
        [key]: { ...record, title: '番剧B' },
      }),
    ).toBeNull();

    sessionStorage.setItem(
      PLAY_CHECKPOINT_KEY,
      JSON.stringify({
        source: 'source-a',
        id: 'id-a',
        episodeIndex: 4,
        currentTime: 240,
        title: '番剧A',
        saveTime: Date.now(),
      }),
    );
    expect(peekHistoryRestoreEpisodeIndex(detail, { [key]: record })).toBe(4);
  });

  it('保存进度时会优先使用播放器时间，否则回退到最近稳定进度', () => {
    expect(resolveProtectedPlaybackTime(331.8, 180)).toBe(331);
    expect(resolveProtectedPlaybackTime(0.2, 330)).toBe(330);
    expect(resolveProtectedPlaybackTime(0, 0)).toBe(0);
  });

  it('目标集尚未真正起播前不会回写旧稳定进度', () => {
    expect(resolveNextStablePlaybackTime(1320.8, 0, true)).toBe(0);
    expect(resolveNextStablePlaybackTime(1320.8, 0, false)).toBe(1320);
  });

  it('切到目标集但尚未起播前不会把旧集进度保存到记录', async () => {
    await saveCurrentPlayProgress(
      {
        current: {
          currentTime: 1320.8,
          duration: 1500,
        },
      } as any,
      { current: 'source-a' },
      { current: 'id-a' },
      { current: '番剧A' },
      {
        current: {
          source_name: '源A',
          year: '2024',
          poster: '',
          episodes: Array.from({ length: 12 }, (_, index) => `${index + 1}`),
        },
      } as any,
      { current: 8 },
      { current: 1320 },
      { current: true },
      {
        current: {
          inFlight: false,
          pending: new Map(),
          lastSavedFingerprint: null,
        },
      },
      { current: 0 },
      '番剧A',
    );

    expect(mockedSavePlayRecord).not.toHaveBeenCalled();
  });

  it('单组详情保存进度仍携带组身份', async () => {
    await saveCurrentPlayProgress(
      { current: { currentTime: 120, duration: 1500 } } as any,
      { current: 'source-a' },
      { current: 'id-a' },
      { current: '番剧A' },
      {
        current: {
          ...detail,
          episode_groups: [{ label: 'Ksvideo', count: 12 }],
        },
      },
      { current: 2 },
      { current: 120 },
      { current: false },
      {
        current: {
          inFlight: false,
          pending: new Map(),
          lastSavedFingerprint: null,
        },
      },
      { current: 0 },
      '番剧A',
    );
    expect(mockedSavePlayRecord).toHaveBeenCalledWith(
      'source-a',
      'id-a',
      expect.objectContaining({
        index: 3,
        group_index: 3,
        group_total: 12,
        group_label: 'Ksvideo',
      }),
    );
  });

  it('保存进度携带当前详情的作品状态', async () => {
    await saveCurrentPlayProgress(
      { current: { currentTime: 120, duration: 1500 } } as any,
      { current: 'source-a' },
      { current: 'id-a' },
      { current: '番剧A' },
      { current: { ...detail, series_status: 'ended' } },
      { current: 0 },
      { current: 120 },
      { current: false },
      {
        current: {
          inFlight: false,
          pending: new Map(),
          lastSavedFingerprint: null,
        },
      },
      { current: 0 },
      '番剧A',
    );
    expect(mockedSavePlayRecord).toHaveBeenCalledWith(
      'source-a',
      'id-a',
      expect.objectContaining({ series_status: 'ended' }),
    );
  });

  it('接近结尾主动切到下一集时按看完保存离开的集', async () => {
    const save = (time: number, leavingForNext: boolean) =>
      saveCurrentPlayProgress(
        { current: { currentTime: time, duration: 2832 } } as any,
        { current: 'source-a' },
        { current: 'id-a' },
        { current: '番剧A' },
        { current: detail },
        { current: 0 },
        { current: time },
        { current: false },
        {
          current: {
            inFlight: false,
            pending: new Map(),
            lastSavedFingerprint: null,
          },
        },
        { current: 0 },
        '番剧A',
        false,
        leavingForNext,
      );
    await save(2793, true);
    expect(mockedSavePlayRecord).toHaveBeenLastCalledWith(
      'source-a',
      'id-a',
      expect.objectContaining({ play_time: 2832, total_time: 2832 }),
    );
    await save(2793, false);
    expect(mockedSavePlayRecord).toHaveBeenLastCalledWith(
      'source-a',
      'id-a',
      expect.objectContaining({ play_time: 2793 }),
    );
    await save(2400, true);
    expect(mockedSavePlayRecord).toHaveBeenLastCalledWith(
      'source-a',
      'id-a',
      expect.objectContaining({ play_time: 2400 }),
    );
  });

  it('起播前的 0 进度不写 checkpoint，避免覆盖真实进度', () => {
    savePlaybackCheckpoint(
      { current: 'source-a' },
      { current: 'id-a' },
      { current: 0 },
      { current: '番剧A' },
      { current: null } as any,
      { current: 0 },
      { current: false },
    );

    expect(sessionStorage.getItem(PLAY_CHECKPOINT_KEY)).toBeNull();
  });

  it.each([false, true])(
    'checkpoint 保存组身份并跨重排/删组（%s）恢复同一集时间',
    (single) => {
      savePlaybackCheckpoint(
        { current: 'source-a' },
        { current: 'id-a' },
        { current: 12 },
        { current: '番剧A' },
        { current: { currentTime: 886.4 } } as any,
        { current: 886 },
        { current: false },
        undefined,
        {
          ...detail,
          episodes: Array.from({ length: 22 }, (_, i) => `${i}`),
          episode_groups: [
            { label: 'hongguo', count: 10 },
            { label: 'Ksvideo', count: 12 },
          ],
        },
      );
      const checkpoint = readMatchingPlaybackCheckpoint(
        { current: 'source-a' },
        { current: 'id-a' },
      );
      expect(checkpoint).toMatchObject({
        episodeIndex: 12,
        group_index: 3,
        group_total: 12,
        group_label: 'Ksvideo',
      });
      expect(
        resolvePlaybackRestoreCandidate({
          checkpoint,
          episodeCount: single ? 12 : 22,
          episodeGroups: single
            ? [{ label: 'Ksvideo', count: 12 }]
            : [
                { label: 'Ksvideo', count: 12 },
                { label: 'hongguo', count: 10 },
              ],
          record: {
            title: '番剧A',
            source_name: '源A',
            year: '2024',
            cover: '',
            index: 13,
            total_episodes: 22,
            group_index: 3,
            group_total: 12,
            group_label: 'Ksvideo',
            play_time: 600,
            total_time: 1500,
            save_time: 1,
          },
        }),
      ).toEqual({
        source: 'checkpoint',
        episodeIndex: 2,
        resumeTime: 886,
        resumeMode: 'forced',
      });
    },
  );

  it('旧格式 checkpoint 较新也不能压过已确认的分组记录身份', () => {
    expect(
      resolvePlaybackRestoreCandidate({
        checkpoint: {
          source: 'source-a',
          id: 'id-a',
          episodeIndex: 12,
          currentTime: 886,
          title: '番剧A',
          saveTime: 2000,
        },
        record: {
          title: '番剧A',
          source_name: '源A',
          year: '2024',
          cover: '',
          index: 13,
          total_episodes: 22,
          group_index: 3,
          group_total: 12,
          group_label: 'Ksvideo',
          play_time: 600,
          total_time: 1500,
          save_time: 1000,
        },
        episodeCount: 22,
        episodeGroups: [
          { label: 'Ksvideo', count: 12 },
          { label: 'hongguo', count: 10 },
        ],
      }),
    ).toEqual({
      source: 'history',
      episodeIndex: 2,
      resumeTime: 600,
      resumeMode: 'history',
    });
  });

  it('单组 checkpoint 仍保存标签，后续加回前置线路能够定位', () => {
    savePlaybackCheckpoint(
      { current: 'source-a' },
      { current: 'id-a' },
      { current: 2 },
      { current: '番剧A' },
      { current: { currentTime: 886 } } as any,
      { current: 886 },
      { current: false },
      undefined,
      { ...detail, episode_groups: [{ label: 'Ksvideo', count: 12 }] },
    );
    const checkpoint = readMatchingPlaybackCheckpoint(
      { current: 'source-a' },
      { current: 'id-a' },
    );
    expect(
      resolvePlaybackRestoreCandidate({
        checkpoint,
        episodeCount: 22,
        episodeGroups: [
          { label: 'hongguo', count: 10 },
          { label: 'Ksvideo', count: 12 },
        ],
      }),
    ).toMatchObject({ episodeIndex: 12, resumeTime: 886 });
  });

  it('存储不可用时 checkpoint 读取与清理安全退回无记录', () => {
    const get = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('blocked');
      });
    const remove = jest
      .spyOn(Storage.prototype, 'removeItem')
      .mockImplementation(() => {
        throw new Error('blocked');
      });
    expect(
      readMatchingPlaybackCheckpoint(
        { current: 'source-a' },
        { current: 'id-a' },
      ),
    ).toBeNull();
    expect(() =>
      clearMatchingPlaybackCheckpoint(
        { current: 'source-a' },
        { current: 'id-a' },
      ),
    ).not.toThrow();
    get.mockRestore();
    remove.mockRestore();
  });

  it('已起播时正常写入 checkpoint', () => {
    savePlaybackCheckpoint(
      { current: 'source-a' },
      { current: 'id-a' },
      { current: 4 },
      { current: '番剧A' },
      { current: { currentTime: 886.4 } } as any,
      { current: 886 },
      { current: false },
    );

    const stored = JSON.parse(
      sessionStorage.getItem(PLAY_CHECKPOINT_KEY) || '{}',
    );
    expect(stored.episodeIndex).toBe(4);
    expect(stored.currentTime).toBe(886);
  });

  it('切到目标集但尚未起播前不会写入错误 checkpoint', () => {
    savePlaybackCheckpoint(
      { current: 'source-a' },
      { current: 'id-a' },
      { current: 8 },
      { current: '番剧A' },
      {
        current: {
          currentTime: 1320.8,
        },
      } as any,
      { current: 1320 },
      { current: true },
    );

    expect(sessionStorage.getItem(PLAY_CHECKPOINT_KEY)).toBeNull();
  });
});

describe('usePlayProgress 历史恢复与起播握手', () => {
  const mockedReadPlayRecords =
    readPlayRecordsForPlayback as jest.MockedFunction<
      typeof readPlayRecordsForPlayback
    >;
  // 网络结果由它决定
  const mockedNetworkRecords = jest.fn<
    Promise<Record<string, PlayRecord>>,
    [string[]]
  >();
  const detail: SearchResult = {
    id: 'id-a',
    title: '番剧A',
    poster: '',
    episodes: Array.from({ length: 12 }, (_, index) => `${index + 1}`),
    episodes_titles: [],
    source: 'source-a',
    source_name: '源A',
    year: '2024',
  };
  const recordKey = 'source-a+id-a';
  const recordAtEpisode9: PlayRecord = {
    title: '番剧A',
    source_name: '源A',
    year: '2024',
    cover: '',
    index: 9,
    total_episodes: 12,
    play_time: 600,
    total_time: 1500,
    save_time: 2000,
  };

  function createHistoryRestoreGate(): HistoryRestoreGate {
    return { playRecords: null, settledKey: '', listeners: new Set() };
  }

  function renderHistoryRestore(
    gate: HistoryRestoreGate,
    episodeIndex = 0,
    onPlayRecordLoaded?: (key: string, record: PlayRecord | undefined) => void,
    party: Pick<
      Parameters<typeof usePlayProgress>[0],
      'resolveExternalStart' | 'isProgressHeld'
    > = {},
  ) {
    const refs = {
      artPlayerRef: { current: null },
      currentSourceRef: { current: detail.source },
      currentIdRef: { current: detail.id },
      videoTitleRef: { current: detail.title },
      detailRef: { current: detail as SearchResult | null },
      currentEpisodeIndexRef: { current: episodeIndex },
      resumeTimeRef: { current: null as number | null },
      resumeModeRef: { current: null as ResumeMode },
      allowAutoResumeRef: { current: true },
      stableCurrentTimeRef: { current: 0 },
      clearTargetEpisodeProgressRef: { current: false },
      saveStateRef: {
        current: {
          inFlight: false,
          pending: new Map(),
          lastSavedFingerprint: null,
        },
      },
      lastSaveTimeRef: { current: 0 },
      saveIntervalRef: { current: null },
      wakeLockRef: { current: null },
      historyRestoreGateRef: { current: gate },
    };
    const setCurrentEpisodeIndex = jest.fn();
    const onRestoreEpisodeChange = jest.fn();
    const cleanupPlayer = jest.fn();
    const view = renderHook(
      ({ currentDetail }: { currentDetail: SearchResult }) =>
        usePlayProgress({
          ...refs,
          searchTitle: detail.title,
          currentSource: detail.source,
          currentId: detail.id,
          currentEpisodeIndex: episodeIndex,
          detail: currentDetail,
          setCurrentEpisodeIndex,
          onRestoreEpisodeChange,
          cleanupPlayer,
          onPlayRecordLoaded,
          ...party,
        }),
      { initialProps: { currentDetail: detail } },
    );
    return { ...view, refs, setCurrentEpisodeIndex, onRestoreEpisodeChange };
  }

  it.each(['hidden', 'pagehide', 'beforeunload', 'unmount'])(
    '%s 立即保存最新进度，后续退出事件保持去重',
    async (trigger) => {
      const { refs, unmount } = renderHistoryRestore(
        createHistoryRestoreGate(),
      );
      await flushMicrotasks();
      refs.artPlayerRef.current = { currentTime: 123, duration: 1500 } as any;
      refs.stableCurrentTimeRef.current = 123;
      await act(async () => {
        if (trigger === 'unmount') unmount();
        else if (trigger === 'hidden') {
          jest
            .spyOn(document, 'visibilityState', 'get')
            .mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
        } else window.dispatchEvent(new Event(trigger));
      });
      expect(savePlayRecord).toHaveBeenCalledTimes(1);
      expect(savePlayRecord).toHaveBeenCalledWith(
        detail.source,
        detail.id,
        expect.objectContaining({ play_time: 123 }),
      );
      await act(async () => window.dispatchEvent(new Event('pagehide')));
      expect(savePlayRecord).toHaveBeenCalledTimes(1);
      jest.restoreAllMocks();
    },
  );

  // 只冲刷微任务不推进计时器，放行只可能来自历史恢复的信号
  async function flushMicrotasks() {
    await act(async () => {
      for (let tick = 0; tick < 10; tick += 1) {
        await Promise.resolve();
      }
    });
  }

  function trackRelease(gate: HistoryRestoreGate) {
    const released = jest.fn();
    void waitForHistoryRestore(gate, detail, 1_000).then(released);
    return released;
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockedNetworkRecords.mockReset();
    mockedNetworkRecords.mockResolvedValue({});
    mockedReadPlayRecords.mockImplementation(mockedNetworkRecords);
    sessionStorage.clear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('跟随观影室时按房间的集与位置起播，不受个人历史影响', async () => {
    mockedNetworkRecords.mockResolvedValue({ [recordKey]: recordAtEpisode9 });
    const gate = createHistoryRestoreGate();
    const { refs, setCurrentEpisodeIndex } = renderHistoryRestore(
      gate,
      0,
      undefined,
      { resolveExternalStart: () => ({ episodeIndex: 3, resumeTime: 77 }) },
    );
    const released = trackRelease(gate);
    await flushMicrotasks();
    expect(released).toHaveBeenCalled();
    expect(setCurrentEpisodeIndex.mock.calls).toEqual([[3]]);
    expect(refs.resumeTimeRef.current).toBe(77);
    expect(refs.resumeModeRef.current).toBe('forced');
  });

  it('观影室内未看满时长前离开不写个人进度', async () => {
    let held = true;
    const { refs, unmount } = renderHistoryRestore(
      createHistoryRestoreGate(),
      0,
      undefined,
      { isProgressHeld: () => held },
    );
    await flushMicrotasks();
    refs.artPlayerRef.current = { currentTime: 123, duration: 1500 } as any;
    refs.stableCurrentTimeRef.current = 123;
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    expect(savePlayRecord).not.toHaveBeenCalled();
    held = false;
    await act(async () => unmount());
    expect(savePlayRecord).toHaveBeenCalledTimes(1);
  });

  it('写好续播的集和时间才放行起播，复用起播前已发出的播放记录请求', async () => {
    let resolveRecords!: (records: Record<string, PlayRecord>) => void;
    const gate = createHistoryRestoreGate();
    gate.playRecords = new Promise((resolve) => {
      resolveRecords = resolve;
    });
    const { refs, setCurrentEpisodeIndex } = renderHistoryRestore(gate);
    let stateAtRelease: unknown = null;
    void waitForHistoryRestore(gate, detail, 1_000).then(() => {
      stateAtRelease = {
        episodeIndexes: setCurrentEpisodeIndex.mock.calls.map(
          ([value]) => value,
        ),
        resumeTime: refs.resumeTimeRef.current,
        resumeMode: refs.resumeModeRef.current,
      };
    });

    await flushMicrotasks();
    expect(stateAtRelease).toBeNull();

    resolveRecords({ [recordKey]: recordAtEpisode9 });
    await flushMicrotasks();

    expect(stateAtRelease).toEqual({
      episodeIndexes: [8],
      resumeTime: 600,
      resumeMode: 'history',
    });
    expect(mockedNetworkRecords).not.toHaveBeenCalled();
  });

  it('历史等待超时后迟到换集，在更新集索引前开启新播放意图', async () => {
    let resolveRecords!: (records: Record<string, PlayRecord>) => void;
    const gate = createHistoryRestoreGate();
    gate.playRecords = new Promise((resolve) => {
      resolveRecords = resolve;
    });
    const { refs, setCurrentEpisodeIndex, onRestoreEpisodeChange } =
      renderHistoryRestore(gate);
    const released = trackRelease(gate);
    await act(async () => jest.advanceTimersByTime(1_000));
    expect(released).toHaveBeenCalledTimes(1);
    expect(onRestoreEpisodeChange).not.toHaveBeenCalled();
    onRestoreEpisodeChange.mockImplementation(() => {
      expect(refs.currentEpisodeIndexRef.current).toBe(0);
      expect(setCurrentEpisodeIndex).not.toHaveBeenCalled();
    });
    resolveRecords({ [recordKey]: recordAtEpisode9 });
    await flushMicrotasks();
    expect(onRestoreEpisodeChange).toHaveBeenCalledTimes(1);
    expect(setCurrentEpisodeIndex).toHaveBeenCalledWith(8);
    expect(refs.resumeTimeRef.current).toBe(600);
  });

  function attachPlayingPlayer(
    refs: ReturnType<typeof renderHistoryRestore>['refs'],
    currentTime: number,
  ) {
    const player = { currentTime, duration: 1500, notice: { show: '' } };
    (refs.artPlayerRef as { current: unknown }).current = player;
    // 默认集已自然播放超过自动续播窗口
    refs.allowAutoResumeRef.current = false;
    return player;
  }

  it('播放记录迟到前不保存默认集进度，记录到达后仍换到续播的集', async () => {
    let resolveRecords!: (records: Record<string, PlayRecord>) => void;
    const gate = createHistoryRestoreGate();
    gate.playRecords = new Promise((resolve) => {
      resolveRecords = resolve;
    });
    const { result, refs, setCurrentEpisodeIndex, onRestoreEpisodeChange } =
      renderHistoryRestore(gate);
    await act(async () => jest.advanceTimersByTime(1_000));
    attachPlayingPlayer(refs, 30);

    await act(async () => {
      await result.current.saveCurrentPlayProgress();
      await result.current.saveCurrentPlayProgress(true);
      result.current.savePlaybackCheckpoint();
    });
    expect(savePlayRecord).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(PLAY_CHECKPOINT_KEY)).toBeNull();

    resolveRecords({ [recordKey]: recordAtEpisode9 });
    await flushMicrotasks();
    expect(onRestoreEpisodeChange).toHaveBeenCalledTimes(1);
    expect(setCurrentEpisodeIndex).toHaveBeenCalledWith(8);
    expect(refs.resumeTimeRef.current).toBe(600);
  });

  it('记录迟到时当前集就是续播的集，直接跳到续播时间', async () => {
    let resolveRecords!: (records: Record<string, PlayRecord>) => void;
    const gate = createHistoryRestoreGate();
    gate.playRecords = new Promise((resolve) => {
      resolveRecords = resolve;
    });
    const { refs, result } = renderHistoryRestore(gate, 8);
    const showResumePrompt = jest.fn();
    result.current.startStateRef.current.showResumePrompt = showResumePrompt;
    await act(async () => jest.advanceTimersByTime(1_000));
    const player = attachPlayingPlayer(refs, 30);

    resolveRecords({ [recordKey]: recordAtEpisode9 });
    await flushMicrotasks();
    expect(player.currentTime).toBe(600);
    expect(refs.resumeTimeRef.current).toBeNull();
    expect(showResumePrompt).toHaveBeenCalledTimes(1);
    expect(player.notice.show).toBe('');
  });

  it('记录迟到前用户拖动过进度，按用户选择继续播放并恢复保存', async () => {
    let resolveRecords!: (records: Record<string, PlayRecord>) => void;
    const gate = createHistoryRestoreGate();
    gate.playRecords = new Promise((resolve) => {
      resolveRecords = resolve;
    });
    const { result, refs, setCurrentEpisodeIndex } = renderHistoryRestore(gate);
    await act(async () => jest.advanceTimersByTime(1_000));
    attachPlayingPlayer(refs, 300);
    recordExplicitPlaybackSeek(refs.stableCurrentTimeRef, 300);

    resolveRecords({ [recordKey]: recordAtEpisode9 });
    await flushMicrotasks();
    expect(setCurrentEpisodeIndex).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.saveCurrentPlayProgress();
    });
    expect(savePlayRecord).toHaveBeenCalledWith(
      detail.source,
      detail.id,
      expect.objectContaining({ index: 1, play_time: 300 }),
    );
  });

  async function advance(ms: number) {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
    await flushMicrotasks();
  }

  it('读取失败不当作没有记录：保存保持阻断并重试，读到后按记录恢复', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gate = createHistoryRestoreGate();
    gate.playRecords = Promise.reject(new Error('network'));
    mockedNetworkRecords
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({ [recordKey]: recordAtEpisode9 });
    const { result, refs, setCurrentEpisodeIndex } = renderHistoryRestore(gate);
    const released = trackRelease(gate);
    await flushMicrotasks();
    expect(released).toHaveBeenCalledTimes(1);
    attachPlayingPlayer(refs, 30);

    expect(reportPlaybackRecordsReadFailure).not.toHaveBeenCalled();
    await advance(1_000);
    expect(mockedNetworkRecords).toHaveBeenCalledTimes(1);
    expect(reportPlaybackRecordsReadFailure).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.saveCurrentPlayProgress(true);
      result.current.savePlaybackCheckpoint();
    });
    expect(savePlayRecord).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(PLAY_CHECKPOINT_KEY)).toBeNull();
    expect(setCurrentEpisodeIndex).not.toHaveBeenCalled();

    await advance(2_000);
    expect(mockedNetworkRecords).toHaveBeenCalledTimes(2);
    expect(reportPlaybackRecordsReadFailure).toHaveBeenCalledTimes(1);
    expect(setCurrentEpisodeIndex).toHaveBeenCalledWith(8);
    expect(refs.resumeTimeRef.current).toBe(600);
  });

  it('等记录期间用户选了别的集，这一集的进度照常保存，记录到达后不再换集', async () => {
    let resolveRecords!: (records: Record<string, PlayRecord>) => void;
    const gate = createHistoryRestoreGate();
    gate.playRecords = new Promise((resolve) => {
      resolveRecords = resolve;
    });
    const { result, refs, setCurrentEpisodeIndex } = renderHistoryRestore(gate);
    await advance(1_000);
    refs.currentEpisodeIndexRef.current = 3;
    attachPlayingPlayer(refs, 120);

    await act(async () => {
      await result.current.saveCurrentPlayProgress();
    });
    expect(savePlayRecord).toHaveBeenCalledWith(
      detail.source,
      detail.id,
      expect.objectContaining({ index: 4, play_time: 120 }),
    );

    resolveRecords({ [recordKey]: recordAtEpisode9 });
    await flushMicrotasks();
    expect(setCurrentEpisodeIndex).not.toHaveBeenCalled();
  });

  it('当前集已是续播的集时不再换集，续播时间照样写入', async () => {
    mockedNetworkRecords.mockResolvedValue({
      [recordKey]: recordAtEpisode9,
    });
    const gate = createHistoryRestoreGate();
    const { refs, setCurrentEpisodeIndex, onRestoreEpisodeChange } =
      renderHistoryRestore(gate, 8);
    const released = trackRelease(gate);

    await flushMicrotasks();

    expect(released).toHaveBeenCalledTimes(1);
    expect(setCurrentEpisodeIndex).not.toHaveBeenCalled();
    expect(onRestoreEpisodeChange).not.toHaveBeenCalled();
    expect(refs.resumeTimeRef.current).toBe(600);
    expect(refs.resumeModeRef.current).toBe('history');
  });

  it('恢复点比播放记录新时仍按恢复点续播', async () => {
    savePlaybackCheckpoint(
      { current: detail.source },
      { current: detail.id },
      { current: 4 },
      { current: detail.title },
      { current: { currentTime: 240 } } as any,
      { current: 240 },
      { current: false },
    );
    mockedNetworkRecords.mockResolvedValue({
      [recordKey]: recordAtEpisode9,
    });
    const gate = createHistoryRestoreGate();
    const { refs, setCurrentEpisodeIndex } = renderHistoryRestore(gate);
    const released = trackRelease(gate);

    await flushMicrotasks();

    expect(released).toHaveBeenCalledTimes(1);
    expect(setCurrentEpisodeIndex).toHaveBeenCalledWith(4);
    expect(refs.resumeTimeRef.current).toBe(240);
    expect(refs.resumeModeRef.current).toBe('forced');
  });

  it('恢复点在目标真正起播后才清除，起播失败再刷新仍能恢复', async () => {
    savePlaybackCheckpoint(
      { current: detail.source },
      { current: detail.id },
      { current: 4 },
      { current: detail.title },
      { current: { currentTime: 1000 } } as any,
      { current: 1000 },
      { current: false },
    );
    const gate = createHistoryRestoreGate();
    renderHistoryRestore(gate);
    await flushMicrotasks();
    expect(sessionStorage.getItem(PLAY_CHECKPOINT_KEY)).not.toBeNull();

    clearMatchingPlaybackCheckpoint(
      { current: 'other-source' },
      { current: detail.id },
    );
    expect(sessionStorage.getItem(PLAY_CHECKPOINT_KEY)).not.toBeNull();

    clearMatchingPlaybackCheckpoint(
      { current: detail.source },
      { current: detail.id },
    );
    expect(sessionStorage.getItem(PLAY_CHECKPOINT_KEY)).toBeNull();
  });

  it('没有可用记录或读取失败时也立即放行，不等到上限', async () => {
    const noRecordGate = createHistoryRestoreGate();
    const { setCurrentEpisodeIndex } = renderHistoryRestore(noRecordGate);
    const releasedWithoutRecord = trackRelease(noRecordGate);
    await flushMicrotasks();
    expect(releasedWithoutRecord).toHaveBeenCalledTimes(1);
    expect(setCurrentEpisodeIndex).not.toHaveBeenCalled();

    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failedGate = createHistoryRestoreGate();
    failedGate.playRecords = Promise.reject(new Error('network'));
    renderHistoryRestore(failedGate);
    const releasedAfterFailure = trackRelease(failedGate);
    await flushMicrotasks();
    expect(releasedAfterFailure).toHaveBeenCalledTimes(1);
  });

  it('播放意图直接放行，不读取播放记录', async () => {
    savePlayIntent({
      source: detail.source,
      id: detail.id,
      episodeIndex: 4,
      resumeTime: 300,
    });
    const gate = createHistoryRestoreGate();
    const { refs, setCurrentEpisodeIndex } = renderHistoryRestore(gate);
    const released = trackRelease(gate);

    await flushMicrotasks();

    expect(released).toHaveBeenCalledTimes(1);
    expect(setCurrentEpisodeIndex).toHaveBeenCalledWith(4);
    expect(refs.resumeTimeRef.current).toBe(300);
    expect(refs.resumeModeRef.current).toBe('forced');
    expect(mockedNetworkRecords).not.toHaveBeenCalled();
  });

  it('读取记录期间详情刷新复用在途恢复，决策只提交一次', async () => {
    let resolveFirstRead!: (records: Record<string, PlayRecord>) => void;
    mockedNetworkRecords
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstRead = resolve;
          }),
      )
      .mockResolvedValue({ [recordKey]: recordAtEpisode9 });
    const gate = createHistoryRestoreGate();
    const { refs, rerender, setCurrentEpisodeIndex } =
      renderHistoryRestore(gate);
    const released = trackRelease(gate);

    const refreshedDetail = { ...detail };
    refs.detailRef.current = refreshedDetail;
    rerender({ currentDetail: refreshedDetail });
    expect(released).not.toHaveBeenCalled();
    resolveFirstRead({ [recordKey]: recordAtEpisode9 });
    await flushMicrotasks();

    expect(released).toHaveBeenCalledTimes(1);
    expect(setCurrentEpisodeIndex).toHaveBeenCalledWith(8);
    expect(refs.resumeTimeRef.current).toBe(600);

    resolveFirstRead({ [recordKey]: recordAtEpisode9 });
    await flushMicrotasks();
    expect(setCurrentEpisodeIndex).toHaveBeenCalledTimes(1);
  });

  it('没有信号时到上限才放行', async () => {
    const gate = createHistoryRestoreGate();
    const released = trackRelease(gate);

    await act(async () => {
      jest.advanceTimersByTime(999);
    });
    expect(released).not.toHaveBeenCalled();

    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(released).toHaveBeenCalledTimes(1);
    expect(gate.listeners.size).toBe(0);
  });
});

describe('播放记录持久化边界', () => {
  const detail = {
    id: 'b',
    source: 'b',
    source_name: 'B',
    title: 'test',
    episodes: ['1', '2', '3'],
    episodes_titles: [],
    poster: '',
    year: '2024',
  };
  const save = savePlayRecord as jest.MockedFunction<typeof savePlayRecord>;
  function setup() {
    const player = { current: { currentTime: 120, duration: 1500 } };
    const stable = { current: 120 };
    const blocked = { current: false };
    const onSaved = jest.fn();
    const state: {
      current: import('@/features/play/hooks/usePlayProgress').PlayProgressSaveState;
    } = {
      current: {
        inFlight: false,
        pending: new Map(),
        lastSavedFingerprint: null,
        onSaved,
      },
    };
    const source = { current: 'b' };
    const id = { current: 'b' };
    const episode = { current: 0 };
    const lastSaveTime = { current: 0 };
    const run = (immediate = false) =>
      saveCurrentPlayProgress(
        player as any,
        source,
        id,
        { current: 'test' },
        { current: detail },
        episode,
        stable,
        blocked,
        state,
        lastSaveTime,
        '',
        immediate,
      );
    return {
      player,
      stable,
      blocked,
      onSaved,
      state,
      source,
      id,
      episode,
      run,
    };
  }
  beforeEach(() => {
    jest.useFakeTimers();
    save.mockReset();
    sessionStorage.clear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function advanceSaveWindow() {
    jest.advanceTimersByTime(5_000);
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
  }

  it('自动播放被拒的零进度和保存失败都不触发旧源清理', async () => {
    const ctx = setup();
    ctx.player.current.currentTime = 0;
    ctx.stable.current = 0;
    await ctx.run();
    expect(save).not.toHaveBeenCalled();
    expect(ctx.onSaved).not.toHaveBeenCalled();
    ctx.player.current.currentTime = 120;
    save.mockRejectedValueOnce(new Error('offline'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    await ctx.run();
    expect(ctx.onSaved).not.toHaveBeenCalled();
    save.mockResolvedValueOnce();
    await advanceSaveWindow();
    await ctx.run();
    expect(ctx.onSaved).toHaveBeenCalledWith('b', 'b');
    log.mockRestore();
  });

  it('进度未变时普通、暂停与退出保存共用去重，失败允许重试', async () => {
    const ctx = setup();
    await ctx.run();
    await ctx.run();
    await ctx.run(true);
    expect(save).toHaveBeenCalledTimes(1);
    ctx.player.current.currentTime = 121;
    await ctx.run();
    expect(save).toHaveBeenCalledTimes(1);
    await advanceSaveWindow();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    '新进度在途时拖回已保存的位置仍提交新序号（立即=%s）',
    async (immediate) => {
      const ctx = setup();
      await ctx.run();
      let finish!: () => void;
      save.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      ctx.player.current.currentTime = 180;
      await advanceSaveWindow();
      const pending = ctx.run();
      ctx.player.current.currentTime = 120;
      await ctx.run(immediate);
      finish();
      await pending;
      await advanceSaveWindow();
      expect(
        save.mock.calls.map(([, , record]) => [
          record.play_time,
          record.progress_sequence,
        ]),
      ).toEqual([
        [120, 1],
        [180, 2],
        [120, 3],
      ]);
      await ctx.run(true);
      expect(save).toHaveBeenCalledTimes(3);
    },
  );

  it('连续采样只保留最新快照，尾次保存无需新的媒体事件', async () => {
    const ctx = setup();
    const onEpisodeProgress = jest.fn();
    ctx.state.current.onEpisodeProgress = onEpisodeProgress;
    await ctx.run();
    for (const time of [180, 90, 120]) {
      ctx.player.current.currentTime = time;
      await ctx.run();
    }
    expect(save).toHaveBeenCalledTimes(1);
    expect(onEpisodeProgress).toHaveBeenCalledTimes(4);
    await advanceSaveWindow();
    expect(
      save.mock.calls.map(([, , record]) => [
        record.play_time,
        record.progress_sequence,
      ]),
    ).toEqual([
      [120, 1],
      [120, 4],
    ]);
    expect(ctx.state.current.pending.size).toBe(0);
    expect(ctx.state.current.saveTimer).toBeUndefined();
  });

  it('退出立即冲刷限频中的最新进度并取消尾次计时器', async () => {
    const ctx = setup();
    await ctx.run();
    ctx.player.current.currentTime = 180;
    await ctx.run();
    expect(ctx.state.current.saveTimer).toBeDefined();
    await ctx.run(true);
    expect(save.mock.calls.map(([, , record]) => record.play_time)).toEqual([
      120, 180,
    ]);
    expect(ctx.state.current.saveTimer).toBeUndefined();
    await advanceSaveWindow();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('快请求结束后仍遵守发送间隔，慢请求结束后直接提交最新进度', async () => {
    const ctx = setup();
    let finish!: () => void;
    save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const first = ctx.run();
    ctx.player.current.currentTime = 180;
    await ctx.run();
    finish();
    await first;
    expect(save).toHaveBeenCalledTimes(1);
    await advanceSaveWindow();
    expect(save).toHaveBeenCalledTimes(2);
    await advanceSaveWindow();
    save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    ctx.player.current.currentTime = 240;
    const slow = ctx.run();
    ctx.player.current.currentTime = 300;
    await ctx.run();
    await advanceSaveWindow();
    finish();
    await slow;
    expect(save.mock.calls.map(([, , record]) => record.play_time)).toEqual([
      120, 180, 240, 300,
    ]);
  });

  it('同位置旧请求在途时，往前拖动再拖回保留最新选择', async () => {
    const ctx = setup();
    let finish!: () => void;
    save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const pending = ctx.run();
    ctx.player.current.currentTime = 180;
    await ctx.run(true);
    ctx.player.current.currentTime = 120;
    await ctx.run(true);
    finish();
    await pending;
    expect(save.mock.calls.map(([, , record]) => record.play_time)).toEqual([
      120, 180, 120,
    ]);
    await ctx.run(true);
    expect(save).toHaveBeenCalledTimes(3);
  });

  it('换集换源延续同一会话序号，新页面独立生成会话', async () => {
    const ctx = setup();
    await ctx.run();
    ctx.episode.current = 1;
    await ctx.run();
    ctx.source.current = 'next-source';
    ctx.id.current = 'next-id';
    await ctx.run(true);
    const records = save.mock.calls.map((call) => call[2]);
    expect(records.map((record) => record.progress_sequence)).toEqual([
      1, 2, 3,
    ]);
    expect(
      new Set(records.map((record) => record.progress_session_id)).size,
    ).toBe(1);
    await setup().run();
    expect(save.mock.calls[3][2].progress_sequence).toBe(1);
    expect(save.mock.calls[3][2].progress_session_id).not.toBe(
      records[0].progress_session_id,
    );
  });

  it('普通保存未完成时退出快照立即发送，重复退出事件按指纹去重', async () => {
    const ctx = setup();
    let finishFirst!: () => void;
    let finishExit!: () => void;
    save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    );
    save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishExit = resolve;
        }),
    );
    const first = ctx.run();
    ctx.player.current.currentTime = 180;
    await ctx.run();
    expect(save).toHaveBeenCalledTimes(1);
    const exit = ctx.run(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][2].play_time).toBe(180);
    expect(save.mock.calls[0][2].progress_session_id).toBeTruthy();
    expect(save.mock.calls[1][2].progress_session_id).toBe(
      save.mock.calls[0][2].progress_session_id,
    );
    expect(save.mock.calls[1][2].progress_sequence).toBeGreaterThan(
      save.mock.calls[0][2].progress_sequence!,
    );
    await ctx.run(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(ctx.state.current.pending.size).toBe(0);
    finishExit();
    await exit;
    finishFirst();
    await first;
    await ctx.run(true);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    '慢网下保留中间集的最新快照（立即保存=%s）',
    async (immediate) => {
      const ctx = setup();
      let finishFirst!: () => void;
      save.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishFirst = resolve;
          }),
      );
      const first = ctx.run();
      ctx.episode.current = 1;
      ctx.player.current.currentTime = 180;
      await ctx.run();
      ctx.player.current.currentTime = 240;
      await ctx.run();
      ctx.episode.current = 2;
      ctx.player.current.currentTime = 300;
      await ctx.run(immediate);
      expect(save.mock.calls.map(([, , record]) => record.index)).toEqual(
        immediate ? [1, 2, 3] : [1],
      );
      finishFirst();
      await first;
      expect(
        save.mock.calls.map(([, , record]) => [record.index, record.play_time]),
      ).toEqual([
        [1, 120],
        [2, 240],
        [3, 300],
      ]);
    },
  );

  it('切集尚未起播时隐藏页面，仍立即提交已有待写快照', async () => {
    const ctx = setup();
    let finishFirst!: () => void;
    save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    );
    const first = ctx.run();
    ctx.episode.current = 1;
    ctx.player.current.currentTime = 240;
    await ctx.run();
    ctx.episode.current = 2;
    ctx.blocked.current = true;
    await ctx.run(true);
    expect(save.mock.calls.map(([, , record]) => record.index)).toEqual([1, 2]);
    finishFirst();
    await first;
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('用户显式拖回片头以最小有效续播点覆盖旧进度和 checkpoint', async () => {
    const { recordExplicitPlaybackSeek, clearExplicitPlaybackSeek } =
      jest.requireActual('@/features/play/lib/playProgressRestore');
    const ctx = setup();
    ctx.player.current.currentTime = 0;
    recordExplicitPlaybackSeek(ctx.stable, 0);
    await ctx.run(true);
    expect(save.mock.calls[0][2].play_time).toBe(2);
    savePlaybackCheckpoint(
      { current: 'b' },
      { current: 'b' },
      { current: 0 },
      { current: 'test' },
      ctx.player as any,
      ctx.stable,
      ctx.blocked,
    );
    expect(
      JSON.parse(sessionStorage.getItem(PLAY_CHECKPOINT_KEY)!).currentTime,
    ).toBe(2);
    clearExplicitPlaybackSeek(ctx.stable);
    ctx.state.current.lastSavedFingerprint = null;
    await ctx.run();
    expect(save).toHaveBeenCalledTimes(1);
    ctx.blocked.current = true;
    recordExplicitPlaybackSeek(ctx.stable, 0);
    await ctx.run();
    expect(save).toHaveBeenCalledTimes(1);
  });
});
