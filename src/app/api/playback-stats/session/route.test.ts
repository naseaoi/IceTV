/** @jest-environment node */
import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { PLAYBACK_BUCKET_MS } from '@/features/playback-stats/types';
import { partyHub } from '@/features/watch-party/lib/party-hub.server';
installWebPolyfills();
const mockProfile = jest.fn();
const mockV1 = jest.fn();
const mockV2 = jest.fn();
const mockGuard = jest.fn();
jest.mock('@/lib/api-auth', () => ({
  requireActiveUser: (...args: unknown[]) => mockGuard(...args),
  isGuardFailure: (result: object) => 'response' in result,
}));
jest.mock('@/lib/db', () => ({
  db: {
    getUserProfile: (...args: unknown[]) => mockProfile(...args),
    savePlaybackSession: (...args: unknown[]) => mockV1(...args),
    saveWatchSessionReport: (...args: unknown[]) => mockV2(...args),
  },
}));
const mockSites = jest.fn();
let mockEnabled = true;
jest.mock('@/lib/config', () => ({
  getAvailableApiSites: (...args: unknown[]) => mockSites(...args),
  getConfigForRead: async () => ({
    SiteConfig: { EnableWatchParty: mockEnabled },
    SourceConfig: [
      { key: 'source' },
      { key: 'other' },
      { key: 'adult', nsfw: true },
    ],
  }),
}));
const { POST } = require('./route') as typeof import('./route');
const start = Math.floor(Date.now() / PLAYBACK_BUCKET_MS) * PLAYBACK_BUCKET_MS;
const session = {
  id: 'session_1234',
  source: 'source',
  video_id: 'video',
  title: ' title ',
  episode_index: 1,
  started_at: start,
  ended_at: start + 1000,
  created_at: start,
  watch_seconds: 999,
  last_position: 30,
  total_time: 60,
};
const bucket = { start, watch_ms: 1000 };
const request = (body: unknown) => ({ json: async () => body }) as NextRequest;
beforeEach(() => {
  jest.clearAllMocks();
  mockGuard.mockResolvedValue({ username: 'demo' });
  mockSites.mockResolvedValue(
    ['source', 'other', 'adult'].map((key) => ({ key })),
  );
  mockV1.mockResolvedValue(null);
  mockV2.mockResolvedValue({
    historyId: 'history_1234',
    levelUp: { level: 2 },
  });
});
it('v2 桶和规范化历史一起写入并返回 id', async () => {
  const response = await POST(
    request({
      session,
      buckets: [bucket],
      history: {
        total_episodes: 12,
        group_label: ' x ',
        group_index: 1,
        group_total: 12,
      },
    }),
  );
  expect(await response.json()).toEqual({
    success: true,
    historyId: 'history_1234',
    levelUp: { level: 2 },
  });
  expect(mockV2).toHaveBeenCalledWith(
    'demo',
    expect.objectContaining({ title: 'title' }),
    [bucket],
    expect.objectContaining({ total_episodes: 12, group_label: 'x' }),
    undefined,
  );
  expect(mockV1).not.toHaveBeenCalled();
});
it.each([
  null,
  {},
  Array.from({ length: 101 }, () => bucket),
  [{ ...bucket, start: start + 1 }],
  [{ ...bucket, start: start - 2 * PLAYBACK_BUCKET_MS }],
  [{ ...bucket, start: start + 2 * PLAYBACK_BUCKET_MS }],
  [{ ...bucket, watch_ms: 0 }],
  [{ ...bucket, watch_ms: -1 }],
  [{ ...bucket, watch_ms: PLAYBACK_BUCKET_MS + 1 }],
  [{ ...bucket, watch_ms: '1000' }],
])('拒绝非法桶 %j', async (buckets) => {
  expect((await POST(request({ session, buckets }))).status).toBe(400);
  expect(mockV2).not.toHaveBeenCalled();
});
it.each([
  { id: 'bad', total_episodes: 1 },
  { total_episodes: 0 },
  { total_episodes: 1, group_index: -1 },
  null,
])('拒绝非法历史 %j', async (history) => {
  expect(
    (await POST(request({ session, buckets: [bucket], history }))).status,
  ).toBe(400);
  expect(mockV2).not.toHaveBeenCalled();
});
it('v1 保持客户端秒数且不写历史，零时长不落库', async () => {
  await POST(request({ session, history: { total_episodes: 1 } }));
  expect(mockV1).toHaveBeenCalledWith(
    'demo',
    expect.objectContaining({ watch_seconds: 999 }),
  );
  expect(mockV2).not.toHaveBeenCalled();
  mockV1.mockClear();
  expect(
    await (
      await POST(request({ session: { ...session, watch_seconds: 0 } }))
    ).json(),
  ).toEqual({ success: true, historyId: null, levelUp: null });
  expect(mockV1).not.toHaveBeenCalled();
});
it('空桶仍交给存储确认已有累计值，已删历史返回 null', async () => {
  mockV2.mockResolvedValue({ historyId: null, levelUp: null });
  expect(
    await (
      await POST(
        request({
          session,
          buckets: [],
          history: { id: 'history_1234', total_episodes: 1 },
        }),
      )
    ).json(),
  ).toEqual({ success: true, historyId: null, levelUp: null });
});
it('非法 JSON 与未登录请求不会写入', async () => {
  const bad = {
    json: async () => {
      throw new SyntaxError('Invalid JSON');
    },
  } as unknown as NextRequest;
  expect((await POST(bad)).status).toBe(400);
  mockGuard.mockResolvedValue({
    response: new Response(null, { status: 401 }),
  });
  expect((await POST(request({ session, buckets: [bucket] }))).status).toBe(
    401,
  );
  expect(mockV1).not.toHaveBeenCalled();
  expect(mockV2).not.toHaveBeenCalled();
});
it('异常信息留在服务端', async () => {
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockV2.mockRejectedValue(new Error('private SQL'));
  const response = await POST(request({ session, buckets: [bucket] }));
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: 'Internal Server Error' });
  spy.mockRestore();
});
it('只有正在播放且来源可计数时返回在看人数', async () => {
  const send = async (
    username: string,
    overrides: Record<string, unknown>,
    watching?: boolean,
  ) => {
    mockGuard.mockResolvedValue({ username });
    const response = await POST(
      request({
        session: { ...session, id: `session_${username}`, ...overrides },
        buckets: [bucket],
        watching,
      }),
    );
    expect(response.status).toBe(200);
    return (await response.json()).viewerCount;
  };
  expect(await send('alice', {}, true)).toBe(1);
  expect(await send('bob', { source: 'other', episode_index: 5 }, true)).toBe(
    2,
  );
  expect(await send('carol', { source: 'adult' }, true)).toBeUndefined();
  expect(await send('dave', { source: 'no-access' }, true)).toBeUndefined();
  expect(await send('erin', {})).toBeUndefined();
  expect(await send('bob', { source: 'other' }, false)).toBeUndefined();
  expect(await send('alice', {}, true)).toBe(1);
});
it('人数统计失败不影响已入库的上报', async () => {
  const spy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockSites.mockRejectedValue(new Error('config'));
  const response = await POST(
    request({ session, buckets: [bucket], watching: true }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    success: true,
    historyId: 'history_1234',
    levelUp: { level: 2 },
  });
  spy.mockRestore();
});

