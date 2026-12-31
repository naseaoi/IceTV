/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { buildRefreshedPlayRecord } from '@/lib/cron/metadata-refresh';
import { db } from '@/lib/db';
import { resolvePlayRecordEpisode } from '@/lib/episode-groups';
import {
  hasPlayRecordUpdate,
  hasUnreadPlayRecordMessage,
} from '@/lib/play-records';
import type { PlayRecord, SearchResult } from '@/lib/types';

installWebPolyfills();
process.env.NEXT_PUBLIC_STORAGE_TYPE = 'localdb';

jest.mock('@/lib/api-auth', () => ({
  requireActiveUser: async () => ({ username: 'demo' }),
  isGuardFailure: () => false,
}));

const { GET, POST, PATCH } =
  require('@/app/api/playrecords/route') as typeof import('@/app/api/playrecords/route');

const key = 'source+1';
const base: PlayRecord = {
  title: '测试',
  source_name: '源',
  cover: '',
  year: '2026',
  index: 3,
  total_episodes: 10,
  play_time: 60,
  total_time: 900,
  save_time: 1,
  tracking_enabled: true,
  update_baseline_episodes: 8,
  update_message_read_episodes: 9,
  update_detected_at: 20,
  metadata_checked_at: 30,
  series_status: 'ongoing',
};

function request(body?: unknown) {
  return {
    url: 'http://localhost/api/playrecords',
    json: async () => body,
  } as NextRequest;
}

async function read(): Promise<PlayRecord> {
  const response = await GET(request());
  expect(response.status).toBe(200);
  return (await response.json())[key];
}

