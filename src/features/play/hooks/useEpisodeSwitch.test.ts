import { act, renderHook } from '@testing-library/react';
import type Artplayer from 'artplayer';
import type { MutableRefObject } from 'react';

import { useEpisodeSwitch } from '@/features/play/hooks/useEpisodeSwitch';
import type { EpisodeProgressEntry } from '@/lib/episode-progress';
import type { SearchResult } from '@/lib/types';

function ref<T>(current: T): MutableRefObject<T> {
  return { current };
}

const detail = {
  source: 'a',
  id: '1',
  episodes: ['e1', 'e2', 'e3', 'e4'],
  episodes_titles: ['第1集', '第2集', '第3集', '第4集'],
} as SearchResult;

function setup(table: Record<number, EpisodeProgressEntry>, episodeIndex = 3) {
  const refs = {
    artPlayerRef: ref({ currentTime: 303 } as Artplayer),
    detailRef: ref<SearchResult | null>(detail),
    currentEpisodeIndexRef: ref(episodeIndex),
    resumeTimeRef: ref<number | null>(null),
    resumeModeRef: ref<'history' | 'forced' | null>(null),
    stableCurrentTimeRef: ref(303),
    clearTargetEpisodeProgressRef: ref(false),
    sourceSwitchEpisodeAnchorRef: ref(null),
    playbackRequestModeRef: ref<'initial' | 'episode'>('initial'),
    skipConfigRef: ref({ enable: false, intro_time: 0, outro_time: 0 }),
  };
  const save = jest.fn();
  const { result } = renderHook(() =>
    useEpisodeSwitch({
      ...refs,
      doSaveCurrentProgress: save,
      getEpisodeEntry: (index) => table[index],
      setError: jest.fn(),
      setIsVideoLoading: jest.fn(),
      setVideoLoadingStage: jest.fn(),
      setVideoLoadingAttempt: jest.fn(),
      setRealtimeLoadSpeed: jest.fn(),
      setCurrentEpisodeIndex: jest.fn(),
    } as Parameters<typeof useEpisodeSwitch>[0]),
  );
  return { refs, save, ...result.current };
}

