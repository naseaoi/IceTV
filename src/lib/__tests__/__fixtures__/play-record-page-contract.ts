import {
  hasPlayRecordUpdate,
  hasUnreadPlayRecordMessage,
  selectPlayRecordPage,
} from '@/lib/play-records';
import type { IStorage, PlayRecord } from '@/lib/types';

export async function assertMetadataRefreshPages(
  storage: IStorage,
): Promise<void> {
  const record: PlayRecord = {
    title: '元数据分页',
    source_name: '源',
    cover: '',
    year: '2026',
    index: 1,
    total_episodes: 12,
    play_time: 0,
    total_time: 0,
    save_time: 1,
    metadata_checked_at: Date.now(),
  };
  for (const user of ['metadata-a', 'metadata-b', 'metadata-owner']) {
    await storage.setPlayRecord(user, 'source+a', record);
    await storage.setFavorite(user, 'source+a', record);
  }
  await storage.setPlayRecord('metadata-a', 'source+b', record);
  await storage.setFavorite('metadata-a', 'source+b', record);
  for (const kind of ['record', 'favorite'] as const) {
    const first = await storage.getMetadataRefreshPage(kind, 2);
    const second = await storage.getMetadataRefreshPage(
      kind,
      2,
      first.nextCursor!,
    );
    expect(first.items.map(({ key, user }) => [key, user])).toEqual([
      ['source+a', 'metadata-a'],
      ['source+a', 'metadata-b'],
    ]);
    expect(second.items.map(({ key, user }) => [key, user])).toEqual([
      ['source+a', 'metadata-owner'],
      ['source+b', 'metadata-a'],
    ]);
    expect(second.nextCursor).toBeNull();
    expect(JSON.parse(first.items[0].snapshot)).toMatchObject(record);
    const related = await storage.getMetadataRefreshPage(
      kind,
      2,
      first.nextCursor!,
      'source+a',
    );
    expect(related.items.map(({ user }) => user)).toEqual(['metadata-owner']);
    expect(related.nextCursor).toBeNull();
    expect(
      (await storage.getMetadataRefreshPage(kind, 2, undefined, 'missing'))
        .items,
    ).toEqual([]);
  }
}

export async function assertTrackingStatusContract(
  storage: IStorage,
): Promise<void> {
  const user = 'status-contract';
  const records: Record<string, PlayRecord> = {};
  const calendar: string[] = [];
  for (const series_status of [undefined, 'ongoing', 'ended'] as const) {
    for (const tracking_enabled of [undefined, true, false]) {
      for (const pending of [undefined, null, false, true]) {
        const key = `source+${series_status}-${tracking_enabled}-${pending}`;
        records[key] = {
          title: '剧集',
          source_name: '源',
          cover: '',
          year: '2026',
          play_time: 0,
          total_time: 0,
          save_time: 1,
          index: 1,
          total_episodes: 12,
          update_baseline_episodes: 10,
          series_status,
          tracking_enabled,
          ended_update_pending: pending as boolean | undefined,
        };
        if (tracking_enabled !== false && series_status !== 'ended')
          calendar.push(key);
      }
    }
  }
  await storage.setPlayRecords(user, records);
  const updated = await storage.getPlayRecordPage(
    user,
    50,
    undefined,
    undefined,
    'updated',
  );
  const unread = await storage.getUnreadTrackingPlayRecordPage(user, 50);
  const keys = Object.keys(records);
  for (const [page, predicate] of [
    [updated, hasPlayRecordUpdate],
    [unread, hasUnreadPlayRecordMessage],
  ] as const) {
    const expected = keys.filter((key) => predicate(records[key]));
    expect(Object.keys(page.items).sort()).toEqual(expected.sort());
    expect(page.total).toBe(expected.length);
  }
  expect(
    (await storage.getTrackingCalendarItems(user)).map(({ key }) => key).sort(),
  ).toEqual(calendar.sort());
  expect(await storage.getAllPlayRecords(user)).toEqual(records);
}

