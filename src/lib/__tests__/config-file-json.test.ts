import { DEFAULT_SOURCE_PROXY_MODE } from '@/lib/source-proxy-mode';
import type { AdminConfig } from '@/types/admin';

import {
  buildConfigFileFromAdminConfig,
  removeConfigFileEntries,
} from '../config-file-json';

describe('removeConfigFileEntries', () => {
  it('removes video source entries from api_site', () => {
    const configFile = JSON.stringify({
      cache_time: 7200,
      api_site: {
        giri: { name: 'giri资源', api: 'https://ani.girigirilove.com' },
        other: { name: '其它源', api: 'https://example.com' },
      },
      lives: {
        iptv: { name: 'IPTV', url: 'https://example.com/live.m3u' },
      },
    });

    const result = JSON.parse(
      removeConfigFileEntries(configFile, 'api_site', ['giri']),
    );

    expect(result.api_site).toEqual({
      other: { name: '其它源', api: 'https://example.com' },
    });
    expect(result.lives).toEqual({
      iptv: { name: 'IPTV', url: 'https://example.com/live.m3u' },
    });
  });

  it('removes live source entries from lives', () => {
    const configFile = JSON.stringify({
      api_site: {
        giri: { name: 'giri资源', api: 'https://ani.girigirilove.com' },
      },
      lives: {
        iptv: { name: 'IPTV', url: 'https://example.com/live.m3u' },
        other: { name: '其它直播', url: 'https://example.com/other.m3u' },
      },
    });

    const result = JSON.parse(
      removeConfigFileEntries(configFile, 'lives', ['iptv']),
    );

    expect(result.lives).toEqual({
      other: { name: '其它直播', url: 'https://example.com/other.m3u' },
    });
    expect(result.api_site).toEqual({
      giri: { name: 'giri资源', api: 'https://ani.girigirilove.com' },
    });
  });

  it('keeps invalid JSON unchanged', () => {
    const configFile = '{invalid';

    expect(removeConfigFileEntries(configFile, 'api_site', ['giri'])).toBe(
      configFile,
    );
  });
});

describe('buildConfigFileFromAdminConfig', () => {
  it('uses current admin video, live source, and category lists', () => {
    const config: AdminConfig = {
      ConfigSubscribtion: {
        URL: '',
        AutoUpdate: false,
        LastCheck: '',
      },
      ConfigFile: JSON.stringify({
        cache_time: 7200,
        api_site: {
          old: { name: '旧视频源', api: 'https://old.example.com' },
        },
        lives: {
          'yang-1989': {
            name: 'yang-1989',
            url: 'https://old.example.com/live.m3u',
          },
        },
        custom_category: [
          {
            name: '电影',
            type: 'movie',
            query: '电影',
          },
        ],
      }),
      SiteConfig: {
        SiteName: 'IceTV',
        SiteIcon: '',
        Announcement: '',
        FooterText: '',
        EnableLiveEntry: false,
        DefaultAggregateSearch: true,
        EnableOptimization: true,
        AutoSwitchSource: false,
        EnableDanmaku: false,
        EnableUserDanmaku: false,
        EnableSourceBrowse: true,
        EnableWatchParty: false,
        EnableDownload: false,
        EnableProxyDownload: false,
        DanmakuRequestTimeoutSeconds: 12,
        DanmakuEpisodeLimit: 8000,
        SearchDownstreamMaxPage: 5,
        SiteInterfaceCacheTime: 7200,
        VodPageTimeoutSeconds: 15,
        VodFragmentTimeoutSeconds: 10,
        SearchRequestTimeoutSeconds: 8,
        SourceFailureCooldownSeconds: 300,
        LivePrecheckTimeoutSeconds: 15,
        ProxyRequestTimeoutSeconds: 30,
        ImageProxyTimeoutSeconds: 15,
        UpstreamSearchConcurrency: 0,
        DoubanProxyType: 'direct',
        DoubanImageProxyType: 'direct',
        DisableYellowFilter: false,
        FluidSearch: true,
      },
      UserConfig: {
        Users: [],
      },
      SourceConfig: [
        {
          key: 'giri',
          name: 'giri资源',
          api: 'https://ani.girigirilove.com',
          detail: '',
          from: 'custom',
        },
      ],
      CustomCategories: [
        {
          name: '新分类',
          type: 'tv',
          query: '新关键词',
          from: 'custom',
          disabled: true,
        },
      ],
      LiveConfig: [
        {
          key: 'github',
          name: 'github',
          url: 'https://example.com/github.m3u',
          ua: '',
          epg: '',
          from: 'custom',
          channelNumber: 12,
        },
      ],
    };

    const result = JSON.parse(
      buildConfigFileFromAdminConfig(config, config.ConfigFile),
    );

    expect(result.api_site).toEqual({
      giri: {
        name: 'giri资源',
        api: 'https://ani.girigirilove.com',
        disabled: false,
        proxy_mode: DEFAULT_SOURCE_PROXY_MODE,
        admin_only: false,
        browse_disabled: false,
      },
    });
    expect(result.lives).toEqual({
      github: {
        name: 'github',
        url: 'https://example.com/github.m3u',
        disabled: false,
      },
    });
    expect(result.custom_category).toEqual([
      {
        name: '新分类',
        type: 'tv',
        query: '新关键词',
        disabled: true,
        channel: false,
      },
    ]);

    config.SourceConfig[0] = {
      ...config.SourceConfig[0],
      disabled: true,
      proxyMode: 'relay',
      adminOnly: true,
      browseDisabled: true,
      nsfw: false,
    };
    config.LiveConfig![0].disabled = true;
    delete config.CustomCategories[0].disabled;
    const withStates = JSON.parse(buildConfigFileFromAdminConfig(config, '{}'));
    expect(withStates.api_site.giri).toMatchObject({
      disabled: true,
      proxy_mode: 'relay',
      admin_only: true,
      browse_disabled: true,
      nsfw: false,
    });
    expect(withStates.lives.github.disabled).toBe(true);
    expect(withStates.custom_category[0].disabled).toBe(false);
  });
});
