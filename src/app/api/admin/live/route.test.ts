/** @jest-environment node */
import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { MAX_BATCH_LIVE_SOURCES } from '@/features/admin/lib/live-limits';
import {
  deleteCachedLiveChannels,
  refreshLiveChannels,
} from '@/features/live/lib/live';
import { requireAdmin } from '@/lib/api-auth';
import { configConflictResponse } from '@/lib/api-config-error';
import { getConfig, invalidateConfigCache, saveConfig } from '@/lib/config';
import { removeConfigFileEntries } from '@/lib/config-file-json';
import { db } from '@/lib/db';
import type { AdminConfig } from '@/types/admin';

jest.mock('@/lib/api-auth', () => ({
  requireAdmin: jest.fn(),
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
jest.mock('@/lib/config-file-json', () => {
  const actual = jest.requireActual('@/lib/config-file-json');
  return {
    buildConfigFileFromAdminConfig: jest.fn(
      actual.buildConfigFileFromAdminConfig,
    ),
    removeConfigFileEntries: jest.fn(actual.removeConfigFileEntries),
  };
});
jest.mock('@/lib/db', () => ({
  db: { getConfigSubscription: jest.fn() },
}));
jest.mock('@/features/live/lib/live', () => ({
  deleteCachedLiveChannels: jest.fn(),
  refreshLiveChannels: jest.fn(),
}));
jest.mock('@/lib/proxy-diagnostics', () => ({
  getUpstreamFailureStatus: jest.fn(),
}));
jest.mock('@/lib/url-guard', () => ({
  validateProxyUrlForRequest: jest.fn(),
}));
installWebPolyfills();

const actions = ['batch_enable', 'batch_disable', 'batch_delete'] as const;
let config: AdminConfig;
let subscription: Awaited<ReturnType<typeof db.getConfigSubscription>>;

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requireAdmin).mockResolvedValue({
    username: 'admin',
    role: 'admin',
    isOwner: false,
    isAdmin: true,
  });
  config = {
    SourceConfig: [],
    CustomCategories: [],
    LiveConfig: ['first', 'second', 'keep'].map((key) => ({
      key,
      name: key,
      url: `https://example.com/${key}.m3u`,
      from: key === 'first' ? 'config' : 'custom',
      disabled: key === 'first',
    })),
  } as unknown as AdminConfig;
  subscription = {
    ConfigFile: JSON.stringify({
      lives: Object.fromEntries(
        config.LiveConfig!.map((live) => [
          live.key,
          { name: live.name, url: live.url },
        ]),
      ),
      cache_time: 7200,
    }),
  } as typeof subscription;
  jest.mocked(getConfig).mockResolvedValue(config);
  jest.mocked(db.getConfigSubscription).mockResolvedValue(subscription);
  jest.mocked(saveConfig).mockResolvedValue(config);
});

async function post(action: string, keys?: unknown) {
  const { POST } = require('./route');
  return POST({ json: async () => ({ action, keys }) } as NextRequest);
}

