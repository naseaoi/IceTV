/** @jest-environment node */
import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { getConfig, invalidateConfigCache, saveConfig } from '@/lib/config';
import { validateTmdbApiKey } from '@/lib/tmdb.server';

jest.mock('@/lib/api-auth', () => ({
  requireAdmin: jest.fn(async () => ({ username: 'owner' })),
  isGuardFailure: (result: object) => 'response' in result,
}));
jest.mock('@/lib/config', () => ({
  getConfig: jest.fn(),
  invalidateConfigCache: jest.fn(),
  saveConfig: jest.fn(),
}));
jest.mock('@/lib/api-config-error', () => ({
  configConflictResponse: jest.fn(() => null),
}));
jest.mock('@/lib/tmdb.server', () => ({ validateTmdbApiKey: jest.fn() }));
jest.mock('@/lib/site-icon-storage.server', () => ({
  commitStagedSiteIcon: jest.fn(),
  hasStagedSiteIcon: jest.fn(),
  removeSiteIcon: jest.fn(),
}));
installWebPolyfills();

const body = {
  SiteName: 'Site',
  SiteIcon: '',
  Announcement: '',
  FooterText: '',
  EnableLiveEntry: false,
  DefaultAggregateSearch: true,
  EnableOptimization: true,
  SearchDownstreamMaxPage: 5,
  SiteInterfaceCacheTime: 300,
  DoubanProxyType: 'auto',
  DoubanImageProxyType: 'auto',
  DisableYellowFilter: false,
  FluidSearch: true,
};
let config: { SiteConfig: { TmdbApiKey: string } };
beforeEach(() => {
  jest.clearAllMocks();
  config = { SiteConfig: { TmdbApiKey: 'old-key' } };
  jest.mocked(getConfig).mockResolvedValue(config as never);
  jest.mocked(validateTmdbApiKey).mockResolvedValue(true);
});
async function post(fields: Record<string, unknown>) {
  const { POST } = require('./route');
  return POST({ json: async () => ({ ...body, ...fields }) } as NextRequest);
}

it.each([{}, { TmdbApiKey: '' }, { TmdbApiKey: '   ' }])(
  '空值或缺省保留现有密钥 %j',
  async (fields) => {
    expect((await post(fields)).status).toBe(200);
    expect(config.SiteConfig.TmdbApiKey).toBe('old-key');
    expect(validateTmdbApiKey).not.toHaveBeenCalled();
  },
);
it('校验并保存 trim 后的密钥，写前失效缓存且保留配置对象身份', async () => {
  expect((await post({ TmdbApiKey: ' new-key ' })).status).toBe(200);
  expect(validateTmdbApiKey).toHaveBeenCalledWith('new-key');
  expect(config.SiteConfig.TmdbApiKey).toBe('new-key');
  expect(saveConfig).toHaveBeenCalledWith(config);
  expect(
    jest.mocked(invalidateConfigCache).mock.invocationCallOrder[0],
  ).toBeLessThan(jest.mocked(getConfig).mock.invocationCallOrder[0]);
});
it('显式清空只清后台密钥', async () => {
  expect((await post({ ClearTmdbApiKey: true })).status).toBe(200);
  expect(config.SiteConfig.TmdbApiKey).toBe('');
  expect(validateTmdbApiKey).not.toHaveBeenCalled();
});
it.each([
  [{ TmdbApiKey: 'new-key', ClearTmdbApiKey: true }, 'TMDB 密钥操作冲突'],
  [{ TmdbApiKey: 'a'.repeat(513) }, 'TMDB 密钥格式错误'],
  [{ TmdbApiKey: 'a b' }, 'TMDB 密钥格式错误'],
  [{ TmdbApiKey: 'a\u0000b' }, 'TMDB 密钥格式错误'],
  [{ SeasonSkinMode: 'spring' }, '节日皮肤设置无效'],
  [{ SeasonSkinMode: null }, '节日皮肤设置无效'],
  [{ EnableSourceBrowse: 'false' }, '参数格式错误'],
  [{ EnableWatchParty: 1 }, '参数格式错误'],
  [{ EnableDownload: 1 }, '参数格式错误'],
  [{ EnableProxyDownload: 'true' }, '参数格式错误'],
  [{ TmdbApiKey: 123 }, '参数格式错误'],
  [{ ClearTmdbApiKey: 'true' }, '参数格式错误'],
])('拒绝非法参数且不写入 %j', async (fields, error) => {
  const response = await post(fields);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error });
  expect(saveConfig).not.toHaveBeenCalled();
  expect(config.SiteConfig.TmdbApiKey).toBe('old-key');
});
it('上游确认无效时保持原值', async () => {
  jest.mocked(validateTmdbApiKey).mockResolvedValue(false);
  const response = await post({ TmdbApiKey: 'invalid' });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'TMDB 密钥无效' });
  expect(saveConfig).not.toHaveBeenCalled();
});

it('保存节日皮肤、源站浏览与下载开关，旧版表单未提交时保留原值', async () => {
  const settings = {
    SeasonSkinMode: 'always',
    EnableSourceBrowse: false,
    EnableWatchParty: true,
    EnableDownload: true,
    EnableProxyDownload: true,
  };
  expect((await post(settings)).status).toBe(200);
  expect(config.SiteConfig).toMatchObject(settings);
  expect((await post({})).status).toBe(200);
  expect(config.SiteConfig).toMatchObject(settings);
});