describe('进度保存不改写服务端追更状态', () => {
  beforeEach(async () => {
    expect(process.env.LOCAL_DB_PATH).toBe(':memory:');
    await db.savePlayRecord('demo', 'source', '1', base);
  });

  it('另一端关闭追更后，回传旧开关只更新进度', async () => {
    const stale = await read();
    expect(stale.tracking_enabled).toBe(true);
    const patched = await PATCH(
      request({ key, action: 'set-tracking', trackingEnabled: false }),
    );
    expect(patched.status).toBe(200);

    const saved = await POST(
      request({ key, record: { ...stale, play_time: 90, save_time: 100 } }),
    );
    expect(saved.status).toBe(200);
    expect(await read()).toMatchObject({
      play_time: 90,
      tracking_enabled: false,
    });
  });

  it('换源后集数不可比时仍继承手动开关，基线按新源起算', async () => {
    await db.savePlayRecord('demo', 'source', '1', {
      ...base,
      tracking_enabled: false,
    });
    const response = await POST(
      request({
        key: 'other+1',
        record: {
          ...base,
          total_episodes: 24,
          group_label: '线路一',
          group_index: 3,
          group_total: 12,
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(await db.getPlayRecord('demo', 'other', '1')).toMatchObject({
      tracking_enabled: false,
      update_baseline_group_total: 12,
    });
  });

  it.each([true, false])(
    '显式设置追更为 %s 时清除完结更新标记',
    async (trackingEnabled) => {
      await db.savePlayRecord('demo', 'source', '1', {
        ...base,
        tracking_enabled: undefined,
        series_status: 'ended',
        ended_update_pending: true,
      });
      const response = await PATCH(
        request({ key, action: 'set-tracking', trackingEnabled }),
      );
      expect(response.status).toBe(200);
      const saved = await read();
      expect(saved.ended_update_pending).toBeUndefined();
      expect(hasPlayRecordUpdate(saved)).toBe(trackingEnabled);
    },
  );

  it('历史完结记录忽略客户端伪造的更新标记', async () => {
    await db.savePlayRecord('demo', 'source', '1', {
      ...base,
      tracking_enabled: undefined,
      series_status: 'ended',
    });
    const response = await POST(
      request({
        key,
        record: { ...base, series_status: 'ended', ended_update_pending: true },
      }),
    );
    expect(response.status).toBe(200);
    const saved = await read();
    expect(saved.ended_update_pending).toBeUndefined();
    expect(hasPlayRecordUpdate(saved)).toBe(false);
  });

  it('进度保存派生完结提醒，同刻度换源首存继承缺失的状态和提醒', async () => {
    await db.savePlayRecord('demo', 'source', '1', {
      ...base,
      tracking_enabled: undefined,
    });
    const response = await POST(
      request({
        key,
        record: {
          ...base,
          series_status: 'ended',
          ended_update_pending: false,
        },
      }),
    );
    expect(response.status).toBe(200);
    expect((await read()).ended_update_pending).toBe(true);
    const switched = await POST(
      request({
        key: 'switched+1',
        record: { ...base, series_status: undefined },
      }),
    );
    expect(switched.status).toBe(200);
    expect(await db.getPlayRecord('demo', 'switched', '1')).toMatchObject({
      series_status: 'ended',
      ended_update_pending: true,
      update_baseline_episodes: 8,
    });
  });

  it('忽略请求携带的基线、水位与时间', async () => {
    const response = await POST(
      request({
        key,
        record: {
          ...base,
          series_status: 'ended',
          update_detected_at: 99,
          metadata_checked_at: 99,
          update_baseline_episodes: 1,
          update_baseline_group_total: 2,
          update_message_read_episodes: 1,
          update_message_read_group_total: 2,
        },
      }),
    );
    expect(response.status).toBe(200);
    const saved = await read();
    expect(saved).toMatchObject({ ...base, series_status: 'ended' });
    expect(saved.ended_update_pending).toBeUndefined();
    expect(saved.update_baseline_group_total).toBeUndefined();
    expect(saved.update_message_read_group_total).toBeUndefined();
  });
});

describe('停留在旧页面的设备保存进度', () => {
  const flat: PlayRecord = {
    ...base,
    total_episodes: 9,
    update_baseline_episodes: 9,
    update_message_read_episodes: undefined,
  };
  const detail = (...counts: number[]): SearchResult => ({
    id: '1',
    source: 'source',
    source_name: '源',
    title: base.title,
    year: base.year,
    poster: '',
    episodes: Array.from(
      { length: counts.reduce((sum, count) => sum + count, 0) },
      (_, i) => `https://example.com/${i}.m3u8`,
    ),
    episodes_titles: [],
    ...(counts.length > 1
      ? {
          episode_groups: counts.map((count, i) => ({
            label: `线路${'一二'[i]}`,
            count,
          })),
        }
      : {}),
  });

  async function post(current: PlayRecord, record: PlayRecord) {
    await db.savePlayRecord('demo', 'source', '1', current);
    const response = await POST(
      request({ key, record: { ...record, play_time: 90, save_time: 100 } }),
    );
    expect(response.status).toBe(200);
    return read();
  }

  const line = (
    index: number,
    group_label: string | undefined,
    group_index: number,
    group_total: number,
    total_episodes: number,
  ) => ({
    ...flat,
    index,
    group_label,
    group_index,
    group_total,
    total_episodes,
  });

  it('整部计集：保留已确认的总数，已读更新不再提醒', async () => {
    const saved = await post(flat, { ...flat, index: 8, total_episodes: 8 });
    expect(saved).toMatchObject({
      index: 8,
      play_time: 90,
      total_episodes: 9,
      update_baseline_episodes: 9,
      update_detected_at: 20,
    });
    const refreshed = buildRefreshedPlayRecord(saved, detail(9), 40);
    expect(refreshed.update_detected_at).toBe(20);
    expect(hasPlayRecordUpdate(refreshed)).toBe(false);
    expect(hasUnreadPlayRecordMessage(refreshed)).toBe(false);
  });

  it('多线路：沿用服务端布局并重算绝对集号', async () => {
    const saved = await post(
      {
        ...flat,
        index: 11,
        total_episodes: 18,
        group_label: '线路二',
        group_index: 2,
        group_total: 9,
        update_baseline_group_total: 9,
      },
      {
        ...flat,
        index: 11,
        total_episodes: 16,
        group_label: '线路二',
        group_index: 3,
        group_total: 8,
      },
    );
    expect(saved).toMatchObject({
      index: 12,
      total_episodes: 18,
      group_index: 3,
      group_total: 9,
      update_baseline_group_total: 9,
    });
    const refreshed = buildRefreshedPlayRecord(saved, detail(9, 9), 40);
    expect(refreshed).toMatchObject({ index: 12, update_detected_at: 20 });
    expect(hasUnreadPlayRecordMessage(refreshed)).toBe(false);
  });

  it.each([
    ['简中', '简中'],
    ['简中 4', '简中 2'],
  ])(
    '靠前线路增长较多、集号区间已错开时仍识别为同一线路 %s',
    async (label, staleLabel) => {
      const saved = await post(
        { ...line(5, label, 1, 4, 8), update_baseline_group_total: 4 },
        line(4, staleLabel, 2, 2, 4),
      );
      expect(saved).toMatchObject({
        index: 6,
        total_episodes: 8,
        group_label: label,
        group_index: 2,
        group_total: 4,
        update_baseline_group_total: 4,
      });
      const refreshed = buildRefreshedPlayRecord(
        saved,
        {
          ...detail(4, 4),
          episode_groups: [
            { label: '繁中', count: 4 },
            { label, count: 4 },
          ],
        },
        40,
      );
      expect(refreshed.index).toBe(6);
      expect(hasUnreadPlayRecordMessage(refreshed)).toBe(false);
    },
  );

  it('线路名带集数时，名称与总数一同沿用服务端', async () => {
    const saved = await post(
      {
        ...flat,
        index: 11,
        total_episodes: 18,
        group_label: '简中 9',
        group_index: 2,
        group_total: 9,
        update_baseline_group_total: 9,
      },
      {
        ...flat,
        index: 11,
        total_episodes: 16,
        group_label: '简中 8',
        group_index: 3,
        group_total: 8,
      },
    );
    expect(saved).toMatchObject({ group_label: '简中 9', group_total: 9 });
    expect(
      resolvePlayRecordEpisode(
        saved,
        [
          { label: '繁中 9', count: 9 },
          { label: '简中 10', count: 10 },
        ],
        19,
      ),
    ).toMatchObject({ episodeIndex: 11, trusted: true });
  });

  it.each([
    [
      '切到名称相近的另一条线路',
      line(1, '线路2', 1, 2, 3),
      line(3, '线路', 1, 1, 3),
    ],
    [
      '服务端缺线路名',
      line(2, undefined, 2, 9, 18),
      line(11, '简中 8', 3, 8, 16),
    ],
    ['请求缺线路名', line(2, '繁中', 2, 9, 18), line(11, undefined, 3, 8, 16)],
    [
      '重排后切到名称相近的线路',
      line(1, '线路2', 1, 2, 3),
      line(1, '线路', 1, 1, 3),
    ],
    ['服务端组起点越界', line(1, '简中', 6, 9, 18), line(3, '简中', 3, 8, 16)],
    ['服务端组终点越界', line(10, '简中', 1, 9, 9), line(11, '简中', 3, 8, 16)],
  ])('%s时保留请求的播放位置', async (_, current, record) => {
    const saved = await post(current, record);
    const { index, group_label, group_index, group_total } = record;
    expect(saved).toMatchObject({ index, group_index, group_total });
    expect(saved.group_label).toBe(group_label);
  });

  it('整部与单线路互转时整套沿用服务端布局', async () => {
    const fromFlat = await post(flat, line(3, '简中 8', 3, 8, 8));
    expect(fromFlat).toMatchObject({
      index: 3,
      total_episodes: 9,
      update_baseline_episodes: 9,
    });
    expect(fromFlat.group_total).toBeUndefined();
    expect(fromFlat.group_label).toBeUndefined();

    expect(
      await post(
        { ...line(2, '简中 9', 2, 9, 9), update_baseline_group_total: 9 },
        { ...flat, total_episodes: 8 },
      ),
    ).toMatchObject({
      index: 3,
      total_episodes: 9,
      group_label: '简中 9',
      group_index: 3,
      group_total: 9,
      update_baseline_group_total: 9,
    });
  });

  it('更大的总数立即生效；真实缩集由刷新确认，之后增长仍提醒', async () => {
    const grown = await post(flat, { ...flat, total_episodes: 10 });
    expect(grown.total_episodes).toBe(10);
    expect(grown.update_detected_at).toBeGreaterThan(20);
    expect(hasUnreadPlayRecordMessage(grown)).toBe(true);

    const shrunk = buildRefreshedPlayRecord(flat, detail(8), 40);
    expect(shrunk.total_episodes).toBe(8);
    expect(hasUnreadPlayRecordMessage(shrunk)).toBe(false);
    expect(
      hasUnreadPlayRecordMessage(
        await post(shrunk, { ...flat, total_episodes: 9 }),
      ),
    ).toBe(true);
  });
});
