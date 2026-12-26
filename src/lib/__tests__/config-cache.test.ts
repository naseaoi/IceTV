/** @jest-environment node */

import { getChannelItems } from '@/components/channel-nav';
import { DEFAULT_RUNTIME_CONFIG } from '@/lib/runtime-config';
import { DEFAULT_RUNTIME_PARAMS } from '@/lib/runtime-params';
import { filterPublicCustomCategories } from '@/lib/source-category';
import { AdminConfig } from '@/types/admin';

const baseConfig: AdminConfig = {
  ConfigSubscribtion: { URL: '', AutoUpdate: false, LastCheck: '' },
  ConfigFile: '',
  SiteConfig: {
    SiteName: 'IceTV',
    SiteIcon: '',
    Announcement: '',
    FooterText: '',
    EnableLiveEntry: false,
    LiveAccess: 'all',
    DefaultAggregateSearch: true,
    EnableOptimization: true,
    AutoSwitchSource: false,
    UpstreamProxyPoolSegments: false,
    EnableDanmaku: false,
    EnableUserDanmaku: false,
    EnableSourceBrowse: true,
    SeasonSkinMode: 'auto',
    EnableWatchParty: false,
    EnableDownload: false,
    EnableProxyDownload: false,
    ...DEFAULT_RUNTIME_PARAMS,
    SourceCoverProxyMode: 'auto',
    SearchDownstreamMaxPage: 5,
    SiteInterfaceCacheTime: 300,
    DoubanProxyType: 'direct',
    DoubanImageProxyType: 'direct',
    DisableYellowFilter: false,
    FluidSearch: true,
  },
  UserConfig: {
    Users: [{ username: 'owner-1', role: 'owner', banned: false }],
    OpenRegister: false,
    RequireInviteCode: false,
    InviteCodes: [],
    Tags: [],
  },
  SourceConfig: [],
  CustomCategories: [],
  LiveConfig: [],
};

type LoadConfigOptions = {
  adminConfig?: AdminConfig;
  getAdminConfig?: jest.Mock;
  compareAndSetAdminConfig?: jest.Mock;
  userNames?: string[];
  userAccess?: Record<string, { role: 'user' | 'admin' }>;
};

async function loadConfigModule(
  saveAdminConfig: jest.Mock,
  options: LoadConfigOptions = {},
) {
  jest.resetModules();
  const adminConfig = options.adminConfig || cloneBaseConfig();
  const getAdminConfig =
    options.getAdminConfig || jest.fn().mockResolvedValue(adminConfig);
  const userNames = options.userNames || [];

  jest.doMock('@/lib/db', () => ({
    db: {
      getAdminConfig,
      getConfigSubscription: jest.fn().mockResolvedValue({
        ConfigFile: '',
        ConfigSubscribtion: { URL: '', AutoUpdate: false, LastCheck: '' },
      }),
      getAllUsers: jest.fn().mockResolvedValue(userNames),
      getUserAccess: jest.fn(async (username: string) =>
        options.userAccess?.[username]
          ? { username, ...options.userAccess[username] }
          : null,
      ),
      saveAdminConfig,
      compareAndSetAdminConfig:
        options.compareAndSetAdminConfig ||
        (async (_expected: unknown, next: AdminConfig) => {
          await saveAdminConfig(next);
          return true;
        }),
    },
  }));
  jest.doMock('@/lib/env.server', () => ({
    getOwnerUsername: () => 'owner-1',
  }));
  return require('../config') as typeof import('../config.js');
}

function cloneBaseConfig(): AdminConfig {
  return JSON.parse(JSON.stringify(baseConfig)) as AdminConfig;
}

function createDeferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('config cache persistence', () => {
  const originalConfigCacheTtl = process.env.CONFIG_CACHE_TTL_MS;

  it('非法模式回退自动，复用同一配置快照时按请求时间切换皮肤', async () => {
    const { configSelfCheck, getPublicConfig } = await loadConfigModule(
      jest.fn(),
    );
    const config = cloneBaseConfig();
    Object.assign(config.SiteConfig, { SeasonSkinMode: 'invalid' });
    const checked = configSelfCheck(config);
    expect(checked.SiteConfig.SeasonSkinMode).toBe('auto');
    const start = Date.parse('2027-01-29T16:00:00Z');
    const now = jest.spyOn(Date, 'now').mockReturnValue(start - 1);
    expect((await getPublicConfig(checked)).SeasonSkin).toBeNull();
    now.mockReturnValue(start);
    expect((await getPublicConfig(checked)).SeasonSkin).toBe('spring');
  });

  afterEach(() => {
    if (originalConfigCacheTtl === undefined) {
      delete process.env.CONFIG_CACHE_TTL_MS;
    } else {
      process.env.CONFIG_CACHE_TTL_MS = originalConfigCacheTtl;
    }
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('旧配置默认保留两个注册通道并将无效凭证规范为空串', async () => {
    const { configSelfCheck } = await loadConfigModule(jest.fn());
    const config = cloneBaseConfig();
    expect(configSelfCheck(config).UserConfig.RegisterChannels).toEqual({
      Password: true,
      LinuxDo: true,
    });
    expect(config.UserConfig.LinuxDo).toEqual({
      Enabled: false,
      MinTrustLevel: 1,
      ClientId: '',
      ClientSecret: '',
      RedirectUri: '',
    });
    Object.assign(config.UserConfig, {
      RegisterChannels: { Password: false, LinuxDo: 'invalid' },
      LinuxDo: {
        Enabled: true,
        MinTrustLevel: 2,
        ClientId: 42,
        ClientSecret: null,
        RedirectUri: [],
      },
    });
    configSelfCheck(config);
    expect(config.UserConfig.RegisterChannels).toEqual({
      Password: false,
      LinuxDo: true,
    });
    expect(config.UserConfig.LinuxDo).toMatchObject({
      ClientId: '',
      ClientSecret: '',
      RedirectUri: '',
    });
    Object.assign(config.UserConfig.LinuxDo!, {
      ClientId: ' client ',
      ClientSecret: ' secret ',
      RedirectUri: ' https://example.com/api/auth/linuxdo/callback ',
    });
    configSelfCheck(config);
    expect(config.UserConfig.LinuxDo).toMatchObject({
      ClientId: 'client',
      ClientSecret: 'secret',
      RedirectUri: 'https://example.com/api/auth/linuxdo/callback',
    });
  });

  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ])(
    '公共配置只暴露密码注册可用状态 %s/%s',
    async (OpenRegister, Password, expected) => {
      const config = cloneBaseConfig();
      config.UserConfig.OpenRegister = OpenRegister;
      config.UserConfig.RegisterChannels = { Password, LinuxDo: true };
      config.UserConfig.LinuxDo = {
        Enabled: true,
        MinTrustLevel: 1,
        ClientId: 'client',
        ClientSecret: 'secret',
        RedirectUri: '',
      };
      const { getPublicConfig } = await loadConfigModule(jest.fn(), {
        adminConfig: config,
      });
      const publicConfig = await getPublicConfig();
      expect(publicConfig.PasswordRegister).toBe(expected);
      expect(publicConfig.LinuxDoLogin).toBe(true);
      expect(JSON.stringify(publicConfig)).not.toContain('secret');
    },
  );

  it('公共配置的邀请码要求只看账号通道，旧配置对两个通道都生效', async () => {
    const config = cloneBaseConfig();
    config.UserConfig.RequireInviteCode = true;
    const { configSelfCheck, getPublicConfig } = await loadConfigModule(
      jest.fn(),
    );
    expect(configSelfCheck(config).UserConfig.InviteCodeChannels).toEqual({
      Password: true,
      LinuxDo: true,
    });
    expect((await getPublicConfig(config)).RequireInviteCode).toBe(true);
    config.UserConfig.InviteCodeChannels = { Password: false, LinuxDo: true };
    expect((await getPublicConfig(config)).RequireInviteCode).toBe(false);
  });

  it('discards retired runtime keys when reading and saving legacy config', async () => {
    const legacy = cloneBaseConfig();
    const retired = {
      CoverImageCacheSize: 'invalid',
      PlaybackHistoryPageSize: 2,
      SearchHistoryLimit: 100,
      ContinueWatchingLimit: 30,
    };
    Object.assign(legacy.SiteConfig, retired);
    const persist = jest.fn();
    const { getConfig, saveConfig, getPublicConfig } = await loadConfigModule(
      persist,
      { adminConfig: legacy },
    );
    const config = await getConfig();
    const publicConfig = await getPublicConfig();
    for (const key of Object.keys(retired)) {
      expect(config.SiteConfig).not.toHaveProperty(key);
      expect(publicConfig).not.toHaveProperty(key);
    }
    await saveConfig(config);
    const saved = persist.mock.calls.at(-1)?.[0] as AdminConfig;
    for (const key of Object.keys(retired)) {
      expect(saved.SiteConfig).not.toHaveProperty(key);
    }
    expect(saved.SiteConfig.SiteInterfaceCacheTime).toBe(300);
  });

  it('preserves user danmaku through self-check and public config', async () => {
    const config = cloneBaseConfig();
    config.SiteConfig.EnableUserDanmaku = true;
    const { configSelfCheck, getPublicConfig } = await loadConfigModule(
      jest.fn(),
      { adminConfig: config },
    );
    expect(configSelfCheck(config).SiteConfig.EnableUserDanmaku).toBe(true);
    expect((await getPublicConfig()).EnableUserDanmaku).toBe(true);
    const legacy = cloneBaseConfig();
    delete (legacy.SiteConfig as Partial<AdminConfig['SiteConfig']>)
      .EnableUserDanmaku;
    expect(configSelfCheck(legacy).SiteConfig.EnableUserDanmaku).toBe(false);
  });

  it('drops a default user group that no longer exists', async () => {
    const { configSelfCheck } = await loadConfigModule(jest.fn(), {
      adminConfig: cloneBaseConfig(),
    });
    const config = cloneBaseConfig();
    config.UserConfig.Tags = [{ name: 'vip', enabledApis: [] }];
    config.UserConfig.DefaultUserGroup = 'vip';
    expect(configSelfCheck(config).UserConfig.DefaultUserGroup).toBe('vip');
    config.UserConfig.Tags = [];
    expect(configSelfCheck(config).UserConfig.DefaultUserGroup).toBeUndefined();
  });

  it.each(['groups', 'all', undefined, 'invalid'])(
    'normalizes live access %s and keeps only true group grants',
    async (LiveAccess) => {
      const { configSelfCheck } = await loadConfigModule(jest.fn());
      const config = cloneBaseConfig();
      Object.assign(config.SiteConfig, { LiveAccess });
      config.UserConfig.Tags = [
        { name: 'granted', enabledApis: [], allowLive: true },
        { name: 'denied', enabledApis: [], allowLive: false },
        { name: 'default', enabledApis: [] },
      ];
      const checked = configSelfCheck(config);
      expect(checked.SiteConfig.LiveAccess).toBe(
        LiveAccess === 'groups' ? 'groups' : 'all',
      );
      expect(checked.UserConfig.Tags).toEqual([
        { name: 'granted', enabledApis: [], allowLive: true },
        { name: 'denied', enabledApis: [] },
        { name: 'default', enabledApis: [] },
      ]);
    },
  );

  it('returns cloned config objects', async () => {
    const { getConfig } = await loadConfigModule(jest.fn());
    const first = await getConfig();

    first.SiteConfig.SiteName = 'Mutated';

    const second = await getConfig();
    expect(second.SiteConfig.SiteName).toBe('IceTV');
  });

  it('initializes a fresh database with defaults without a parse warning', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const compareAndSetAdminConfig = jest.fn().mockResolvedValue(true);
    const { getConfigForRead } = await loadConfigModule(jest.fn(), {
      getAdminConfig: jest.fn().mockResolvedValue(null),
      compareAndSetAdminConfig,
    });

    const config = await getConfigForRead();
    expect(config).toMatchObject({
      SiteConfig: { EnableLiveEntry: false, SiteInterfaceCacheTime: 7200 },
      SourceConfig: [],
      CustomCategories: [],
      LiveConfig: [],
    });
    expect(compareAndSetAdminConfig).toHaveBeenCalledTimes(1);
    expect(compareAndSetAdminConfig).toHaveBeenCalledWith(null, config);
    expect(await getConfigForRead()).toBe(config);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps existing sources when the stored config file is empty', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const adminConfig = cloneBaseConfig();
    adminConfig.SourceConfig = [
      {
        key: 'one',
        name: 'One',
        api: 'https://example.com/api',
        from: 'config',
      },
    ];
    const { getConfigForRead } = await loadConfigModule(jest.fn(), {
      adminConfig,
    });

    expect((await getConfigForRead()).SourceConfig).toEqual(
      adminConfig.SourceConfig,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['', ' \n\t '])(
    'resets an unconfigured site using defaults (%j)',
    async (ConfigFile) => {
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const persist = jest.fn();
      const { resetConfig } = await loadConfigModule(persist);
      const { db } = require('../db') as typeof import('../db');
      (db.getConfigSubscription as jest.Mock).mockResolvedValue({ ConfigFile });

      await resetConfig();
      expect(persist).toHaveBeenCalledWith(
        expect.objectContaining({ SourceConfig: [], LiveConfig: [] }),
      );
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('rebuilds sources from a nonempty config file when resetting', async () => {
    const persist = jest.fn();
    const { resetConfig } = await loadConfigModule(persist);
    const { db } = require('../db') as typeof import('../db');
    (db.getConfigSubscription as jest.Mock).mockResolvedValue({
      ConfigFile: JSON.stringify({
        api_site: { one: { name: 'One', api: 'https://example.com/api' } },
      }),
    });

    await resetConfig();
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({
        SourceConfig: [expect.objectContaining({ key: 'one', from: 'config' })],
      }),
    );
  });

  it('warns with context when resetting from malformed nonempty config', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const { resetConfig } = await loadConfigModule(jest.fn());
    const { db } = require('../db') as typeof import('../db');
    (db.getConfigSubscription as jest.Mock).mockResolvedValue({
      ConfigFile: '{',
    });

    await resetConfig();
    expect(warn).toHaveBeenCalledWith(
      '解析初始配置文件失败：配置重置使用的 config_subscription.config_file 不是有效 JSON，沿用默认配置',
      { contentLength: 1 },
      expect.any(SyntaxError),
    );
  });

  it('stops retrying persistence after repeated compare-and-set conflicts', async () => {
    const compareAndSetAdminConfig = jest.fn().mockResolvedValue(false);
    const { getConfig } = await loadConfigModule(jest.fn(), {
      getAdminConfig: jest.fn().mockResolvedValue(null),
      compareAndSetAdminConfig,
    });

    await expect(getConfig()).resolves.toBeTruthy();
    expect(compareAndSetAdminConfig).toHaveBeenCalledTimes(3);
  });

  it('keeps cached config unchanged when save fails', async () => {
    const saveAdminConfig = jest
      .fn()
      .mockRejectedValue(new Error('write failed'));
    const { getConfig, saveConfig } = await loadConfigModule(saveAdminConfig);
    const current = await getConfig();

    await expect(
      saveConfig({
        ...current,
        SiteConfig: { ...current.SiteConfig, SiteName: 'Next' },
      }),
    ).rejects.toThrow('write failed');

    const after = await getConfig();
    expect(after.SiteConfig.SiteName).toBe('IceTV');
  });

  it('reuses read config until ttl expires', async () => {
    process.env.CONFIG_CACHE_TTL_MS = '10';
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const nextConfig = cloneBaseConfig();
    nextConfig.SiteConfig.SiteName = 'Next';
    const getAdminConfig = jest
      .fn()
      .mockResolvedValueOnce(cloneBaseConfig())
      .mockResolvedValueOnce(nextConfig);
    const { getConfigForRead } = await loadConfigModule(jest.fn(), {
      getAdminConfig,
    });

    const first = await getConfigForRead();
    const second = await getConfigForRead();
    expect(second).toBe(first);
    expect(getAdminConfig).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(11);
    const third = await getConfigForRead();
    expect(third.SiteConfig.SiteName).toBe('Next');
    expect(getAdminConfig).toHaveBeenCalledTimes(2);
  });

  it('collapses concurrent reads into a single database load', async () => {
    const deferred = createDeferred<AdminConfig>();
    const getAdminConfig = jest.fn().mockReturnValue(deferred.promise);
    const { getConfigForRead } = await loadConfigModule(jest.fn(), {
      getAdminConfig,
    });

    const reads = Promise.all([
      getConfigForRead(),
      getConfigForRead(),
      getConfigForRead(),
    ]);
    deferred.resolve(cloneBaseConfig());
    const [first, second, third] = await reads;

    expect(getAdminConfig).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it('keeps saved config when a load is still in flight', async () => {
    const deferred = createDeferred<AdminConfig>();
    let call = 0;
    const getAdminConfig = jest.fn().mockImplementation(() => {
      call += 1;
      return call === 1 ? deferred.promise : Promise.resolve(cloneBaseConfig());
    });
    const { getConfigForRead, saveConfig } = await loadConfigModule(jest.fn(), {
      getAdminConfig,
    });

    const pendingRead = getConfigForRead();
    const saved = cloneBaseConfig();
    saved.SiteConfig.SiteName = 'Saved';
    await saveConfig(saved);

    deferred.resolve(cloneBaseConfig());
    await pendingRead;

    const after = await getConfigForRead();
    expect(after.SiteConfig.SiteName).toBe('Saved');
  });

  it('reflects a saved site name in the public config immediately', async () => {
    const { getConfig, saveConfig, getPublicConfig } = await loadConfigModule(
      jest.fn(),
    );
    const current = await getConfig();
    expect((await getPublicConfig()).SiteName).toBe('IceTV');

    await saveConfig({
      ...current,
      SiteConfig: { ...current.SiteConfig, SiteName: 'Next' },
    });

    expect((await getPublicConfig()).SiteName).toBe('Next');
  });

  it('reflects a saved custom category in the public config immediately', async () => {
    const { getConfig, saveConfig, getPublicConfig } = await loadConfigModule(
      jest.fn(),
    );
    const current = await getConfig();
    expect((await getPublicConfig()).CustomCategories).toHaveLength(0);

    await saveConfig({
      ...current,
      CustomCategories: [
        {
          name: '新分类',
          type: 'movie',
          query: 'fresh',
          from: 'custom',
          disabled: false,
        },
      ],
    });

    const publicConfig = await getPublicConfig();
    expect(publicConfig.CustomCategories).toEqual([
      { name: '新分类', type: 'movie', query: 'fresh', channel: false },
    ]);
  });

  it('returns detached api site entries from read cache', async () => {
    const adminConfig = cloneBaseConfig();
    adminConfig.SourceConfig = [
      {
        key: 'source-1',
        name: 'Source 1',
        api: 'https://example.com/api.php',
        disabled: false,
        from: 'custom',
      },
    ];
    const { getAvailableApiSites } = await loadConfigModule(jest.fn(), {
      adminConfig,
    });

    const first = await getAvailableApiSites();
    first[0].name = 'Mutated';
    const second = await getAvailableApiSites();

    expect(second[0].name).toBe('Source 1');
  });

  it.each([false, true])(
    'adult sources follow the site switch for every role (%s)',
    async (allowed) => {
      const config = cloneBaseConfig();
      config.SiteConfig.DisableYellowFilter = allowed;
      config.SourceConfig = [
        { key: 'open', name: 'Open', api: 'https://a.example', from: 'custom' },
        {
          key: 'adult',
          name: 'Adult',
          api: 'https://b.example',
          from: 'config',
          nsfw: true,
        },
        {
          key: 'disabled',
          name: 'Disabled',
          api: 'https://c.example',
          from: 'custom',
          nsfw: true,
          disabled: true,
        },
      ];
      const { getAvailableApiSites } = await loadConfigModule(jest.fn(), {
        adminConfig: config,
        userAccess: { alice: { role: 'user' }, bob: { role: 'admin' } },
      });
      for (const user of [undefined, 'alice', 'bob', 'owner-1']) {
        expect(
          (await getAvailableApiSites(user)).map((site) => site.key),
        ).toEqual(allowed ? ['open', 'adult'] : ['open']);
      }
    },
  );

  it.each(['local-first', 'file-first'] as const)(
    '%s merges states and preserves custom slots in all three sections',
    async (mode) => {
      const { refineConfig } = await loadConfigModule(jest.fn());
      const config = cloneBaseConfig();
      const keys = ['local0', 'a', 'local1', 'b', 'local2'];
      config.SourceConfig = keys.map((key) => ({
        key,
        name: key,
        api: 'https://old.example',
        from: 'config',
        ...(key === 'a'
          ? {
              disabled: true,
              adminOnly: true,
              browseDisabled: true,
              proxyMode: 'server' as const,
              nsfw: true,
            }
          : {}),
      }));
      config.LiveConfig = keys.map((key) => ({
        key,
        name: key,
        url: 'https://old.example/live',
        from: 'config',
        ...(key === 'a' ? { disabled: true } : {}),
      }));
      config.CustomCategories = keys.map((key) => ({
        name: key,
        query: key,
        type: 'tv',
        from: 'config',
        ...(key === 'a' ? { disabled: true } : {}),
      }));
      const fileKeys = ['new1', 'b', 'new2', 'a'];
      const file = JSON.stringify({
        api_site: Object.fromEntries(
          fileKeys.map((key) => [
            key,
            {
              name: `updated ${key}`,
              api: 'https://new.example',
              ...(key === 'new2'
                ? {}
                : {
                    disabled: key !== 'a',
                    admin_only: key !== 'a',
                    browse_disabled: key !== 'a',
                    proxy_mode: 'browser',
                    nsfw: false,
                  }),
            },
          ]),
        ),
        lives: Object.fromEntries(
          fileKeys.map((key) => [
            key,
            {
              name: `updated ${key}`,
              url: 'https://new.example/live',
              ...(key === 'new2' ? {} : { disabled: key !== 'a' }),
            },
          ]),
        ),
        custom_category: fileKeys.map((key) => ({
          name: `updated ${key}`,
          query: key,
          type: 'tv',
          ...(key === 'new2' ? {} : { disabled: key !== 'a' }),
        })),
      });
      expect(refineConfig(config, file, { mode })).toBe(config);
      const expected =
        mode === 'file-first'
          ? ['local0', 'new1', 'local1', 'b', 'local2', 'new2', 'a']
          : [...keys, 'new1', 'new2'];
      expect(config.SourceConfig.map((s) => s.key)).toEqual(expected);
      expect(config.LiveConfig.map((s) => s.key)).toEqual(expected);
      expect(config.CustomCategories.map((c) => c.query)).toEqual(expected);
      const source = (key: string) =>
        config.SourceConfig.find((s) => s.key === key)!;
      expect(source('a')).toMatchObject({
        name: 'updated a',
        api: 'https://new.example',
        nsfw: true,
        disabled: mode !== 'file-first',
        adminOnly: mode !== 'file-first',
        browseDisabled: mode !== 'file-first',
        proxyMode: mode === 'file-first' ? 'browser' : 'server',
      });
      expect(source('b').disabled).toBe(
        mode === 'file-first' ? true : undefined,
      );
      expect(source('b').adminOnly).toBe(
        mode === 'file-first' ? true : undefined,
      );
      expect(source('b').proxyMode).toBe(
        mode === 'file-first' ? 'browser' : undefined,
      );
      expect(source('new1')).toMatchObject({
        disabled: true,
        adminOnly: true,
        browseDisabled: true,
        proxyMode: 'browser',
      });
      expect(source('new2')).toMatchObject({
        disabled: false,
        adminOnly: false,
        browseDisabled: false,
        proxyMode: 'auto',
      });
      for (const entries of [
        config.SourceConfig,
        config.LiveConfig,
        config.CustomCategories,
      ]) {
        for (const entry of entries) {
          const key = 'key' in entry ? entry.key : entry.query;
          expect(entry.from).toBe(
            key.startsWith('local') ? 'custom' : 'config',
          );
          if (key === 'a') expect(entry.disabled).toBe(mode !== 'file-first');
          if (key === 'b')
            expect(entry.disabled).toBe(
              mode === 'file-first' ? true : undefined,
            );
          if (key === 'new1') expect(entry.disabled).toBe(true);
          if (key === 'new2') expect(entry.disabled).toBe(false);
        }
      }
      const before = JSON.parse(JSON.stringify(config));
      refineConfig(
        config,
        JSON.stringify({
          api_site: { a: { name: 'a', api: 'https://new.example' } },
          lives: { a: { name: 'a', url: 'https://new.example/live' } },
          custom_category: [{ name: 'a', query: 'a', type: 'tv' }],
        }),
        { mode },
      );
      expect(source('a').disabled).toBe(
        before.SourceConfig.find((s: { key: string }) => s.key === 'a')
          .disabled,
      );
      expect(source('a').proxyMode).toBe(
        before.SourceConfig.find((s: { key: string }) => s.key === 'a')
          .proxyMode,
      );
      expect(source('a').adminOnly).toBe(
        before.SourceConfig.find((s: { key: string }) => s.key === 'a')
          .adminOnly,
      );
      expect(config.LiveConfig.find((s) => s.key === 'a')?.disabled).toBe(
        mode !== 'file-first',
      );
      expect(
        config.CustomCategories.find((c) => c.query === 'a')?.disabled,
      ).toBe(mode !== 'file-first');
    },
  );

  it('matches categories by query and type and restores exported states on reset', async () => {
    const save = jest.fn();
    const { refineConfig, resetConfig } = await loadConfigModule(save);
    const { db } = require('../db') as typeof import('../db');
    const { buildConfigFileFromAdminConfig } = require('../config-file-json');
    const config = cloneBaseConfig();
    config.CustomCategories = [
      { query: 'same', type: 'movie', from: 'custom', disabled: true },
      { query: 'same', type: 'tv', from: 'custom', disabled: false },
    ];
    refineConfig(
      config,
      JSON.stringify({
        api_site: {
          a: {
            name: 'A',
            api: 'https://example.com',
            disabled: true,
            proxy_mode: 'relay',
            admin_only: true,
          },
        },
        lives: {
          l: { name: 'L', url: 'https://example.com/live', disabled: true },
        },
        custom_category: [
          { name: 'TV', query: 'same', type: 'tv', disabled: true },
          { name: 'Movie', query: 'same', type: 'movie', disabled: false },
        ],
      }),
      { mode: 'file-first' },
    );
    expect(config.CustomCategories.map((c) => [c.type, c.disabled])).toEqual([
      ['tv', true],
      ['movie', false],
    ]);
    const exported = buildConfigFileFromAdminConfig(config, '{}');
    const restored = refineConfig(cloneBaseConfig(), exported, {
      mode: 'file-first',
    });
    for (const section of [
      'SourceConfig',
      'LiveConfig',
      'CustomCategories',
    ] as const) {
      expect(restored[section]).toEqual(config[section]);
    }
    (db.getConfigSubscription as jest.Mock).mockResolvedValue({
      ConfigFile: exported,
    });
    await resetConfig();
    for (const section of [
      'SourceConfig',
      'LiveConfig',
      'CustomCategories',
    ] as const) {
      expect(save.mock.calls[0][0][section]).toEqual(config[section]);
    }
  });

  it.each(['local-first', 'file-first'] as const)(
    'validates all states before mutating in %s mode',
    async (mode) => {
      const { refineConfig, ConfigFileValidationError } =
        await loadConfigModule(jest.fn());
      const config = cloneBaseConfig();
      const before = JSON.stringify(config);
      expect(() =>
        refineConfig(
          config,
          JSON.stringify({
            api_site: { good: { name: 'Good', api: 'https://example.com' } },
            lives: { bad: { disabled: '1' } },
          }),
          { mode },
        ),
      ).toThrow(ConfigFileValidationError);
      expect(JSON.stringify(config)).toBe(before);
    },
  );

  it('preserves explicit adult flags across subscription refresh and export', async () => {
    const { refineConfig } = await loadConfigModule(jest.fn());
    const { buildConfigFileFromAdminConfig } = require('../config-file-json');
    const config = cloneBaseConfig();
    config.SourceConfig = [
      {
        key: 'marked',
        name: 'Marked',
        api: 'https://a.example',
        from: 'config',
        nsfw: true,
      },
      {
        key: 'cleared',
        name: 'Cleared',
        api: 'https://b.example',
        from: 'config',
        nsfw: false,
      },
      { key: 'unset', name: 'Unset', api: 'https://c.example', from: 'config' },
    ];
    const file = JSON.stringify({
      api_site: Object.fromEntries(
        ['marked', 'cleared', 'unset', 'new'].map((key) => [
          key,
          { name: key, api: 'https://new.example', nsfw: key !== 'marked' },
        ]),
      ),
    });
    refineConfig(config, file);
    expect(config.SourceConfig.map((source) => source.nsfw)).toEqual([
      true,
      false,
      true,
      true,
    ]);
    const exported = buildConfigFileFromAdminConfig(config, file);
    const imported = refineConfig(cloneBaseConfig(), exported);
    expect(imported.SourceConfig.map((source) => source.nsfw)).toEqual([
      true,
      false,
      true,
      true,
    ]);
    refineConfig(
      config,
      JSON.stringify({
        api_site: { marked: { name: 'Changed', api: 'https://new.example' } },
      }),
    );
    expect(config.SourceConfig[0].nsfw).toBe(true);
    expect(() =>
      refineConfig(
        config,
        JSON.stringify({ api_site: { marked: { nsfw: 'false' } } }),
      ),
    ).toThrow('nsfw');
  });

  it('hides admin-only sources from regular users', async () => {
    const adminConfig = cloneBaseConfig();
    adminConfig.SourceConfig = [
      { key: 'open', name: 'Open', api: 'https://a.example', from: 'custom' },
      {
        key: 'relay',
        name: 'Relay',
        api: 'https://b.example',
        from: 'custom',
        adminOnly: true,
      },
    ];
    const { getAvailableApiSites } = await loadConfigModule(jest.fn(), {
      adminConfig,
      userAccess: { alice: { role: 'user' }, bob: { role: 'admin' } },
    });
    const keys = async (user?: string | null) =>
      (await getAvailableApiSites(user)).map((site) => site.key);

    await expect(keys(null)).resolves.toEqual(['open']);
    const { db } = require('../db') as typeof import('../db');
    expect(db.getUserAccess).not.toHaveBeenCalled();
    await expect(keys('alice')).resolves.toEqual(['open']);
    await expect(keys('guest-without-record')).resolves.toEqual(['open']);
    await expect(keys('bob')).resolves.toEqual(['open', 'relay']);
    await expect(keys('owner-1')).resolves.toEqual(['open', 'relay']);
    await expect(keys()).resolves.toEqual(['open', 'relay']);
  });

  it.each([null, 'alice', 'bob', 'owner-1'])(
    '分类及频道按真实源权限过滤：%s',
    async (username) => {
      const config = cloneBaseConfig();
      config.SourceConfig = [
        {
          key: 'open',
          name: '普通源',
          api: 'https://a.example',
          from: 'custom',
        },
        {
          key: 'staff',
          name: '管理源',
          api: 'https://b.example',
          from: 'custom',
          adminOnly: true,
        },
        {
          key: 'staff2',
          name: '管理源二',
          api: 'https://c.example',
          from: 'custom',
          adminOnly: true,
        },
        {
          key: 'disabled',
          name: '停用源',
          api: 'https://d.example',
          from: 'custom',
          disabled: true,
        },
        {
          key: 'adult',
          name: '成人源',
          api: 'https://e.example',
          from: 'custom',
          nsfw: true,
        },
      ];
      config.CustomCategories = [
        { name: '混合频道', query: 'staff:1' },
        { name: '混合频道', query: 'open:1' },
        { name: '管理频道', query: 'staff:2' },
        { name: '管理频道', query: 'staff2:2' },
        { name: '停用频道', query: 'disabled:1' },
        { name: '成人频道', query: 'adult:1' },
      ].map((category) => ({
        ...category,
        type: 'source',
        channel: true,
        from: 'custom',
      }));
      const { getAvailableApiSites, getPublicConfig } = await loadConfigModule(
        jest.fn(),
        {
          adminConfig: config,
          userAccess: { alice: { role: 'user' }, bob: { role: 'admin' } },
        },
      );
      const publicConfig = await getPublicConfig(config);
      const sources = await getAvailableApiSites(username, config);
      const categories = filterPublicCustomCategories(
        publicConfig.CustomCategories,
        new Set(sources.map((source) => source.key)),
        username === null,
      );
      const staff = username === 'bob' || username === 'owner-1';
      expect(categories.map((category) => category.query)).toEqual(
        staff
          ? ['staff:1', 'open:1', 'staff:2', 'staff2:2']
          : [username ? 'open:1' : '混合频道'],
      );
      if (username === null)
        expect(categories[0]).not.toHaveProperty('sourceName');
      const channels = getChannelItems({
        ...DEFAULT_RUNTIME_CONFIG,
        CUSTOM_CATEGORIES: categories,
      });
      expect(channels.some((channel) => channel.label === '管理频道')).toBe(
        staff,
      );
      expect(
        channels.find((channel) => channel.label === '混合频道')?.href,
      ).toContain(
        encodeURIComponent(
          `source:${staff ? 'staff:1' : username ? 'open:1' : '混合频道'}`,
        ),
      );
    },
  );

  it('复用同账号请求快照并保留个人源优先及空列表语义', async () => {
    const config = cloneBaseConfig();
    config.SourceConfig = [
      { key: 'open', name: 'Open', api: 'https://a.example', from: 'custom' },
      { key: 'group', name: 'Group', api: 'https://b.example', from: 'custom' },
      {
        key: 'staff',
        name: 'Staff',
        api: 'https://c.example',
        from: 'custom',
        adminOnly: true,
      },
    ];
    config.UserConfig.Tags = [{ name: 'vip', enabledApis: ['group', 'staff'] }];
    const { getAvailableApiSites } = await loadConfigModule(jest.fn(), {
      adminConfig: config,
    });
    const { db } = require('../db') as typeof import('../db');
    const snapshot = {
      username: 'alice',
      role: 'user' as const,
      tags: ['vip'],
      enabledApis: ['open', 'staff'],
    };
    const keys = async (access: typeof snapshot) =>
      (await getAvailableApiSites('alice', config, access)).map(
        (site) => site.key,
      );
    expect(await keys(snapshot)).toEqual(['open']);
    expect(await keys({ ...snapshot, enabledApis: [] })).toEqual(['group']);
    expect(await keys({ ...snapshot, enabledApis: [], tags: [] })).toEqual([
      'open',
      'group',
    ]);
    expect(db.getUserAccess).not.toHaveBeenCalled();
    await getAvailableApiSites('other', config, snapshot);
    expect(db.getUserAccess).toHaveBeenCalledWith('other');
    await getAvailableApiSites('owner-1', config);
    expect(db.getUserAccess).toHaveBeenCalledWith('owner-1');
  });

  it('uses database users as the source of truth', async () => {
    const adminConfig = cloneBaseConfig();
    adminConfig.UserConfig.Users = [
      { username: 'owner-1', role: 'owner', banned: false },
      {
        username: 'db-user',
        role: 'admin',
        banned: true,
        tags: ['vip'],
      },
      { username: 'stale-user', role: 'user', banned: false },
    ];

    const { getConfig } = await loadConfigModule(jest.fn(), {
      adminConfig,
      userNames: ['db-user', 'new-user'],
    });

    const config = await getConfig();

    expect(config.UserConfig.Users).toBeUndefined();
  });

  it('rejects stale config writes', async () => {
    const saveAdminConfig = jest.fn();
    const changedConfig = cloneBaseConfig();
    changedConfig.SiteConfig.SiteName = 'Changed elsewhere';
    const getAdminConfig = jest
      .fn()
      .mockResolvedValueOnce(cloneBaseConfig())
      .mockResolvedValueOnce(changedConfig);
    const { ConfigConflictError, getConfig, saveConfig } =
      await loadConfigModule(saveAdminConfig, { getAdminConfig });

    const config = await getConfig();
    config.SiteConfig.Announcement = 'local change';
    saveAdminConfig.mockClear();

    await expect(saveConfig(config)).rejects.toThrow(ConfigConflictError);
    expect(saveAdminConfig).not.toHaveBeenCalled();
  });

  it('serves cached config when a later read fails', async () => {
    process.env.CONFIG_CACHE_TTL_MS = '0';
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const realConfig = cloneBaseConfig();
    realConfig.SiteConfig.SiteName = 'Real-Site';
    const getAdminConfig = jest
      .fn()
      .mockResolvedValueOnce(realConfig)
      .mockRejectedValueOnce(new Error('read failed'));
    const { getConfig } = await loadConfigModule(jest.fn(), {
      getAdminConfig,
    });

    const first = await getConfig();
    expect(first.SiteConfig.SiteName).toBe('Real-Site');

    const second = await getConfig();
    expect(second.SiteConfig.SiteName).toBe('Real-Site');
    expect(getAdminConfig).toHaveBeenCalledTimes(2);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      '获取管理员配置失败:',
      expect.any(Error),
    );
  });

  it('throws instead of persisting defaults when the first read fails', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const saveAdminConfig = jest.fn();
    const getAdminConfig = jest
      .fn()
      .mockRejectedValue(new Error('read failed'));
    const { getConfig } = await loadConfigModule(saveAdminConfig, {
      getAdminConfig,
    });

    await expect(getConfig()).rejects.toThrow('read failed');
    expect(saveAdminConfig).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      '获取管理员配置失败:',
      expect.any(Error),
    );
  });

  it('defaults missing fluid search config to enabled', async () => {
    const { configSelfCheck } = await loadConfigModule(jest.fn());
    const config = cloneBaseConfig();
    delete (config.SiteConfig as Partial<typeof config.SiteConfig>).FluidSearch;

    expect(configSelfCheck(config).SiteConfig.FluidSearch).toBe(true);
  });

  it('fills playback fault tolerance defaults for older site config', async () => {
    const { configSelfCheck } = await loadConfigModule(jest.fn());
    const config = cloneBaseConfig();
    const siteConfig = config.SiteConfig as Partial<typeof config.SiteConfig>;
    delete siteConfig.AutoSwitchSource;
    delete siteConfig.VodFragmentTimeoutSeconds;

    const checked = configSelfCheck(config);

    expect(checked.SiteConfig.AutoSwitchSource).toBe(true);
    expect(checked.SiteConfig.VodFragmentTimeoutSeconds).toBe(10);
  });

  it('exposes playback fault tolerance settings in public config', async () => {
    const adminConfig = cloneBaseConfig();
    adminConfig.SiteConfig.AutoSwitchSource = true;
    adminConfig.SiteConfig.VodFragmentTimeoutSeconds = 99;
    const { getPublicConfig } = await loadConfigModule(jest.fn(), {
      adminConfig,
    });

    await expect(getPublicConfig()).resolves.toMatchObject({
      AutoSwitchSource: true,
      VodFragmentTimeoutSeconds: 60,
    });
  });

  it('exposes public-safe proxy defaults in public config', async () => {
    const adminConfig = cloneBaseConfig();
    adminConfig.SiteConfig.DoubanProxyType = 'server';
    adminConfig.SiteConfig.DoubanImageProxyType = 'cmliussss-cdn-ali';
    const { getPublicConfig } = await loadConfigModule(jest.fn(), {
      adminConfig,
    });

    await expect(getPublicConfig()).resolves.toMatchObject({
      DoubanProxyType: 'auto',
      DoubanImageProxyType: 'cmliussss-cdn-ali',
    });
  });

  it('falls back custom proxy defaults in public config', async () => {
    const adminConfig = cloneBaseConfig();
    adminConfig.SiteConfig.DoubanProxyType = 'custom';
    adminConfig.SiteConfig.DoubanImageProxyType = 'custom';
    const { getPublicConfig } = await loadConfigModule(jest.fn(), {
      adminConfig,
    });

    await expect(getPublicConfig()).resolves.toMatchObject({
      DoubanProxyType: 'auto',
      DoubanImageProxyType: 'auto',
    });
  });

  it('normalizes site proxy modes and drops unknown site settings', async () => {
    const { configSelfCheck } = await loadConfigModule(jest.fn());
    const config = cloneBaseConfig();
    Object.assign(config.SiteConfig, {
      DoubanProxyType: 'custom',
      DoubanImageProxyType: 'custom',
      DoubanProxy: 'https://data.example/fetch?url=',
      DoubanImageProxy: 'https://image.example/fetch?url=',
      UnknownSetting: true,
    });

    const checked = configSelfCheck(config);

    expect(checked.SiteConfig).toEqual({
      ...baseConfig.SiteConfig,
      DoubanProxyType: 'auto',
      DoubanImageProxyType: 'auto',
    });
  });

  it('loads legacy site settings through the whitelist and persists only supported fields', async () => {
    const adminConfig = cloneBaseConfig();
    Object.assign(adminConfig.SiteConfig, { UnknownSetting: true });
    const expectedSiteConfig = { ...baseConfig.SiteConfig };
    const compareAndSetAdminConfig = jest.fn().mockResolvedValue(true);
    const { getConfigForRead } = await loadConfigModule(jest.fn(), {
      adminConfig,
      compareAndSetAdminConfig,
    });

    const loaded = await getConfigForRead();

    expect(loaded.SiteConfig).toEqual(expectedSiteConfig);
    expect(compareAndSetAdminConfig).toHaveBeenCalledTimes(1);
    expect(compareAndSetAdminConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        SiteConfig: expect.objectContaining({ UnknownSetting: true }),
      }),
      expect.objectContaining({ SiteConfig: expectedSiteConfig }),
    );
  });

  it('preserves all supported site settings during config self check', async () => {
    const { configSelfCheck } = await loadConfigModule(jest.fn());
    const config = cloneBaseConfig();
    config.SiteConfig.DisableYellowFilter = true;
    const originalSiteConfig = { ...config.SiteConfig };

    expect(configSelfCheck(config).SiteConfig).toEqual(originalSiteConfig);
  });

  it('keeps disabled fluid search config disabled', async () => {
    const { configSelfCheck } = await loadConfigModule(jest.fn());
    const config = cloneBaseConfig();
    config.SiteConfig.FluidSearch = false;

    expect(configSelfCheck(config).SiteConfig.FluidSearch).toBe(false);
  });

  it('drops invalid live source entries during config self check', async () => {
    const { configSelfCheck } = await loadConfigModule(jest.fn());
    const config = cloneBaseConfig();
    config.LiveConfig = [
      {
        key: ' valid ',
        name: ' Live ',
        url: ' https://example.com/live.m3u ',
        ua: ' ',
        epg: null,
        from: 'custom',
      },
      {
        key: null,
        name: 'Broken',
        url: 'https://example.com/broken.m3u',
        from: 'custom',
      },
    ] as unknown as AdminConfig['LiveConfig'];

    expect(configSelfCheck(config).LiveConfig).toEqual([
      {
        key: 'valid',
        name: 'Live',
        url: 'https://example.com/live.m3u',
        ua: undefined,
        epg: undefined,
        from: 'custom',
      },
    ]);
  });
});

