/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { getOptionalActiveUser } from '@/lib/api-auth';
import {
  getAvailableApiSites,
  getConfigForRead,
  getConfigFresh,
  getPublicConfig,
} from '@/lib/config';
import { db } from '@/lib/db';

jest.mock('@/lib/db', () => ({ db: { getUserAccess: jest.fn() } }));
jest.mock('@/lib/env.server', () => ({ getOwnerUsername: () => 'owner' }));

jest.mock('@/lib/api-auth', () => ({
  getOptionalActiveUser: jest.fn(),
}));

jest.mock('@/lib/config', () => ({
  getAvailableApiSites: jest.fn(),
  getConfigForRead: jest.fn(),
  getConfigFresh: jest.fn(),
  getPublicConfig: jest.fn(),
}));

jest.mock('@/lib/storage-type', () => ({
  getStorageType: jest.fn(() => 'localdb'),
}));

jest.mock('@/lib/version', () => ({
  CURRENT_UPDATE_BRANCH: 'main',
  CURRENT_VERSION: 'test-version',
}));

installWebPolyfills();

function createRequest(query = '') {
  return {
    nextUrl: new URL(`http://localhost/api/server-config${query}`),
  } as NextRequest;
}

function createPublicConfig() {
  return {
    SiteName: 'IceTV',
    SiteIcon: '',
    Announcement: '',
    PasswordRegister: false,
    EnableLiveEntry: false,
    DefaultAggregateSearch: true,
    EnableOptimization: true,
    AutoSwitchSource: true,
    DoubanProxyType: 'direct',
    DoubanImageProxyType: 'direct',
    CustomCategories: [],
    FluidSearch: true,
    VodPageTimeoutSeconds: 15,
    VodFragmentTimeoutSeconds: 12,
  };
}

function createConfig() {
  return {
    SourceConfig: [],
    SiteConfig: {
      EnableLiveEntry: false,
      LiveAccess: 'all',
      DoubanProxyType: 'custom',
      DoubanImageProxyType: 'custom',
    },
  };
}