it('非法房间标识忽略，末次上报按公开资料 ID 核实后只传服务端统计上下文', async () => {
  const report = (partyRoomId: unknown) =>
    POST(request({ session, buckets: [bucket], partyRoomId }));
  expect((await report({})).status).toBe(200);
  expect(mockProfile).not.toHaveBeenCalled();
  const sources = new Set(['source']);
  const user = { id: 'profile', nickname: '昵称', avatar: null };
  const room = partyHub.create(
    user,
    {
      source: 'source',
      videoId: 'video',
      title: 'Title',
      year: '',
      episode: { index: 0 },
      position: 0,
      playing: true,
      rate: 1,
      blockAd: false,
      sampledAt: Date.now(),
      seq: 0,
    },
    sources,
  );
  partyHub.join(
    { ...user, id: 'member' },
    room.snapshot.inviteCode,
    undefined,
    sources,
  );
  partyHub.disable();
  mockProfile.mockResolvedValue({ profile_id: user.id });
  expect((await report(room.roomId)).status).toBe(200);
  expect(mockProfile).toHaveBeenCalledWith('demo');
  expect(mockV2.mock.calls[1][4]).toMatchObject({
    roomId: room.roomId,
    isHost: true,
    maxMembers: 2,
    titleNorm: 'title',
  });
});