export async function assertUpdatedPlayRecordPage(
  storage: IStorage,
): Promise<void> {
  const record: PlayRecord = {
    title: '剧集',
    source_name: '源',
    cover: '',
    year: '2026',
    index: 1,
    total_episodes: 12,
    update_baseline_episodes: 10,
    play_time: 0,
    total_time: 0,
    save_time: 100,
  };
  const records: Record<string, PlayRecord> = {
    'source+a': {
      ...record,
      update_detected_at: 900,
      update_message_read_episodes: 12,
    },
    'source+b': { ...record, update_detected_at: 1 },
    'source+c': {
      ...record,
      save_time: 50,
      group_index: 1,
      group_total: 3,
      update_baseline_group_total: 2,
      update_message_read_group_total: 3,
    },
    'source+disabled': { ...record, tracking_enabled: false },
    'source+ended': { ...record, series_status: 'ended' },
    'source+enabled': {
      ...record,
      series_status: 'ended',
      tracking_enabled: true,
      save_time: 40,
    },
    'source+watched': { ...record, index: 12 },
    'source+read': { ...record, update_baseline_episodes: 12 },
    'source+legacy': { ...record, update_baseline_episodes: undefined },
    'source+partial-group': {
      ...record,
      group_total: 3,
      update_baseline_group_total: 3,
      save_time: 20,
    },
  };
  await storage.setPlayRecords('page-user', records);
  await storage.setPlayRecord('other-user', 'source+other', record);
  const expectedTotal =
    Object.values(records).filter(hasPlayRecordUpdate).length;
  const unread = await storage.getUnreadTrackingPlayRecordPage('page-user', 1);
  expect(unread.total).toBe(
    Object.values(records).filter(hasUnreadPlayRecordMessage).length,
  );
  expect(unread.total).toBe(expectedTotal - 2);
  let cursor: string | null = null;
  const keys: string[] = [];
  do {
    const expected = selectPlayRecordPage(records, 2, cursor, {
      filter: 'updated',
    });
    const separator = cursor?.indexOf('|') ?? -1;
    const page = await storage.getPlayRecordPage(
      'PAGE-USER',
      2,
      cursor ? Number(cursor.slice(0, separator)) : undefined,
      cursor ? cursor.slice(separator + 1) : undefined,
      'updated',
    );
    expect(page).toEqual(expected);
    expect(page.total).toBe(expectedTotal);
    keys.push(...Object.keys(page.items));
    cursor = page.nextCursor;
  } while (cursor);
  expect(keys).toEqual([
    'source+b',
    'source+a',
    'source+c',
    'source+enabled',
    'source+partial-group',
  ]);
  expect((await storage.getPlayRecordPage('page-user', 100)).total).toBe(
    Object.keys(records).length,
  );
  expect(
    await storage.getPlayRecordPage(
      'empty-user',
      2,
      undefined,
      undefined,
      'updated',
    ),
  ).toEqual({ items: {}, total: 0, nextCursor: null });
}

export async function assertBatchReadPlayRecords(
  storage: IStorage,
): Promise<void> {
  const record: PlayRecord = {
    title: '剧集',
    source_name: '源',
    cover: '',
    year: '2026',
    index: 1,
    total_episodes: 12,
    play_time: 0,
    total_time: 0,
    save_time: 100,
  };
  const keys = Array.from({ length: 50 }, (_, index) => `source+${index}+part`);
  const records = Object.fromEntries(keys.map((key) => [key, record]));
  await storage.setPlayRecords('read-user', records);
  await storage.setPlayRecord('other-user', keys[0], { ...record, index: 2 });
  await storage.setPlayRecord('other-user', 'source+private', record);
  expect(await storage.getPlayRecordsByKeys('READ-USER', [])).toEqual({});
  expect(await storage.getPlayRecordsByKeys('READ-USER', keys)).toEqual(
    records,
  );
  expect(
    await storage.getPlayRecordsByKeys('READ-USER', [
      keys[0],
      keys[0],
      'source+missing',
      'source+private',
      'SOURCE+0+part',
    ]),
  ).toEqual({ [keys[0]]: record });
  expect(await storage.getPlayRecordsByKeys('absent-user', keys)).toEqual({});
}

export async function assertBatchDeletePlayRecords(
  storage: IStorage,
): Promise<void> {
  const record: PlayRecord = {
    title: '剧集',
    source_name: '源',
    cover: '',
    year: '2026',
    index: 1,
    total_episodes: 12,
    update_baseline_episodes: 10,
    play_time: 0,
    total_time: 0,
    save_time: 100,
  };
  await storage.setPlayRecords('delete-user', {
    'source+a': record,
    'source+b': record,
    'source+keep': record,
  });
  await storage.setPlayRecord('other-user', 'source+a', record);
  await storage.deletePlayRecords('DELETE-USER', []);
  expect((await storage.getPlayRecordPage('delete-user', 10)).total).toBe(3);
  await storage.deletePlayRecords('DELETE-USER', [
    'source+a',
    'source+b',
    'source+a',
    'source+missing',
  ]);
  expect(await storage.getAllPlayRecords('delete-user')).toEqual({
    'source+keep': record,
  });
  expect(await storage.getPlayRecord('other-user', 'source+a')).toEqual(record);
  expect(
    (await storage.getUnreadTrackingPlayRecordPage('delete-user', 10)).total,
  ).toBe(1);
}