describe('source category config', () => {
  it.each(['file-first', 'local-first'] as const)(
    'merges channel in %s mode and round trips source bindings',
    async (mode) => {
      const { refineConfig, configSelfCheck } = await loadConfigModule(
        jest.fn(),
      );
      const { buildConfigFileFromAdminConfig } = require('../config-file-json');
      const config = cloneBaseConfig();
      config.CustomCategories = [
        {
          name: '短剧',
          type: 'source',
          query: 'cms:5',
          channel: true,
          from: 'config',
        },
      ];
      refineConfig(
        config,
        JSON.stringify({
          custom_category: [
            { name: '短剧', type: 'source', query: 'cms:5', channel: false },
            { name: '都市', type: 'source', query: 'cms:501', channel: true },
          ],
        }),
        { mode },
      );
      expect(
        config.CustomCategories.map((category) => category.channel),
      ).toEqual([mode === 'local-first', true]);
      refineConfig(
        config,
        JSON.stringify({
          custom_category: [{ name: '短剧', type: 'source', query: 'cms:5' }],
        }),
        { mode: 'file-first' },
      );
      expect(config.CustomCategories[0].channel).toBe(mode === 'local-first');
      const exported = buildConfigFileFromAdminConfig(config, '{}');
      const restored = refineConfig(cloneBaseConfig(), exported, {
        mode: 'file-first',
      });
      expect(
        restored.CustomCategories.map(({ name, type, query, channel }) => ({
          name,
          type,
          query,
          channel,
        })),
      ).toEqual(
        config.CustomCategories.map(({ name, type, query, channel }) => ({
          name,
          type,
          query,
          channel,
        })),
      );
      restored.CustomCategories.push({
        ...restored.CustomCategories[0],
        channel: true,
      });
      expect(configSelfCheck(restored).CustomCategories).toHaveLength(2);
    },
  );
  it.each([
    { channel: 'true' },
    { type: 'other' },
    { type: 'source', query: 'cms:0' },
  ])('validates category fields before mutation', async (invalid) => {
    const { refineConfig, ConfigFileValidationError } = await loadConfigModule(
      jest.fn(),
    );
    const config = cloneBaseConfig();
    const before = JSON.stringify(config);
    expect(() =>
      refineConfig(
        config,
        JSON.stringify({
          custom_category: [{ type: 'source', query: 'cms:5', ...invalid }],
        }),
        { mode: 'file-first' },
      ),
    ).toThrow(ConfigFileValidationError);
    expect(JSON.stringify(config)).toBe(before);
  });
  it.each(['', '   '])(
    'omits empty source display names (%j)',
    async (name) => {
      const config = cloneBaseConfig();
      config.SourceConfig = [
        {
          key: 'cms:main',
          name,
          api: 'https://example.com',
          from: 'custom',
        },
      ];
      config.CustomCategories = [
        {
          name: '短剧',
          type: 'source',
          query: 'cms:main:5',
          channel: true,
          from: 'custom',
        },
      ];
      const { getPublicConfig } = await loadConfigModule(jest.fn(), {
        adminConfig: config,
      });
      expect((await getPublicConfig()).CustomCategories).toEqual([
        { name: '短剧', type: 'source', query: 'cms:main:5', channel: true },
      ]);
    },
  );

  it.each([false, true])(
    'filters disabled, missing and adult source bindings, adult allowed=%s',
    async (allowed) => {
      const config = cloneBaseConfig();
      config.SiteConfig.DisableYellowFilter = allowed;
      config.SourceConfig = ['open', 'adult', 'disabled'].map((key) => ({
        key,
        name: key,
        api: 'https://example.com',
        from: 'custom',
        nsfw: key === 'adult',
        disabled: key === 'disabled',
      }));
      config.CustomCategories = ['open', 'adult', 'disabled', 'missing'].map(
        (key) => ({
          type: 'source',
          query: `${key}:5`,
          name: key,
          channel: true,
          from: 'custom',
        }),
      );
      config.CustomCategories.push({
        type: 'movie',
        query: '热门',
        name: '热门',
        from: 'custom',
      });
      const { getPublicConfig } = await loadConfigModule(jest.fn(), {
        adminConfig: config,
      });
      expect((await getPublicConfig()).CustomCategories).toEqual([
        {
          name: 'open',
          type: 'source',
          query: 'open:5',
          channel: true,
          sourceName: 'open',
        },
        ...(allowed
          ? [
              {
                name: 'adult',
                type: 'source',
                query: 'adult:5',
                channel: true,
                sourceName: 'adult',
              },
            ]
          : []),
        { name: '热门', type: 'movie', query: '热门', channel: false },
      ]);
    },
  );
});