describe('useEpisodeSwitch 每集续播', () => {
  it('切到看到一半的集从该集上次位置续播，先保存离开的集', () => {
    const { refs, save, switchEpisode } = setup({
      2: { k: 'n:3', t: 125, d: 1400, at: 1 },
    });
    act(() => switchEpisode(2));
    expect(save).toHaveBeenCalledTimes(1);
    expect(refs.resumeTimeRef.current).toBe(125);
    expect(refs.resumeModeRef.current).toBe('forced');
    expect(refs.playbackRequestModeRef.current).toBe('episode');
  });

  it('电影切换到相邻线路时，实时位置优先于该线路的旧进度', () => {
    const { refs, save, switchEpisode } = setup(
      {
        1: { k: 'g:高清4k|i:a:1', t: 125, d: 5400, at: 1 },
      },
      0,
    );
    refs.detailRef.current = {
      ...detail,
      episodes: ['a', 'b'],
      episodes_titles: ['正片', '正片'],
      episode_group_kind: 'lines',
      episode_groups: [
        { label: '超级无敌4k', count: 1 },
        { label: '高清4k', count: 1 },
      ],
    };
    refs.artPlayerRef.current.currentTime = 240;
    act(() => switchEpisode(1));
    expect(save).toHaveBeenCalledWith(true, false);
    expect(refs.resumeTimeRef.current).toBe(240);
    expect(refs.resumeModeRef.current).toBe('forced');
  });

  it.each([0, 125])(
    '切到第 2 集尚未起播就换线，沿用该集恢复点 %s 而非第 1 集残留时间',
    (resumeTime) => {
      const { refs, switchEpisode } = setup(
        resumeTime
          ? { 1: { k: 'g:甲|n:2', t: resumeTime, d: 1400, at: 1 } }
          : {},
        0,
      );
      refs.detailRef.current = {
        ...detail,
        episodes_titles: ['第1集', '第2集', '第1集', '第2集'],
        episode_group_kind: 'lines',
        episode_groups: [
          { label: '甲', count: 2 },
          { label: '乙', count: 2 },
        ],
      };
      refs.artPlayerRef.current.currentTime = 240;
      act(() => {
        switchEpisode(1);
        switchEpisode(3);
      });
      expect(refs.currentEpisodeIndexRef.current).toBe(3);
      expect(refs.resumeTimeRef.current).toBe(resumeTime);
    },
  );

  it('跨季的下一集按相邻集保存并读取新季自己的进度，换线只能手动选集', () => {
    const { refs, save, handleNextEpisode, switchEpisode } = setup(
      { 2: { k: 'g:乙|n:1', t: 125, d: 1400, at: 1 } },
      1,
    );
    const grouped: SearchResult = {
      ...detail,
      episodes_titles: ['第1集', '第2集', '第1集', '第2集'],
      episode_group_kind: 'lines',
      episode_groups: [
        { label: '甲', count: 2 },
        { label: '乙', count: 2 },
      ],
    };
    refs.detailRef.current = grouped;
    act(() => handleNextEpisode());
    expect(save).not.toHaveBeenCalled();
    act(() => switchEpisode(2));
    expect(save).toHaveBeenCalledWith(true, false);

    refs.detailRef.current = { ...grouped, episode_group_kind: 'seasons' };
    refs.currentEpisodeIndexRef.current = 1;
    refs.resumeTimeRef.current = null;
    act(() => handleNextEpisode());
    expect(save).toHaveBeenLastCalledWith(true, true);
    expect(refs.currentEpisodeIndexRef.current).toBe(2);
    expect(refs.resumeTimeRef.current).toBe(125);
  });

  it('播到结尾的集与没有记录的集从头播', () => {
    const finished = setup({ 2: { k: 'n:3', t: 1397, d: 1400, at: 1 } });
    act(() => finished.switchEpisode(2));
    expect(finished.refs.resumeTimeRef.current).toBe(0);
    expect(finished.refs.resumeModeRef.current).toBeNull();

    const empty = setup({});
    act(() => empty.switchEpisode(1));
    expect(empty.refs.resumeTimeRef.current).toBe(0);
  });

  it('只有切到紧接的下一集才按离开下一集保存', () => {
    const next = setup({}, 1);
    act(() => next.switchEpisode(2));
    expect(next.save).toHaveBeenCalledWith(true, true);

    const skip = setup({}, 1);
    act(() => skip.switchEpisode(3));
    expect(skip.save).toHaveBeenCalledWith(true, false);

    const previous = setup({}, 1);
    act(() => previous.switchEpisode(0));
    expect(previous.save).toHaveBeenCalledWith(true, false);
  });

  it('上一集在线路组首不跨线，在季分组可跨回上一季末集，组内正常回退', () => {
    const { refs, save, handlePreviousEpisode } = setup({}, 2);
    const grouped: SearchResult = {
      ...detail,
      episodes_titles: ['第1集', '第2集', '第1集', '第2集'],
      episode_group_kind: 'lines',
      episode_groups: [
        { label: '甲', count: 2 },
        { label: '乙', count: 2 },
      ],
    };
    refs.detailRef.current = grouped;

    // 线路 2 组首不可退回线路 1 末集
    act(() => handlePreviousEpisode());
    expect(save).not.toHaveBeenCalled();
    expect(refs.currentEpisodeIndexRef.current).toBe(2);

    // 线路 2 组内可正常退回
    refs.currentEpisodeIndexRef.current = 3;
    act(() => handlePreviousEpisode());
    expect(refs.currentEpisodeIndexRef.current).toBe(2);

    // 季分组第 2 季组首可跨回第 1 季末集
    refs.detailRef.current = { ...grouped, episode_group_kind: 'seasons' };
    act(() => handlePreviousEpisode());
    expect(refs.currentEpisodeIndexRef.current).toBe(1);
  });
});
