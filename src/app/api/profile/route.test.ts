/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';

jest.mock('next/headers', () => ({ cookies: jest.fn() }));
jest.mock('@/lib/auth-session.server', () => ({
  getServerAuthSession: jest.fn(),
}));

jest.mock('@/lib/api-auth', () => ({
  requireActiveUser: jest.fn(),
  requireAdmin: jest.fn(),
  isGuardFailure: (value: { response?: unknown }) => Boolean(value.response),
}));
jest.mock('@/lib/db', () => ({
  db: {
    ensureUserProfile: jest.fn(),
    updateUserProfile: jest.fn(),
    getProfileShowcase: jest.fn(),
    getUserOAuthIdentity: jest.fn(),
    isNicknameAvailable: jest.fn(),
    getUserProfileById: jest.fn(),
    getUserProfileView: jest.fn(),
    getUserPublicReviewPage: jest.fn(),
    getUserFollowPage: jest.fn(),
    getFavoriteLibraryPage: jest.fn(),
    setUserFollow: jest.fn(),
    setVideoReviewLike: jest.fn(),
    reportVideoReview: jest.fn(),
    getReviewReportPage: jest.fn(),
    moderateReviewReports: jest.fn(),
  },
}));

installWebPolyfills();
const { NextResponse } = require('next/server');
const { requireActiveUser, requireAdmin } = require('@/lib/api-auth');
const { db } = require('@/lib/db');
const { NicknameTakenError } = require('@/lib/review-social-storage');
const profile = require('./route');
const availability = require('./nickname-availability/route');
const follows = require('../follows/route');
const likes = require('../reviews/likes/route');
const reports = require('../reviews/reports/route');
const admin = require('../admin/reviews/reports/route');
const user = require('../users/[profileId]/route');
const reviews = require('../users/[profileId]/reviews/route');
const favorites = require('../users/[profileId]/favorites/route');
const followList = require('../users/[profileId]/follows/route');
const context = { params: Promise.resolve({ profileId: 'AbCdEf012345' }) };
const target = {
  profileId: 'AbCdEf012345',
  title_norm: 'reviewdemo',
  year: '2026',
};
let requestNumber = 0;
function request(method = 'GET', body?: unknown, query = ''): NextRequest {
  return {
    method,
    nextUrl: new URL(`http://localhost/api/profile${query}`),
    headers: new Headers({ 'x-forwarded-for': `10.1.0.${++requestNumber}` }),
    json: async () => body,
  } as unknown as NextRequest;
}

beforeEach(() => {
  jest.resetAllMocks();
  db.getProfileShowcase.mockResolvedValue([]);
  requireActiveUser.mockResolvedValue({ username: 'reader', role: 'user' });
  requireAdmin.mockResolvedValue({ username: 'admin', role: 'admin' });
  db.ensureUserProfile.mockResolvedValue({
    username: 'reader',
    profile_id: 'Reader012345',
    nickname: 'Reader',
    avatar_seed: null,
    favorites_public: 0,
  });
  db.getUserProfileById.mockResolvedValue({
    username: 'author',
    profile_id: target.profileId,
    nickname: 'Author',
    favorites_public: 0,
  });
  db.getUserPublicReviewPage.mockResolvedValue({ items: [], nextCursor: null });
  db.getUserFollowPage.mockResolvedValue({ items: [], nextCursor: null });
  db.getFavoriteLibraryPage.mockResolvedValue({
    items: [],
    total: 0,
    nextCursor: null,
  });
});

