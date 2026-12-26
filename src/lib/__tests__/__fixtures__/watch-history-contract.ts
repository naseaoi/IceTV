import type { IStorage, PlaybackSession } from '@/lib/types';

export async function assertWatchHistoryContract(
  storage: IStorage,
): Promise<void> {
  const saveReport = async (
    ...args: Parameters<IStorage['saveWatchSessionReport']>
  ) => (await storage.saveWatchSessionReport(...args)).historyId;
  const username = 'history-contract';
  const other = 'history-other';
  const session: PlaybackSession = {
    id: 'history-session-001',
    source: 'Source',
    video_id: 'Video',
    title: 'Hidden 100%_Show',
    source_name: 'Source',
    cover: '',
    year: '2026',
    episode_index: 1,
    started_at: 900000,
    ended_at: 960000,
    watch_seconds: 999,
    last_position: 60,
    total_time: 120,
    created_at: 900000,
    updated_at: 960000,
  };
  const bucket = { start: 900000, watch_ms: 30000 };
  const history = {
    total_episodes: 12,
    group_label: '正片',
    group_index: 1,
    group_total: 12,
  };
  try {
    expect(await saveReport(username, session, [], history)).toBeNull();
    expect(
      await storage.getPlaybackPeriodSessions(username, 0, 2000000),
    ).toEqual([]);
    const id = await saveReport(username, session, [bucket], history);
    expect(id).toMatch(/^[a-zA-Z0-9_-]{8,80}$/);
    expect(
      await saveReport(
        username,
        session,
        [bucket, { ...bucket, watch_ms: 20000 }],
        { ...history, id: id! },
      ),
    ).toBe(id);
    expect(
      (await storage.getPlaybackPeriodSessions(username, 0, 2000000))[0]
        .watch_seconds,
    ).toBe(30);
    await storage.setPlaybackSession(other, {
      ...session,
      watch_seconds: 1000,
    });
    expect(await saveReport(other, session, [bucket], history)).toBeNull();
    expect(await storage.getPlaybackPeriodSessions(other, 0, 2000000)).toEqual(
      [],
    );
    expect(await storage.getWatchHistoryPage(other, { limit: 10 })).toEqual([]);
    await storage.setPlaybackSession(username, {
      ...session,
      watch_seconds: 1000,
    });
    expect(
      (await storage.getPlaybackPeriodSessions(username, 0, 2000000))[0]
        .watch_seconds,
    ).toBe(30);
    const second = {
      ...session,
      id: 'history-session-002',
      episode_index: 2,
      last_position: 80,
      updated_at: 970000,
    };
    expect(await saveReport(username, second, [bucket], history)).toBe(id);
    expect(await storage.getWatchHistoryPage(username, { limit: 10 })).toEqual([
      expect.objectContaining({
        id,
        episode_index: 2,
        position: 80,
        first_watched_at: 900000,
        last_watched_at: 970000,
        ...history,
      }),
    ]);
    const third = {
      ...session,
      id: 'history-session-003',
      source: 'source',
      updated_at: 970000,
    };
    const id2 = await saveReport(username, third, [bucket], history);
    expect(id2).not.toBe(id);
    const firstPage = await storage.getWatchHistoryPage(username, {
      limit: 1,
      keyword: '100%_',
    });
    expect(firstPage).toHaveLength(1);
    const next = await storage.getWatchHistoryPage(username, {
      limit: 1,
      keyword: '100%_',
      cursor: {
        lastWatchedAt: firstPage[0].last_watched_at,
        id: firstPage[0].id,
      },
    });
    expect(next).toHaveLength(1);
    expect(next[0].id).not.toBe(firstPage[0].id);
    expect(
      await storage.getWatchHistoryPage(username, {
        limit: 10,
        keyword: 'missing',
      }),
    ).toEqual([]);
    await storage.deleteWatchHistoryEntry(other, id!);
    expect(
      await storage.getWatchHistoryPage(username, { limit: 10 }),
    ).toHaveLength(2);
    await storage.deleteWatchHistoryEntry(username, id!);
    expect(
      await saveReport(username, second, [{ ...bucket, watch_ms: 40000 }], {
        ...history,
        id: id!,
      }),
    ).toBeNull();
    expect(
      await storage.getWatchHistoryPage(username, { limit: 10 }),
    ).toHaveLength(1);
    expect(
      (await storage.getPlaybackPeriodSessions(username, 0, 2000000)).reduce(
        (n, row) => n + row.watch_seconds,
        0,
      ),
    ).toBe(100);
    expect(
      await saveReport(username, third, [bucket], {
        ...history,
        id: 'missing-history',
      }),
    ).toBeNull();
    expect(
      await storage.deletePlaybackSessionsBefore(980000),
    ).toBeGreaterThanOrEqual(3);
    expect(
      await storage.getWatchHistoryPage(username, { limit: 10 }),
    ).toHaveLength(1);
    expect(
      await storage.getPlaybackPeriodSessions(username, 0, 2000000),
    ).toEqual([]);
    // 同会话再次写入不会继承已随保留期清理的桶。
    await saveReport(username, third, [{ ...bucket, watch_ms: 1000 }]);
    expect(
      (await storage.getPlaybackPeriodSessions(username, 0, 2000000))[0]
        .watch_seconds,
    ).toBe(1);
    // v1 同 id 冲突同样隔离所有者。
    await storage.setPlaybackSession(username, {
      ...session,
      id: 'history-v1-collision',
      watch_seconds: 15,
    });
    await storage.setPlaybackSession(other, {
      ...session,
      id: 'history-v1-collision',
      watch_seconds: 999,
    });
    expect(await storage.getPlaybackPeriodSessions(other, 0, 2000000)).toEqual(
      [],
    );
  } finally {
    await storage.deleteUser(username);
    await storage.deleteUser(other);
  }
  expect(await storage.getWatchHistoryPage(username, { limit: 10 })).toEqual(
    [],
  );
  expect(await storage.getPlaybackPeriodSessions(username, 0, 2000000)).toEqual(
    [],
  );
}

