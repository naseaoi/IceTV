import {
  consumeMatchingPlayIntent,
  hasMatchingPlayIntent,
  PLAY_INTENT_KEY,
  savePlayIntent,
} from '@/lib/play-intent';

describe('playIntent', () => {
  beforeEach(() => {
    sessionStorage.clear();
    jest.restoreAllMocks();
  });

  it('保存后会按 forced 恢复并在消费后清理', () => {
    savePlayIntent({
      source: 'source-a',
      id: 'id-a',
      episodeIndex: 7,
      resumeTime: 180.8,
    });

    expect(
      consumeMatchingPlayIntent({
        source: 'source-a',
        id: 'id-a',
        episodeCount: 12,
      }),
    ).toEqual({
      episodeIndex: 7,
      resumeTime: 180,
      resumeMode: 'forced',
    });
    expect(sessionStorage.getItem(PLAY_INTENT_KEY)).toBeNull();
  });

  it('播放意图携带记录时长与已知集数，消费后清理', () => {
    savePlayIntent({
      source: 'source-a',
      id: 'id-a',
      episodeIndex: 6,
      resumeTime: 1398,
      recordDuration: 1400,
      knownEpisodeCount: 28,
    });
    expect(
      consumeMatchingPlayIntent({
        source: 'source-a',
        id: 'id-a',
        episodeCount: 8,
      }),
    ).toEqual({
      episodeIndex: 6,
      resumeTime: 1398,
      resumeMode: 'forced',
      recordDuration: 1400,
      knownEpisodeCount: 28,
    });
    expect(hasMatchingPlayIntent({ source: 'source-a', id: 'id-a' })).toBe(
      false,
    );
  });

  it('只在 source/id 匹配时消费播放意图', () => {
    savePlayIntent({
      source: 'source-a',
      id: 'id-a',
      episodeIndex: 7,
      resumeTime: 180,
    });

    expect(
      consumeMatchingPlayIntent({
        source: 'source-b',
        id: 'id-a',
        episodeCount: 12,
      }),
    ).toBeNull();
    expect(sessionStorage.getItem(PLAY_INTENT_KEY)).not.toBeNull();
  });

  it('播放意图过期后会自动丢弃', () => {
    jest.spyOn(Date, 'now').mockReturnValue(10_000);
    savePlayIntent({
      source: 'source-a',
      id: 'id-a',
      episodeIndex: 7,
      resumeTime: 180,
    });

    jest.spyOn(Date, 'now').mockReturnValue(10_000 + 5 * 60 * 1000 + 1);

    expect(
      consumeMatchingPlayIntent({
        source: 'source-a',
        id: 'id-a',
        episodeCount: 12,
      }),
    ).toBeNull();
    expect(sessionStorage.getItem(PLAY_INTENT_KEY)).toBeNull();
  });

  it('恢复集数会被裁剪到当前可播放范围', () => {
    savePlayIntent({
      source: 'source-a',
      id: 'id-a',
      episodeIndex: 99,
      resumeTime: 180,
    });

    expect(
      consumeMatchingPlayIntent({
        source: 'source-a',
        id: 'id-a',
        episodeCount: 12,
      }),
    ).toEqual({
      episodeIndex: 11,
      resumeTime: 180,
      resumeMode: 'forced',
    });
  });

  it('resumeTime 为 0 时仍会保留目标集意图', () => {
    savePlayIntent({
      source: 'source-a',
      id: 'id-a',
      episodeIndex: 10,
      resumeTime: 0,
    });

    expect(
      consumeMatchingPlayIntent({
        source: 'source-a',
        id: 'id-a',
        episodeCount: 12,
      }),
    ).toEqual({
      episodeIndex: 10,
      resumeTime: 0,
      resumeMode: null,
    });
  });

  it('分组源上游新增剧集后按分组标签重新对齐目标集', () => {
    savePlayIntent({
      source: 'source-a',
      id: 'id-a',
      episodeIndex: 20,
      resumeTime: 180,
      groupLabel: '简中',
      groupIndex: 10,
      groupTotal: 11,
    });

    expect(
      consumeMatchingPlayIntent({
        source: 'source-a',
        id: 'id-a',
        episodeCount: 26,
        episodeGroups: [
          { label: '繁中', count: 13 },
          { label: '简中', count: 13 },
        ],
      }),
    ).toEqual({
      episodeIndex: 22,
      resumeTime: 180,
      resumeMode: 'forced',
      groupTotal: 11,
    });
  });

  it('繁中和简中同时从 10 集增到 11 集时仍恢复简中第 10 集', () => {
    savePlayIntent({
      source: 'giri',
      id: 'blue-grand',
      episodeIndex: 19,
      resumeTime: 180,
      groupLabel: '简中 10',
      groupIndex: 10,
      groupTotal: 10,
    });

    expect(
      consumeMatchingPlayIntent({
        source: 'giri',
        id: 'blue-grand',
        episodeCount: 22,
        episodeGroups: [
          { label: '繁中 11', count: 11 },
          { label: '简中 11', count: 11 },
        ],
      }),
    ).toEqual({
      episodeIndex: 20,
      resumeTime: 180,
      resumeMode: 'forced',
      groupTotal: 10,
    });
  });
});

describe('hasMatchingPlayIntent', () => {
  beforeEach(() => {
    sessionStorage.clear();
    jest.restoreAllMocks();
  });

  it('只判断匹配的有效意图，不消费', () => {
    savePlayIntent({
      source: 'source-a',
      id: 'id-a',
      episodeIndex: 7,
      resumeTime: 180,
    });

    expect(hasMatchingPlayIntent({ source: 'source-b', id: 'id-a' })).toBe(
      false,
    );
    expect(hasMatchingPlayIntent({ source: 'source-a', id: 'id-a' })).toBe(
      true,
    );
    expect(
      consumeMatchingPlayIntent({
        source: 'source-a',
        id: 'id-a',
        episodeCount: 12,
      }),
    ).toMatchObject({ episodeIndex: 7, resumeTime: 180 });
    expect(hasMatchingPlayIntent({ source: 'source-a', id: 'id-a' })).toBe(
      false,
    );
  });

  it('过期的意图不算匹配并被清理', () => {
    jest.spyOn(Date, 'now').mockReturnValue(10_000);
    savePlayIntent({
      source: 'source-a',
      id: 'id-a',
      episodeIndex: 7,
      resumeTime: 180,
    });
    jest.spyOn(Date, 'now').mockReturnValue(10_000 + 5 * 60 * 1000 + 1);

    expect(hasMatchingPlayIntent({ source: 'source-a', id: 'id-a' })).toBe(
      false,
    );
    expect(sessionStorage.getItem(PLAY_INTENT_KEY)).toBeNull();
  });
});