it('returns only public profile fields and validates updates', async () => {
  expect(await (await profile.GET(request())).json()).toEqual({
    profileId: 'Reader012345',
    nickname: 'Reader',
    suggestedNickname: null,
    avatarSeed: null,
    level: 1,
    libraryVisibility: 0,
    bio: null,
    showcase: [],
    watchTimePublic: false,
    guestVisible: false,
  });
  db.updateUserProfile.mockResolvedValue({
    profile_id: 'Reader012345',
    nickname: 'NewName',
    favorites_public: 1,
  });
  expect(
    (
      await profile.PUT(
        request('PUT', { nickname: 'NewName', favoritesPublic: true }),
      )
    ).status,
  ).toBe(200);
  expect(db.updateUserProfile).toHaveBeenCalledWith('reader', {
    nickname: 'NewName',
    libraryVisibility: 1,
  });
  expect(
    (await profile.PUT(request('PUT', { nickname: 'admin' }))).status,
  ).toBe(400);
  expect(
    (await profile.PUT(request('PUT', { favoritesPublic: 'yes' }))).status,
  ).toBe(400);
  db.updateUserProfile.mockRejectedValueOnce(new NicknameTakenError());
  const duplicate = await profile.PUT(request('PUT', { nickname: 'NewName' }));
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toEqual({ error: '昵称已被使用' });
});

describe('LinuxDo 建议昵称', () => {
  beforeEach(() => {
    db.ensureUserProfile.mockResolvedValue({
      username: 'reader',
      profile_id: 'Reader012345',
      nickname: null,
      favorites_public: 0,
    });
    db.getUserOAuthIdentity.mockResolvedValue({
      provider: 'linuxdo',
      providerUsername: 'LinuxReader',
    });
    db.isNicknameAvailable.mockResolvedValue(true);
  });

  it('只返回建议，保存前保持昵称为空', async () => {
    const response = await profile.GET(request());
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toMatchObject({
      nickname: null,
      suggestedNickname: 'LinuxReader',
    });
    expect(db.getUserOAuthIdentity).toHaveBeenCalledWith('reader');
    expect(db.isNicknameAvailable).toHaveBeenCalledWith(
      'LinuxReader',
      'reader',
    );
    expect(db.updateUserProfile).not.toHaveBeenCalled();
  });

  it('已有昵称时跳过建议与绑定查询', async () => {
    db.ensureUserProfile.mockResolvedValue({ nickname: '已有昵称' });
    expect(await (await profile.GET(request())).json()).toMatchObject({
      nickname: '已有昵称',
      suggestedNickname: null,
    });
    expect(db.getUserOAuthIdentity).not.toHaveBeenCalled();
    expect(db.isNicknameAvailable).not.toHaveBeenCalled();
  });

  it('未绑定时保持空昵称', async () => {
    db.getUserOAuthIdentity.mockResolvedValue(null);
    expect(
      (await (await profile.GET(request())).json()).suggestedNickname,
    ).toBeNull();
    expect(db.isNicknameAvailable).not.toHaveBeenCalled();
  });

  it('重名按 _ld、_ld2 顺序选择首个可用值', async () => {
    db.isNicknameAvailable
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false);
    expect(
      (await (await profile.GET(request())).json()).suggestedNickname,
    ).toBe('LinuxReader_ld2');
    expect(db.isNicknameAvailable.mock.calls).toEqual([
      ['LinuxReader', 'reader'],
      ['LinuxReader_ld', 'reader'],
      ['LinuxReader_ld2', 'reader'],
    ]);
  });

  it.each([
    ['  ＡＢ. c!  ', 'ABc'],
    ['读'.repeat(20), '读'.repeat(16)],
    ['𠮷'.repeat(20), '𠮷'.repeat(16)],
  ])('合法化用户名 %s 为 %s', async (providerUsername, expected) => {
    db.getUserOAuthIdentity.mockResolvedValue({
      provider: 'linuxdo',
      providerUsername,
    });
    expect(
      (await (await profile.GET(request())).json()).suggestedNickname,
    ).toBe(expected);
  });

  it.each(['a', '!!!', ' ＡＤＭＩＮ ', '站长'])(
    '合法化后仍无效时保持空值：%s',
    async (providerUsername) => {
      db.getUserOAuthIdentity.mockResolvedValue({
        provider: 'linuxdo',
        providerUsername,
      });
      expect(
        (await (await profile.GET(request())).json()).suggestedNickname,
      ).toBeNull();
      expect(db.isNicknameAvailable).not.toHaveBeenCalled();
    },
  );

  it('为后缀留出字符长度，超过 9 次后继续递增', async () => {
    db.getUserOAuthIdentity.mockResolvedValue({
      provider: 'linuxdo',
      providerUsername: '𠮷'.repeat(20),
    });
    db.isNicknameAvailable.mockImplementation(async (name: string) =>
      name.endsWith('_ld10'),
    );
    expect(
      (await (await profile.GET(request())).json()).suggestedNickname,
    ).toBe(`${'𠮷'.repeat(11)}_ld10`);
    expect(db.isNicknameAvailable.mock.calls[1][0]).toBe(
      `${'𠮷'.repeat(13)}_ld`,
    );
  });

  it('100 个候选全部占用时保持空值', async () => {
    db.isNicknameAvailable.mockResolvedValue(false);
    expect(
      (await (await profile.GET(request())).json()).suggestedNickname,
    ).toBeNull();
    expect(db.isNicknameAvailable).toHaveBeenCalledTimes(100);
    expect(db.isNicknameAvailable).toHaveBeenLastCalledWith(
      'LinuxReader_ld99',
      'reader',
    );
  });

  it('查询失败显式返回错误，不泄露数据库异常', async () => {
    const log = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    db.isNicknameAvailable.mockRejectedValue(
      new Error('private database error'),
    );
    try {
      const response = await profile.GET(request());
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: '操作失败，请稍后重试' });
    } finally {
      log.mockRestore();
    }
  });
});

