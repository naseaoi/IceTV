import {
  type TrackingCalendarItem,
  getTrackingStatus,
  isTrackingListItem,
  sortTrackingList,
  toWeekday,
} from './tracking-calendar';

function item(
  key: string,
  patch: Partial<TrackingCalendarItem> = {},
): TrackingCalendarItem {
  return {
    key,
    source: 'src',
    id: key,
    title: key,
    searchTitle: key,
    year: '2026',
    cover: '',
    origin: 'record',
    episodeIndex: 1,
    totalEpisodes: 12,
    hasUpdate: false,
    updateDetectedAt: null,
    airWeekday: null,
    sourceName: '',
    ongoing: false,
    trackingPinned: false,
    activityAt: 0,
    resume: null,
    ...patch,
  };
}

describe('isTrackingListItem', () => {
  it('只收有证据仍在更新的作品，更新发现时间不算排期', () => {
    expect(isTrackingListItem(item('update', { hasUpdate: true }))).toBe(true);
    expect(isTrackingListItem(item('airing', { airWeekday: 4 }))).toBe(true);
    expect(isTrackingListItem(item('ongoing', { ongoing: true }))).toBe(true);
    expect(isTrackingListItem(item('pinned', { trackingPinned: true }))).toBe(
      true,
    );
    expect(isTrackingListItem(item('default'))).toBe(false);
    expect(isTrackingListItem(item('detected', { updateDetectedAt: 1 }))).toBe(
      false,
    );
    expect(isTrackingListItem(item('bad', { airWeekday: 8 }))).toBe(false);
  });
});

describe('sortTrackingList', () => {
  it('有更新在前并按发现时间倒序，其次周一到周日，其余按最近观看', () => {
    const sorted = sortTrackingList([
      item('old-ongoing', { ongoing: true, activityAt: 1 }),
      item('sun', { airWeekday: 7 }),
      item('new-ongoing', { ongoing: true, activityAt: 2 }),
      item('old-update', { hasUpdate: true, updateDetectedAt: 1 }),
      item('mon', { airWeekday: 1 }),
      item('new-update', { hasUpdate: true, updateDetectedAt: 2 }),
    ]);
    expect(sorted.map((entry) => entry.key)).toEqual([
      'new-update',
      'old-update',
      'mon',
      'sun',
      'new-ongoing',
      'old-ongoing',
    ]);
  });
});

describe('getTrackingStatus', () => {
  it('有更新优先于播出日', () => {
    expect(
      getTrackingStatus(item('a', { hasUpdate: true, airWeekday: 4 }), 4),
    ).toEqual({ tone: 'update', label: '有更新' });
  });

  it('按本地今天给出今天、明天，跨周日回绕', () => {
    expect(getTrackingStatus(item('a', { airWeekday: 4 }), 4)?.label).toBe(
      '今天更新',
    );
    expect(getTrackingStatus(item('a', { airWeekday: 1 }), 7)?.label).toBe(
      '明天更新',
    );
    expect(getTrackingStatus(item('a', { airWeekday: 6 }), 4)?.label).toBe(
      '周六更新',
    );
    expect(getTrackingStatus(item('a', { airWeekday: 4 }), 4)?.tone).toBe(
      'today',
    );
  });

  it('未知今天时只给星期', () => {
    expect(getTrackingStatus(item('a', { airWeekday: 4 }), null)?.label).toBe(
      '周四更新',
    );
    expect(getTrackingStatus(item('a'), null)).toBeNull();
  });
});

describe('toWeekday', () => {
  it('周日记为 7', () => {
    expect(toWeekday(new Date(2026, 10, 15, 12))).toBe(7);
    expect(toWeekday(new Date(2026, 10, 12, 12))).toBe(4);
  });
});