describe('server config route', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getAvailableApiSites).mockResolvedValue([]);
    (getOptionalActiveUser as jest.Mock).mockResolvedValue({
      username: 'user-1',
    });
    (getPublicConfig as jest.Mock).mockResolvedValue(createPublicConfig());
    (getConfigForRead as jest.Mock).mockResolvedValue(createConfig());
    (getConfigFresh as jest.Mock).mockResolvedValue(createConfig());
  });

  it.each(['spring', null])(
    '透传公开配置解析的节日皮肤 %s',
    async (SeasonSkin) => {
      (getPublicConfig as jest.Mock).mockResolvedValue({
        ...createPublicConfig(),
        SeasonSkin,
      });
      const { GET } = require('./route');
      const response = await GET(createRequest());
      expect(await response.json()).toHaveProperty('SeasonSkin', SeasonSkin);
    },
  );

  it.each([
    ['admin', '?fresh=1', true],
    ['owner', '?fresh=1', true],
    ['user', '?fresh=1', false],
    ['admin', '', false],
  ])('%s 请求 %s 时是否跳过配置缓存：%s', async (role, query, expectFresh) => {
    (getOptionalActiveUser as jest.Mock).mockResolvedValue({
      username: 'user-1',
      role,
    });
    const { GET } = require('./route');
    await GET(createRequest(query));
    const reader = expectFresh ? getConfigFresh : getConfigForRead;
    const snapshot = await jest.mocked(reader).mock.results[0].value;
    expect(getPublicConfig).toHaveBeenCalledTimes(1);
    expect(jest.mocked(getPublicConfig).mock.calls[0][0]).toBe(snapshot);
    expect(jest.mocked(getAvailableApiSites).mock.calls[0][1]).toBe(snapshot);
    expect(getConfigFresh).toHaveBeenCalledTimes(expectFresh ? 1 : 0);
    expect(getConfigForRead).toHaveBeenCalledTimes(expectFresh ? 0 : 1);
  });

  it.each([
    [null, 'all', true, [], true],
    [null, 'groups', true, [], false],
    ['user-1', 'all', true, [], true],
    ['user-1', 'groups', true, ['live'], true],
    ['user-1', 'groups', true, [], false],
    ['owner', 'groups', true, [], true],
    ['owner', 'groups', false, [], false],
  ])(
    'sets live visibility for %s / %s / %s / %j',
    async (username, LiveAccess, EnableLiveEntry, tags, expected) => {
      (getOptionalActiveUser as jest.Mock).mockResolvedValue(
        username ? { username } : null,
      );
      (getConfigForRead as jest.Mock).mockResolvedValue({
        ...createConfig(),
        SiteConfig: {
          ...createConfig().SiteConfig,
          LiveAccess,
          EnableLiveEntry,
        },
        UserConfig: { Tags: [{ name: 'live', allowLive: true }] },
      });
      (db.getUserAccess as jest.Mock).mockResolvedValue({ role: 'user', tags });
      const { GET } = require('./route');
      const response = await GET(createRequest());
      expect(await response.json()).toMatchObject({
        EnableLiveEntry: expected,
      });
      expect(response.headers.get('Vary')).toBe('Cookie');
      expect(response.headers.get('Cache-Control')).toContain(
        username ? 'private' : 'public',
      );
    },
  );

  it('exposes the user danmaku switch', async () => {
    (getPublicConfig as jest.Mock).mockResolvedValue({
      ...createPublicConfig(),
      EnableUserDanmaku: true,
    });
    const { GET } = require('./route');
    expect(await (await GET(createRequest())).json()).toMatchObject({
      EnableUserDanmaku: true,
    });
  });

  it('does not expose custom proxy URLs to authenticated users', async () => {
    const { GET } = require('./route');

    const response = await GET(createRequest());
    const body = await response.json();

    expect(body).toMatchObject({
      DoubanProxyType: 'auto',
      DoubanProxy: '',
      DoubanImageProxyType: 'auto',
      DoubanImageProxy: '',
    });
  });

  it.each([null, { username: 'user-1' }])(
    'omits the server-only filter flag for session %j',
    async (activeUser) => {
      (getOptionalActiveUser as jest.Mock).mockResolvedValue(activeUser);
      (getPublicConfig as jest.Mock).mockResolvedValue({
        ...createPublicConfig(),
        DisableYellowFilter: true,
      });
      const { GET } = require('./route');

      const response = await GET(createRequest());

      expect(await response.json()).not.toHaveProperty('DisableYellowFilter');
    },
  );

  it.each([false, true])(
    'filters source categories for authenticated=%s',
    async (authenticated) => {
      const categories = [
        {
          name: '短剧',
          type: 'source',
          query: 'visible:5',
          channel: true,
          sourceName: '可见源站',
        },
        {
          name: '短剧',
          type: 'source',
          query: 'private:5',
          channel: true,
          sourceName: '受限源站',
        },
        { name: '热门', type: 'movie', query: '热门', channel: false },
        { name: '管理频道', type: 'source', query: 'private:6', channel: true },
        { name: '管理频道', type: 'source', query: 'private:7', channel: true },
      ];
      jest.mocked(getPublicConfig).mockResolvedValue({
        ...createPublicConfig(),
        CustomCategories: categories,
      } as never);
      jest
        .mocked(getOptionalActiveUser)
        .mockResolvedValue(
          authenticated ? ({ username: 'user-1' } as never) : null,
        );
      jest
        .mocked(getAvailableApiSites)
        .mockResolvedValue([
          { key: 'visible', name: '可见', api: 'https://example.com' },
        ]);
      const { GET } = require('./route');
      const body = await (await GET(createRequest())).json();
      expect(body.CustomCategories).toEqual(
        authenticated
          ? [categories[0], categories[2]]
          : [
              { name: '短剧', type: 'source', query: '短剧', channel: true },
              categories[2],
            ],
      );
      expect(getAvailableApiSites).toHaveBeenCalledTimes(1);
      expect(getAvailableApiSites).toHaveBeenCalledWith(
        authenticated ? 'user-1' : null,
        expect.any(Object),
        undefined,
      );
    },
  );

  it.each([false, true])(
    '按登录状态下发源站浏览和下载权限：%s',
    async (authenticated) => {
      jest
        .mocked(getOptionalActiveUser)
        .mockResolvedValue(
          authenticated ? ({ username: 'user-1' } as never) : null,
        );
      const sites = ['b', 'hidden', 'a', 'private'].map((key) => ({
        key,
        name: `源${key}`,
        api: 'https://example.com',
        browseDisabled: key === 'hidden',
      }));
      jest.mocked(getAvailableApiSites).mockResolvedValue(sites.slice(0, 3));
      const config = {
        ...createConfig(),
        SourceConfig: sites,
        SiteConfig: {
          ...createConfig().SiteConfig,
          EnableWatchParty: true,
          EnableDownload: true,
          EnableProxyDownload: true,
        },
      };
      jest.mocked(getConfigForRead).mockResolvedValue(config as never);
      const { GET } = require('./route');
      expect(await (await GET(createRequest())).json()).toMatchObject({
        SourceBrowse: authenticated
          ? [
              { key: 'b', name: '源b' },
              { key: 'a', name: '源a' },
            ]
          : [],
        SourceBrowseAvailable: true,
        EnableWatchParty: authenticated,
        EnableDownload: authenticated,
        EnableProxyDownload: authenticated,
      });
      config.SiteConfig.EnableWatchParty = false;
      config.SiteConfig.EnableDownload = false;
      expect(await (await GET(createRequest())).json()).toMatchObject({
        EnableWatchParty: false,
        EnableDownload: false,
        EnableProxyDownload: false,
      });
      Object.assign(config.SiteConfig, { EnableSourceBrowse: false });
      expect(await (await GET(createRequest())).json()).toMatchObject({
        SourceBrowse: [],
        SourceBrowseAvailable: false,
      });
    },
  );

  it('exposes playback fault tolerance settings', async () => {
    const { GET } = require('./route');

    const response = await GET(createRequest());
    const body = await response.json();

    expect(body).toMatchObject({
      AutoSwitchSource: true,
      VodPageTimeoutSeconds: 15,
      VodFragmentTimeoutSeconds: 12,
    });
  });
});