it('allows reserved nicknames only for the owner', async () => {
  db.updateUserProfile.mockResolvedValue({
    profile_id: 'Owner0123456',
    nickname: '站长',
    favorites_public: 0,
  });
  expect((await profile.PUT(request('PUT', { nickname: '站长' }))).status).toBe(
    400,
  );
  requireActiveUser.mockResolvedValue({ username: 'boss', role: 'owner' });
  expect((await profile.PUT(request('PUT', { nickname: '站长' }))).status).toBe(
    200,
  );
  expect(db.updateUserProfile).toHaveBeenCalledWith('boss', {
    nickname: '站长',
  });
  db.isNicknameAvailable.mockResolvedValue(true);
  const query = `?${new URLSearchParams({ nickname: '管理员' })}`;
  expect(
    await (await availability.GET(request('GET', undefined, query))).json(),
  ).toEqual({ available: true });
  requireActiveUser.mockResolvedValue({ username: 'reader', role: 'user' });
  expect(
    (await (await availability.GET(request('GET', undefined, query))).json())
      .available,
  ).toBe(false);
});

it.each(['Avatar012345', 'a'.repeat(8), 'Z'.repeat(24), null])(
  'accepts avatar-only updates including reset: %s',
  async (avatarSeed) => {
    db.updateUserProfile.mockResolvedValue({
      profile_id: 'Reader012345',
      nickname: null,
      avatar_seed: avatarSeed,
      favorites_public: 0,
    });
    const response = await profile.PUT(request('PUT', { avatarSeed }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      profileId: 'Reader012345',
      nickname: null,
      avatarSeed,
      level: 1,
      libraryVisibility: 0,
      bio: null,
      showcase: [],
      watchTimePublic: false,
      guestVisible: false,
    });
    expect(db.updateUserProfile).toHaveBeenCalledWith('reader', { avatarSeed });
  },
);

it.each([
  '',
  'a'.repeat(7),
  'a'.repeat(25),
  'invalid-seed',
  '中文头像种子',
  123,
  {},
  [],
])('rejects invalid avatar seeds without writing: %j', async (avatarSeed) => {
  const response = await profile.PUT(request('PUT', { avatarSeed }));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: '头像参数无效' });
  expect(db.updateUserProfile).not.toHaveBeenCalled();
});

it('checks public nickname availability while excluding the current user', async () => {
  db.isNicknameAvailable.mockResolvedValue(true);
  expect(
    await (
      await availability.GET(request('GET', undefined, '?nickname=Reader'))
    ).json(),
  ).toEqual({ available: true });
  expect(db.isNicknameAvailable).toHaveBeenCalledWith('Reader', 'reader');
  requireActiveUser.mockResolvedValue({
    response: NextResponse.json({}, { status: 401 }),
  });
  expect(
    (await availability.GET(request('GET', undefined, '?nickname=Reader')))
      .status,
  ).toBe(200);
  expect(db.isNicknameAvailable).toHaveBeenLastCalledWith('Reader', undefined);
});