describe('TMDB 配置存储边界', () => {
  it('只保存密钥，剥离仅后台响应来源，公开配置保持无密钥', async () => {
    const config = cloneBaseConfig();
    config.SiteConfig.TmdbApiKey = ' stored-tmdb-key ';
    config.SiteConfig.TmdbKeySource = 'admin';
    const { configSelfCheck, getPublicConfig } = await loadConfigModule(
      jest.fn(),
    );
    const checked = configSelfCheck(config);
    expect(checked.SiteConfig.TmdbApiKey).toBe('stored-tmdb-key');
    expect(checked.SiteConfig).not.toHaveProperty('TmdbKeySource');
    const publicConfig = await getPublicConfig(checked);
    expect(publicConfig).not.toHaveProperty('TmdbApiKey');
    expect(publicConfig).not.toHaveProperty('TmdbKeySource');
    expect(JSON.stringify(publicConfig)).not.toContain('stored-tmdb-key');
  });
});

it('旧配置或错误类型的下载开关默认关闭，源站默认允许分类浏览', async () => {
  const { configSelfCheck } = await loadConfigModule(jest.fn());
  const config = cloneBaseConfig();
  Object.assign(config.SiteConfig, {
    EnableWatchParty: 'true',
    EnableDownload: 'true',
    EnableProxyDownload: undefined,
    EnableSourceBrowse: undefined,
    SeasonSkinMode: undefined,
  });
  config.SourceConfig.push({
    key: 'cms',
    name: 'CMS',
    api: 'https://example.com',
    from: 'custom',
    browseDisabled: 'true' as never,
  });
  const checked = configSelfCheck(config);
  expect(checked.SiteConfig).toMatchObject({
    EnableSourceBrowse: true,
    SeasonSkinMode: 'auto',
    EnableWatchParty: false,
    EnableDownload: false,
    EnableProxyDownload: false,
  });
  expect(checked.SourceConfig[0].browseDisabled).toBeUndefined();

  const disabled = cloneBaseConfig();
  disabled.SiteConfig.EnableSourceBrowse = false;
  expect(configSelfCheck(disabled).SiteConfig.EnableSourceBrowse).toBe(false);
});
