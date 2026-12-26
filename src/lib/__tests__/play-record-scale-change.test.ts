/** @jest-environment node */

import { buildRefreshedPlayRecord as refresh } from '@/lib/cron/metadata-refresh';
import { parseGirigiriPlaylists } from '@/lib/giri';
import {
  hasPlayRecordUpdate,
  hasUnreadPlayRecordMessage,
  markPlayRecordMessageRead,
  markPlayRecordUpdateRead,
  mergePlayRecordUpdateBaseline as save,
} from '@/lib/play-records';
import type { PlayRecord, SearchResult } from '@/lib/types';

import { createGiriTrackingResponse } from './__fixtures__/giri-tracking';

const flat: PlayRecord = {
  title: '测试',
  source_name: 'Giri',
  cover: '',
  year: '2026',
  index: 3,
  total_episodes: 8,
  play_time: 60,
  total_time: 900,
  save_time: 1,
};

function detail(first: number, second: number): SearchResult {
  const { info } = createGiriTrackingResponse(first, second);
  return {
    id: '1',
    source: 'giri',
    source_name: 'Giri',
    title: flat.title,
    year: flat.year,
    poster: '',
    ...parseGirigiriPlaylists(info.vod_play_from, info.vod_play_url),
  };
}

function expectNoUpdate(record: PlayRecord) {
  expect(hasPlayRecordUpdate(record)).toBe(false);
  expect(hasUnreadPlayRecordMessage(record)).toBe(false);
}

describe('计集刻度切换', () => {
  it('单线增为双线、已读新集后撤掉第二条线路，不会重新提醒，之后新增仍提醒', () => {
    const grouped = refresh(save(null, flat), detail(8, 8), 10);
    const grown = refresh(grouped, detail(9, 8), 20);
    expect(hasUnreadPlayRecordMessage(grown)).toBe(true);
    const read = markPlayRecordUpdateRead(markPlayRecordMessageRead(grown));
    expectNoUpdate(read);

    const removed = refresh(read, detail(9, 0), 30);
    expectNoUpdate(removed);
    expect(removed.update_detected_at).toBe(20);

    const next = refresh(removed, detail(10, 0), 40);
    expect(hasUnreadPlayRecordMessage(next)).toBe(true);
    expect(next.update_detected_at).toBe(40);
  });

  it('撤掉或新增其他线路时，已发现的未读更新继续提醒且不改发现时间', () => {
    const unread = refresh(
      refresh(save(null, flat), detail(8, 8), 10),
      detail(9, 8),
      20,
    );
    const removed = refresh(unread, detail(9, 0), 30);
    for (const record of [
      removed,
      refresh(removed, detail(9, 8), 40),
      save(unread, { ...flat, total_episodes: 9 }, 30),
    ]) {
      expect(hasPlayRecordUpdate(record)).toBe(true);
      expect(hasUnreadPlayRecordMessage(record)).toBe(true);
      expect(record.update_detected_at).toBe(20);
    }

    const messageRead = markPlayRecordMessageRead(unread);
    for (const record of [
      refresh(messageRead, detail(9, 0), 30),
      save(messageRead, { ...flat, total_episodes: 9 }, 30),
    ]) {
      expect(hasPlayRecordUpdate(record)).toBe(true);
      expect(hasUnreadPlayRecordMessage(record)).toBe(false);
    }
  });

  it.each([
    ['集数不变', 8, 8],
    ['集数增加', 12, 12],
  ])('多线路失去分组信息且%s时不算更新', (_, first, second) => {
    const grouped = save(null, {
      ...flat,
      total_episodes: 16,
      group_label: '繁中',
      group_index: 3,
      group_total: 8,
      update_baseline_episodes: 4,
    });
    const total = first + second;
    for (const record of [
      refresh(
        grouped,
        { ...detail(first, second), episode_groups: undefined },
        30,
      ),
      save(grouped, { ...flat, total_episodes: total }, 30),
    ]) {
      expect(record.update_detected_at).toBeUndefined();
      expect(record.update_baseline_episodes).toBe(total);
      expectNoUpdate(record);
    }
  });

  it('整部计集改为多线路时以组内总数重建基线', () => {
    const previous = save(null, flat);
    for (const record of [
      refresh(previous, detail(9, 9), 40),
      save(
        previous,
        {
          ...flat,
          total_episodes: 18,
          group_index: 3,
          group_total: 9,
          update_baseline_group_total: 4,
        },
        40,
      ),
    ]) {
      expect(record.update_detected_at).toBeUndefined();
      expect(record.update_baseline_group_total).toBe(9);
      expectNoUpdate(record);
    }
  });
});