it('requires a nickname for all social writes', async () => {
  db.ensureUserProfile.mockResolvedValue({ nickname: null });
  for (const [handler, method] of [
    [follows.PUT, 'PUT'],
    [follows.DELETE, 'DELETE'],
    [likes.PUT, 'PUT'],
    [likes.DELETE, 'DELETE'],
    [reports.POST, 'POST'],
  ] as const) {
    const response = await handler(request(method, target));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: '请先设置昵称',
      code: 'NICKNAME_REQUIRED',
    });
  }
  expect(db.setUserFollow).not.toHaveBeenCalled();
  expect(db.setVideoReviewLike).not.toHaveBeenCalled();
});

it('maps opaque identities to server usernames and validates reports', async () => {
  db.setVideoReviewLike.mockResolvedValue({ liked: true, likeCount: 2 });
  expect(await (await likes.PUT(request('PUT', target))).json()).toEqual({
    liked: true,
    likeCount: 2,
  });
  expect(db.setVideoReviewLike).toHaveBeenCalledWith(
    'author',
    'reviewdemo',
    '2026',
    'reader',
    true,
  );
  db.setVideoReviewLike.mockResolvedValue(null);
  expect(
    (
      await likes.DELETE(
        request('DELETE', undefined, `?${new URLSearchParams(target)}`),
      )
    ).status,
  ).toBe(404);
  db.reportVideoReview.mockResolvedValue(true);
  expect(
    await (
      await reports.POST(
        request('POST', { ...target, reason: 'spoiler', detail: ' detail ' }),
      )
    ).json(),
  ).toEqual({ ok: true });
  expect(db.reportVideoReview).toHaveBeenCalledWith(
    'author',
    'reviewdemo',
    '2026',
    'reader',
    'spoiler',
    'detail',
  );
  expect(
    (await reports.POST(request('POST', { ...target, reason: 'invalid' })))
      .status,
  ).toBe(400);
  expect(
    (
      await reports.POST(
        request('POST', {
          ...target,
          reason: 'other',
          detail: 'x'.repeat(201),
        }),
      )
    ).status,
  ).toBe(400);
});

it('respects favorite privacy and excludes live and private fields', async () => {
  expect(await (await favorites.GET(request(), context)).json()).toEqual({
    hidden: true,
    libraryVisibility: 0,
  });
  expect(db.getFavoriteLibraryPage).not.toHaveBeenCalled();
  requireActiveUser.mockResolvedValue({ username: 'AUTHOR', role: 'user' });
  db.getFavoriteLibraryPage.mockResolvedValue({
    items: [
      {
        key: 'vod+1',
        favorite: {
          title: 'Work',
          year: '2026',
          cover: '',
          source_name: 'Source',
          total_episodes: 1,
          save_time: 10,
          origin: 'vod',
          secret: 'private',
        },
        playRecord: { index: 2 },
      },
    ],
    total: 1,
    nextCursor: null,
  });
  const response = await (await favorites.GET(request(), context)).json();
  expect(response.hidden).toBe(false);
  expect(response.items).toHaveLength(1);
  expect(response.items[0]).not.toHaveProperty('secret');
  expect(response.items[0]).not.toHaveProperty('playRecord');
  expect(db.getFavoriteLibraryPage).toHaveBeenCalledWith('author', {
    query: '',
    filter: 'all',
    sort: 'saved',
    cursor: undefined,
    profileScope: 'self',
  });
  expect((await reviews.GET(request(), context)).status).toBe(200);
  expect(
    (
      await followList.GET(
        request('GET', undefined, '?type=followers'),
        context,
      )
    ).status,
  ).toBe(200);
  expect(
    (await followList.GET(request('GET', undefined, '?type=invalid'), context))
      .status,
  ).toBe(400);
  db.getUserProfileById.mockResolvedValue(null);
  expect((await user.GET(request(), context)).status).toBe(404);
});