export async function assertPartyStatsContract(
  storage: IStorage,
  read: () => Promise<unknown[]>,
) {
  const username = 'party-contract';
  const session: PlaybackSession = {
    id: 'party-session',
    source: 'a',
    video_id: '1',
    title: '影片',
    source_name: '来源',
    cover: '',
    year: '2026',
    episode_index: 1,
    started_at: 900000,
    ended_at: 960000,
    watch_seconds: 0,
    last_position: 60,
    total_time: 120,
    created_at: 900000,
    updated_at: 960000,
  };
  const first = 'party-first';
  const second = 'party-second';
  await storage.registerUser(first, 'test-password', '同伴甲');
  await storage.registerUser(second, 'test-password', '同伴乙');
  const a = await storage.ensureUserProfile(first);
  const b = await storage.ensureUserProfile(second);
  const stats = {
    companionIds: [a.profile_id],
    roomId: 'Abc',
    title: session.title,
    titleNorm: session.title,
    year: session.year,
    isHost: true,
    maxMembers: 2,
    joinedAt: 900000,
    lastAt: 960000,
  };
  const bucket = { start: 900000, watch_ms: 900000 };
  await storage.saveWatchSessionReport(
    username,
    { ...session, id: 'other-session' },
    [bucket],
  );
  await storage.saveWatchSessionReport(username, session, [
    { ...bucket, watch_ms: 1999 },
  ]);
  await Promise.all(
    [3001, 3001, 2500].map((watch_ms) =>
      storage.saveWatchSessionReport(
        username.toUpperCase(),
        session,
        [{ ...bucket, watch_ms }],
        undefined,
        stats,
      ),
    ),
  );
  await storage.recordPartyMessage(username.toUpperCase(), {
    ...stats,
    isHost: false,
    maxMembers: 4,
    lastAt: 970000,
  });
  expect(await read()).toEqual([
    expect.objectContaining({
      watch_ms: 1002,
      message_count: 1,
      is_host: 1,
      max_members: 4,
      last_at: 970000,
    }),
  ]);
  await storage.recordPartyMessage(username, { ...stats, roomId: 'abc' });
  expect(await read()).toHaveLength(2);
  const summary = (start = 900000, end = 900001) =>
    storage.getWatchPartySummary(username.toUpperCase(), start, end);
  const trio = {
    ...stats,
    companionIds: [a.profile_id, b.profile_id],
    roomId: 'abc',
    isHost: false,
    maxMembers: 3,
  };
  const save = (watch_ms: number, context: typeof stats) =>
    storage.saveWatchSessionReport(
      username,
      session,
      [{ ...bucket, watch_ms }],
      undefined,
      context,
    );
  await save(4001, trio);
  await save(4001, trio);
  await save(4501, { ...trio, title: '新片', titleNorm: '新片' });
  await save(4601, { ...trio, roomId: 'next', joinedAt: 900001 });
  expect(await summary()).toEqual({
    roomCount: 2,
    hostedRoomCount: 2,
    watchMs: 2502,
    messageCount: 2,
    maxMembers: 4,
    topWorks: [
      { title: '影片', year: '2026', watchMs: 2002 },
      { title: '新片', year: '2026', watchMs: 500 },
    ],
    topCompanions: [
      {
        profileId: a.profile_id,
        nickname: '同伴甲',
        avatarSeed: a.avatar_seed,
        watchMs: 2502,
        roomCount: 2,
      },
      {
        profileId: b.profile_id,
        nickname: '同伴乙',
        avatarSeed: b.avatar_seed,
        watchMs: 1500,
        roomCount: 1,
      },
    ],
  });
  expect(await summary(900001, 900002)).toMatchObject({
    roomCount: 1,
    hostedRoomCount: 0,
    watchMs: 100,
  });
  expect(await summary(0, 900000)).toMatchObject({
    roomCount: 0,
    watchMs: 0,
    maxMembers: 0,
    topWorks: [],
    topCompanions: [],
  });
  await storage.deleteUser(first);
  expect((await summary()).topCompanions).toEqual([
    expect.objectContaining({ profileId: b.profile_id }),
  ]);
  await storage.recordUserLogin(second, Date.now());
  expect(
    await storage.deleteUserIfInactive(second, Date.now() + 1000, 'operator'),
  ).toBe(true);
  expect((await summary()).topCompanions).toEqual([]);
  await storage.deleteUser(username);
  expect(await read()).toEqual([]);
  await storage.registerUser(username, 'test-password');
  await storage.recordUserLogin(username, Date.now());
  await storage.recordPartyMessage(username, stats);
  expect(
    await storage.deleteUserIfInactive(username, Date.now() + 1000, 'operator'),
  ).toBe(true);
  expect(await read()).toEqual([]);
}
