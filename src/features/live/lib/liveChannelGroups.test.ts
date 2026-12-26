import type { LiveChannel } from '@/features/live/types';
import { LIVE_LINE_RESULT_TTL_MS } from '@/lib/live-line-results';

import {
  groupLiveChannels,
  matchesLiveChannel,
  sortLiveLines,
} from './liveChannelGroups';

const line = (id: string, name: string, status?: LiveChannel['health']) => ({
  id,
  lineId: id,
  name,
  logo: id,
  group: id,
  tvgId: id,
  url: id,
  health: status,
});

it('归一频道名称，保留第一条展示信息与订阅线路编号，CCTV5+ 独立成组', () => {
  const channels = [
    line('a', 'CCTV5 高清'),
    line('b', 'CCTV5+'),
    line('c', 'cctv5 HD'),
    line('d', '高清'),
  ];
  const groups = groupLiveChannels(channels);
  expect(groups).toHaveLength(3);
  expect(groups[0]).toMatchObject({
    name: 'CCTV5 高清',
    logo: 'a',
    group: 'a',
    groupKey: 'cctv5',
    lines: [channels[0], channels[2]],
  });
  expect(groups[2].groupKey).toBe('高清');
  expect(matchesLiveChannel(groups[0], 'CCTV5 HD')).toBe(true);
  expect(matchesLiveChannel(groups[1], '5+')).toBe(true);
  expect(matchesLiveChannel(groups[1], '不存在')).toBe(false);
});

it('本机成功、服务器可用延迟、slow、unknown、本机失败/failed、ended 顺序稳定', () => {
  const now = 10_000_000;
  const channels = [
    line('ended', 'x', { status: 'ended' }),
    line('failed', 'x', { status: 'failed' }),
    line('unknown', 'x'),
    line('slow', 'x', { status: 'slow' }),
    line('ok2', 'x', { status: 'ok', latencyMs: 200 }),
    line('ok1', 'x', { status: 'ok', latencyMs: 100 }),
    line('localFailed', 'x', { status: 'ok', latencyMs: 1 }),
    line('localOk', 'x', { status: 'failed' }),
  ];
  const local = new Map([
    ['localFailed', { ok: false, at: now }],
    ['localOk', { ok: true, at: now }],
  ]);
  expect(sortLiveLines(channels, local, now).map((item) => item.id)).toEqual([
    'localOk',
    'ok1',
    'ok2',
    'slow',
    'unknown',
    'failed',
    'localFailed',
    'ended',
  ]);
  expect(channels[0].id).toBe('ended');
  expect(
    sortLiveLines(channels, local, now + LIVE_LINE_RESULT_TTL_MS)[0].id,
  ).toBe('localFailed');
});

it.each([
  ['CCTV6', 'CCTV6电影', 'CCTV-6 电影 (1080p)', 'CCTV6 电影频道 4K'],
  ['CCTV1', 'CCTV1综合', 'CCTV-1 高清'],
  ['CCTV5+', 'CCTV5+体育赛事'],
  ['CCTV4', 'CCTV4中文国际'],
  ['CCTV14', 'CCTV14少儿'],
  ['CCTV4K', 'CCTV-4K', 'CCTV4K超高清'],
  ['CGTN阿语', 'CGTN阿拉伯语'],
])('同一频道的不同写法合为一组：%s', (...names) => {
  const groups = groupLiveChannels(names.map((name) => line(name, name)));
  expect(groups).toHaveLength(1);
  expect(groups[0].lines).toHaveLength(names.length);
});

it('节目不同的频道保持独立，副名与编号不符时不合并', () => {
  const names = [
    'CCTV4',
    'CCTV4美洲',
    'CCTV4欧洲',
    'CCTV4K',
    'CCTV8',
    'CCTV8K超高清',
    'CCTV5体育',
    'CCTV5+体育赛事',
    'CCTV1',
    'CCTV14少儿',
    'CCTV6体育',
    'CCTV兵器科技',
  ];
  expect(groupLiveChannels(names.map((name) => line(name, name)))).toHaveLength(
    names.length,
  );
});

it('频道号后的画质标记不与 4K / 8K 频道混淆', () => {
  const groups = groupLiveChannels(
    ['CCTV8', 'CCTV8 4K', 'CCTV16 4K', 'CCTV16奥林匹克'].map((name) =>
      line(name, name),
    ),
  );
  expect(groups.map((group) => group.groupKey)).toEqual(['cctv8', 'cctv16']);
});

it('合并后仍可按副名搜索，输入到一半也能命中', () => {
  const [group] = groupLiveChannels([
    line('a', 'CCTV-6'),
    line('b', 'CCTV-6 电影'),
  ]);
  for (const query of ['电影', 'cctv6电', 'CCTV6电影', 'cctv6']) {
    expect(matchesLiveChannel(group, query)).toBe(true);
  }
});