it('传递绑定筛选的收藏库游标并返回失效提示', async () => {
  const { InvalidFavoriteLibraryQuery } =
    await import('@/features/favorites/lib/library-storage');
  db.getUserProfileById.mockResolvedValue({
    username: 'author',
    favorites_public: 2,
  });
  db.getFavoriteLibraryPage.mockResolvedValue({
    items: [],
    nextCursor: 'next',
  });
  const response = await favorites.GET(
    request('GET', undefined, '?cursor=bound&filter=completed'),
    context,
  );
  expect((await response.json()).nextCursor).toBe('next');
  expect(db.getFavoriteLibraryPage).toHaveBeenCalledWith('author', {
    query: '',
    filter: 'completed',
    sort: 'saved',
    cursor: 'bound',
    profileScope: 'public',
  });
  db.getFavoriteLibraryPage.mockRejectedValue(
    new InvalidFavoriteLibraryQuery('收藏分页游标已失效，请重新加载'),
  );
  expect(
    (await favorites.GET(request('GET', undefined, '?cursor=invalid'), context))
      .status,
  ).toBe(400);
});

it.each([0, 1, 2, 3, 4])(
  '资料 API 保存数字公开等级 %s',
  async (libraryVisibility) => {
    db.updateUserProfile.mockResolvedValue({
      profile_id: 'Reader012345',
      nickname: 'Reader',
      avatar_seed: null,
      favorites_public: libraryVisibility,
    });
    const response = await profile.PUT(request('PUT', { libraryVisibility }));
    expect(response.status).toBe(200);
    expect((await response.json()).libraryVisibility).toBe(libraryVisibility);
    expect(db.updateUserProfile).toHaveBeenCalledWith('reader', {
      libraryVisibility,
    });
  },
);

it.each([-1, 5, 1.5, '2', null, true])(
  '拒绝非法公开等级 %j',
  async (libraryVisibility) => {
    expect(
      (await profile.PUT(request('PUT', { libraryVisibility }))).status,
    ).toBe(400);
    expect(db.updateUserProfile).not.toHaveBeenCalled();
  },
);

it.each([
  { libraryVisibility: 1, watchStatus: undefined, rating: undefined },
  { libraryVisibility: 2, watchStatus: 'completed', rating: undefined },
  { libraryVisibility: 3, watchStatus: 'completed', rating: 8 },
  { libraryVisibility: 4, watchStatus: undefined, rating: 8 },
])(
  '公开收藏按等级 $libraryVisibility 裁剪状态与评分',
  async ({ libraryVisibility, watchStatus, rating }) => {
    db.getUserProfileById.mockResolvedValue({
      username: 'author',
      favorites_public: libraryVisibility,
    });
    db.getFavoriteLibraryPage.mockResolvedValue({
      items: [
        {
          key: 'douban+1',
          favorite: { title: 'Demo', save_time: 10 },
          watchStatus: 'completed',
          myRating: 8,
        },
      ],
      nextCursor: null,
    });
    const body = await (await favorites.GET(request(), context)).json();
    expect(body.libraryVisibility).toBe(libraryVisibility);
    expect(body.items[0].watchStatus).toBe(watchStatus);
    expect(body.items[0].rating).toBe(rating);
    db.getFavoriteLibraryPage.mockClear();
    const filtered = await favorites.GET(
      request('GET', undefined, '?filter=completed'),
      context,
    );
    expect(filtered.status).toBe(watchStatus ? 200 : 400);
    if (!watchStatus) expect(db.getFavoriteLibraryPage).not.toHaveBeenCalled();
  },
);

it('returns follow status and grouped admin reports and applies moderation', async () => {
  db.setUserFollow.mockResolvedValue({ following: true, followerCount: 1 });
  expect(await (await follows.PUT(request('PUT', target))).json()).toEqual({
    following: true,
    followerCount: 1,
  });
  db.getReviewReportPage.mockResolvedValue({
    items: [],
    nextCursor: null,
    pendingTotal: 0,
  });
  expect(await (await admin.GET(request())).json()).toEqual({
    items: [],
    nextCursor: null,
    pendingTotal: 0,
  });
  expect(
    (
      await admin.POST(
        request('POST', {
          username: 'AUTHOR',
          title_norm: 'reviewdemo',
          year: '2026',
          action: 'mark-spoiler',
        }),
      )
    ).status,
  ).toBe(200);
  expect(db.moderateReviewReports).toHaveBeenCalledWith(
    'author',
    'reviewdemo',
    '2026',
    'mark-spoiler',
  );
  requireAdmin.mockResolvedValue({
    response: NextResponse.json({}, { status: 403 }),
  });
  expect((await admin.GET(request())).status).toBe(403);
});

