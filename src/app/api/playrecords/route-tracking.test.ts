/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { db } from '@/lib/db';
import type { PlayRecord } from '@/lib/types';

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
    expect(saved.update_baseline_group_total).toBeUndefined();
    expect(saved.update_message_read_group_total).toBeUndefined();
  });
});