it.each(['batch_enable', 'batch_disable'])(
  '%s 更新选中源，规范化并去重 key，跳过已移除源',
  async (action) => {
    const response = await post(action, [
      ' first ',
      'second',
      'first',
      'removed',
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(config.LiveConfig?.map(({ disabled }) => disabled)).toEqual([
      action === 'batch_disable',
      action === 'batch_disable',
      false,
    ]);
    expect(saveConfig).toHaveBeenCalledTimes(1);
    const [savedConfig, options] = jest.mocked(saveConfig).mock.calls[0];
    expect(savedConfig).toBe(config);
    expect(options?.subscription?.expected).toBe(subscription);
    expect(
      JSON.parse(options!.subscription!.next.ConfigFile).lives.first.disabled,
    ).toBe(action === 'batch_disable');
    expect(
      jest.mocked(invalidateConfigCache).mock.invocationCallOrder[0],
    ).toBeLessThan(jest.mocked(getConfig).mock.invocationCallOrder[0]);
    expect(deleteCachedLiveChannels).not.toHaveBeenCalled();
    expect(refreshLiveChannels).not.toHaveBeenCalled();
  },
);

it('批量删除实际存在的源，逐项清理缓存并移除配置文件条目', async () => {
  const response = await post('batch_delete', [
    ' first ',
    'second',
    'first',
    'removed',
  ]);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(config.LiveConfig?.map(({ key }) => key)).toEqual(['keep']);
  expect(jest.mocked(deleteCachedLiveChannels).mock.calls).toEqual([
    ['first'],
    ['second'],
  ]);
  expect(removeConfigFileEntries).toHaveBeenCalledWith(
    subscription.ConfigFile,
    'lives',
    ['first', 'second'],
  );
  expect(saveConfig).toHaveBeenCalledTimes(1);
  const [savedConfig, options] = jest.mocked(saveConfig).mock.calls[0];
  expect(savedConfig).toBe(config);
  expect(options?.subscription?.expected).toBe(subscription);
  const savedFile = JSON.parse(options!.subscription!.next.ConfigFile);
  expect(Object.keys(savedFile.lives)).toEqual(['keep']);
  expect(savedFile.cache_time).toBe(7200);
  expect(options?.liveCounts).toEqual({});
  expect(refreshLiveChannels).not.toHaveBeenCalled();
});

describe.each(actions)('%s 参数边界', (action) => {
  it.each([
    undefined,
    null,
    'first',
    {},
    [],
    [''],
    [' \t '],
    [123],
    [null],
    ['first', {}],
    ['first', 'x'.repeat(256)],
    Array(MAX_BATCH_LIVE_SOURCES + 1).fill('first'),
  ])('拒绝非法 keys：%j', async (keys) => {
    const before = JSON.stringify(config);
    const response = await post(action, keys);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: expect.stringMatching(/直播源/),
    });
    expect(JSON.stringify(config)).toBe(before);
    expect(saveConfig).not.toHaveBeenCalled();
    expect(deleteCachedLiveChannels).not.toHaveBeenCalled();
    expect(removeConfigFileEntries).not.toHaveBeenCalled();
  });

  it('接受 500 项和长度 255 的 key，全部已移除时仍成功', async () => {
    const before = JSON.stringify(config);
    const keys = Array.from(
      { length: MAX_BATCH_LIVE_SOURCES },
      (_, i) => `removed-${i}`,
    );
    keys[0] = 'x'.repeat(255);
    const response = await post(action, keys);
    expect(response.status).toBe(200);
    expect(JSON.stringify(config)).toBe(before);
    expect(saveConfig).toHaveBeenCalledTimes(1);
    expect(deleteCachedLiveChannels).not.toHaveBeenCalled();
  });

  it.each([401, 403])('透传 Guard 的 %i 拒绝且不读写配置', async (status) => {
    const { NextResponse } = require('next/server');
    const rejected = NextResponse.json(
      { error: status === 401 ? '请先登录' : '权限不足' },
      { status },
    );
    jest.mocked(requireAdmin).mockResolvedValue({ response: rejected });
    const response = await post(action, ['first']);
    expect(response).toBe(rejected);
    expect(requireAdmin).toHaveBeenCalledTimes(1);
    expect(invalidateConfigCache).not.toHaveBeenCalled();
    expect(getConfig).not.toHaveBeenCalled();
    expect(db.getConfigSubscription).not.toHaveBeenCalled();
    expect(saveConfig).not.toHaveBeenCalled();
    expect(deleteCachedLiveChannels).not.toHaveBeenCalled();
  });
});

it('批量操作沿用现有配置冲突响应', async () => {
  const { NextResponse } = require('next/server');
  const error = new Error('conflict');
  const conflict = NextResponse.json(
    { error: '配置已更新，请刷新后重试' },
    { status: 409 },
  );
  jest.mocked(saveConfig).mockRejectedValueOnce(error);
  jest.mocked(configConflictResponse).mockReturnValueOnce(conflict);
  expect(await post('batch_disable', ['first'])).toBe(conflict);
  expect(configConflictResponse).toHaveBeenCalledWith(error);
});