it('enforces the active-user guard for protected routes', async () => {
  requireActiveUser.mockResolvedValue({
    response: NextResponse.json({}, { status: 401 }),
  });
  for (const handler of [profile.GET, follows.PUT, likes.PUT, reports.POST])
    expect((await handler(request())).status).toBe(401);
  for (const handler of [user.GET, reviews.GET, favorites.GET, followList.GET])
    expect((await handler(request(), context)).status).toBe(401);
});

it('保存简介、本命和时长开关并返回同一资料结构', async () => {
  const showcase = [{ key: 'vod+1', title: '作品', year: '2026', cover: '' }];
  db.getProfileShowcase.mockResolvedValue(showcase);
  db.updateUserProfile.mockResolvedValue({
    profile_id: 'Reader012345',
    bio: 'A B',
    watch_time_public: true,
    favorites_public: 0,
  });
  const response = await profile.PUT(
    request('PUT', {
      bio: ' Ａ\n  B ',
      showcaseKeys: ['vod+1', 'vod+1'],
      watchTimePublic: true,
    }),
  );
  expect(response.status).toBe(200);
  expect(db.updateUserProfile).toHaveBeenCalledWith('reader', {
    bio: 'A B',
    showcaseKeys: ['vod+1'],
    watchTimePublic: true,
  });
  expect(await response.json()).toMatchObject({
    bio: 'A B',
    showcase,
    watchTimePublic: true,
  });
  expect(await (await profile.GET(request())).json()).toMatchObject({
    showcase,
  });
});

it.each([
  [{ bio: null }, '简介必须为字符串'],
  [{ bio: '字'.repeat(61) }, '简介最多 60 个字'],
  [{ watchTimePublic: 1 }, '观影时长公开状态必须为布尔值'],
  [{ guestVisible: 1 }, '游客可见状态必须为布尔值'],
  [{ showcaseKeys: ['vod+1', 1] }, '本命作品必须为收藏键数组'],
  [{ showcaseKeys: ['bad'] }, '本命作品收藏键无效'],
  [
    { showcaseKeys: ['v+1', 'v+2', 'v+3', 'v+4', 'v+5'] },
    '本命作品最多选择 3 部',
  ],
])('拒绝新资料字段非法输入 %j', async (body, error) => {
  const response = await profile.PUT(request('PUT', body));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error });
  expect(db.updateUserProfile).not.toHaveBeenCalled();
});

it('将收藏归属或直播校验失败映射为可展示的 400', async () => {
  const { ProfileValidationError } = require('@/lib/user-profile');
  db.updateUserProfile.mockRejectedValue(
    new ProfileValidationError('本命作品须从自己的非直播收藏中选择'),
  );
  const response = await profile.PUT(
    request('PUT', { showcaseKeys: ['live+1'] }),
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: '本命作品须从自己的非直播收藏中选择',
  });
});

it('公开资料接口透传同一主页投影并保持私密时长为空', async () => {
  const view = { bio: '简介', showcase: [], watchHours: null };
  db.getUserProfileView.mockResolvedValue(view);
  expect(await (await user.GET(request(), context)).json()).toEqual(view);
  expect(db.getUserProfileView).toHaveBeenCalledWith('author', 'reader');
});

it('服务端首屏预取与公开接口共用资料投影', async () => {
  const { cookies } = require('next/headers');
  const { getServerAuthSession } = require('@/lib/auth-session.server');
  const { getInitialProfileView } = require('@/lib/user-profile.server');
  cookies.mockResolvedValue({ get: () => ({ value: 'session-cookie' }) });
  getServerAuthSession.mockResolvedValue({
    status: 'authenticated',
    username: 'reader',
    profileId: 'Reader012345',
  });
  const view = {
    bio: '简介',
    showcase: [{ key: 'vod+1', title: '作品', year: '', cover: '' }],
    watchHours: 12,
  };
  db.getUserProfileView.mockResolvedValue(view);
  expect(await getInitialProfileView(target.profileId)).toEqual({
    profile: await (await user.GET(request(), context)).json(),
    viewerId: 'Reader012345',
  });
  expect(db.getUserProfileView).toHaveBeenCalledWith('author', 'reader');
});