describe('在看邀请', () => {
  const sources = new Set(['other']);
  const report = async (extra: Record<string, unknown> = {}) =>
    (
      await POST(
        request({
          session,
          buckets: [bucket],
          watching: true,
          acceptPartyInvite: true,
          ...extra,
        }),
      )
    ).json();
  function invite(source = 'other') {
    const room = partyHub.create(
      { id: 'host', nickname: '房主', avatar: null },
      {
        source,
        videoId: 'v',
        title: 'T-itle',
        year: 'unknown',
        episode: { index: 1 },
        position: 10,
        playing: false,
        rate: 1,
        blockAd: false,
        sampledAt: Date.now(),
        seq: 0,
      },
      new Set([source]),
    );
    partyHub.action('host', { ...room, action: 'invite' }, sources);
    return room.snapshot.inviteCode;
  }
  beforeEach(() => {
    mockProfile.mockResolvedValue({ profile_id: 'viewer', nickname: '观众' });
  });
  afterEach(() => {
    partyHub.disable();
    mockEnabled = true;
  });
  it('无开放邀请、不同作品、开关关闭、未明确接收或不可计数时跳过资料查询', async () => {
    expect((await report()).partyInvite).toBeUndefined();
    invite();
    for (const extra of [
      { watching: false },
      { watching: 1 },
      { acceptPartyInvite: undefined },
      { acceptPartyInvite: false },
      { acceptPartyInvite: 1 },
      { session: { ...session, source: 'adult' } },
      { session: { ...session, source: 'denied' } },
      { session: { ...session, year: '2025' } },
      { session: { ...session, title: 'other' } },
    ])
      expect((await report(extra)).partyInvite).toBeUndefined();
    mockEnabled = false;
    expect((await report()).partyInvite).toBeUndefined();
    expect(mockProfile).not.toHaveBeenCalled();
  });
  it('成人源房间不向普通源观众发邀请', async () => {
    invite('adult');
    expect((await report()).partyInvite).toBeUndefined();
  });
  it('只撤下在看登记时不写统计与历史，按页面标识撤下', async () => {
    const { watch_seconds: _seconds, ...work } = { ...session, title: '独有' };
    const presenceId = 'page_12345';
    for (const id of ['session_a001', 'session_a002'])
      await report({ session: { ...work, id }, presenceId });
    mockV2.mockClear();
    const response = await POST(
      request({ session: work, presenceId, watching: false }),
    );
    expect(response.status).toBe(200);
    expect(mockV1).not.toHaveBeenCalled();
    expect(mockV2).not.toHaveBeenCalled();
    mockGuard.mockResolvedValue({ username: 'another' });
    expect((await report({ session: work })).viewerCount).toBe(1);
  });
  it('邀请异常仍返回人数和统计结果', async () => {
    invite();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockProfile.mockRejectedValueOnce(new Error('db'));
    expect(await report()).toEqual({
      success: true,
      viewerCount: expect.any(Number),
      historyId: 'history_1234',
      levelUp: { level: 2 },
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
  it('无昵称或无房主源权限跳过，满足条件时复用源列表只发一次', async () => {
    const code = invite();
    mockProfile.mockResolvedValueOnce({ profile_id: 'viewer', nickname: null });
    expect((await report()).partyInvite).toBeUndefined();
    mockSites.mockResolvedValueOnce([{ key: 'source' }]);
    expect((await report()).partyInvite).toBeUndefined();
    expect(
      (await report({ mutedPartyHosts: ['host'] })).partyInvite,
    ).toBeUndefined();
    mockSites.mockClear();
    expect((await report({ mutedPartyHosts: 'host' })).partyInvite).toEqual({
      code,
      host: { id: 'host', nickname: '房主', avatar: null },
      episode: { index: 1 },
      position: 10,
    });
    expect(mockSites).toHaveBeenCalledTimes(1);
    expect((await report()).partyInvite).toBeUndefined();
  });
});