describe('游客访问个人主页', () => {
  const denied = (status = 401) =>
    requireActiveUser.mockResolvedValue({
      response: NextResponse.json({ error: 'Unauthorized' }, { status }),
    });
  const open = (extra = {}) =>
    db.getUserProfileById.mockResolvedValue({
      username: 'author',
      profile_id: target.profileId,
      favorites_public: 1,
      guest_visible: true,
      ...extra,
    });

  it('可保存游客可见状态', async () => {
    db.updateUserProfile.mockResolvedValue({ guest_visible: true });
    const response = await profile.PUT(request('PUT', { guestVisible: true }));
    expect(db.updateUserProfile).toHaveBeenCalledWith('reader', {
      guestVisible: true,
    });
    expect(await response.json()).toMatchObject({ guestVisible: true });
  });

  it('未开放与不存在的主页返回相同的 401，且不读取任何内容', async () => {
    denied();
    for (const row of [{ username: 'author', guest_visible: false }, null]) {
      db.getUserProfileById.mockResolvedValue(row);
      for (const route of [user, reviews, favorites]) {
        const response = await route.GET(request(), context);
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'Unauthorized' });
      }
    }
    expect(db.getUserProfileView).not.toHaveBeenCalled();
    expect(db.getUserPublicReviewPage).not.toHaveBeenCalled();
    expect(db.getFavoriteLibraryPage).not.toHaveBeenCalled();
  });

  it('开放后以游客身份读取资料、评价与公开收藏', async () => {
    denied();
    open();
    db.getUserProfileView.mockResolvedValue({ isSelf: false });
    expect((await user.GET(request(), context)).status).toBe(200);
    expect(db.getUserProfileView).toHaveBeenCalledWith('author', null);
    expect((await reviews.GET(request(), context)).status).toBe(200);
    expect(db.getUserPublicReviewPage).toHaveBeenCalledWith(
      'author',
      null,
      undefined,
    );
    expect((await favorites.GET(request(), context)).status).toBe(200);
    expect(db.getFavoriteLibraryPage).toHaveBeenCalledWith(
      'author',
      expect.objectContaining({ profileScope: 'public' }),
    );
    open({ favorites_public: 0 });
    expect(await (await favorites.GET(request(), context)).json()).toEqual({
      hidden: true,
      libraryVisibility: 0,
    });
  });

  it('关注名单始终要求登录，封禁账号只能读到对游客开放的主页', async () => {
    denied();
    open();
    expect(
      (await followList.GET(request('GET', null, '?type=followers'), context))
        .status,
    ).toBe(401);
    expect(db.getUserFollowPage).not.toHaveBeenCalled();
    denied(403);
    db.getUserProfileView.mockResolvedValue({ isSelf: false });
    expect((await user.GET(request(), context)).status).toBe(200);
    expect(db.getUserProfileView).toHaveBeenCalledWith('author', null);
    open({ guest_visible: false });
    expect((await user.GET(request(), context)).status).toBe(403);
  });

  it('首屏预取只对开放的主页返回资料', async () => {
    const { cookies } = require('next/headers');
    const { getServerAuthSession } = require('@/lib/auth-session.server');
    const { getInitialProfileView } = require('@/lib/user-profile.server');
    cookies.mockResolvedValue({ get: () => undefined });
    getServerAuthSession.mockResolvedValue({ status: 'guest' });
    db.getUserProfileView.mockResolvedValue({ isSelf: false });
    expect(await getInitialProfileView(target.profileId)).toBeNull();
    open();
    expect(await getInitialProfileView(target.profileId)).toEqual({
      profile: { isSelf: false },
      viewerId: null,
    });
    expect(db.getUserProfileView).toHaveBeenCalledWith('author', null);
  });
});
