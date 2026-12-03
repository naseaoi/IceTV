/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { requireAdmin } from '@/lib/api-auth';
import {
  ConfigConflictError,
  getConfig,
  invalidateConfigCache,
  saveConfig,
} from '@/lib/config';
import { buildConfigFileFromAdminConfig } from '@/lib/config-file-json';
import { getSpecialSourceAdapter } from '@/lib/downstream-sources/registry.server';

jest.mock('@/lib/api-auth', () => ({
  isGuardFailure: jest.fn((result) => Boolean(result?.response)),
  requireAdmin: jest.fn(),
}));

jest.mock('@/lib/db', () => ({
  db: {
    getConfigSubscription: jest.fn().mockResolvedValue({
      ConfigFile: 'old-config',
      ConfigSubscribtion: { URL: '', AutoUpdate: false, LastCheck: '' },
    }),
  },
}));

jest.mock('@/lib/config', () => ({
  ConfigConflictError: class ConfigConflictError extends Error {},
  getConfig: jest.fn(),
  invalidateConfigCache: jest.fn(),
  saveConfig: jest.fn(),
}));

jest.mock('@/lib/config-file-json', () => ({
  buildConfigFileFromAdminConfig: jest.fn(() => 'rebuilt-config'),
}));

jest.mock('@/lib/downstream-sources/registry.server', () => ({
  getSpecialSourceAdapter: jest.fn(),
}));
installWebPolyfills();

function createConfig() {
  return {
    ConfigFile: 'old-config',
    SourceConfig: [{ key: 'cms', name: 'CMS', api: 'https://example.com/api' }],
    CustomCategories: [
      {
        name: '热门电影',
        type: 'movie' as const,
        query: '热门',
        from: 'config' as const,
        disabled: false,
      },
      {
        name: '热门剧集',
        type: 'tv' as const,
        query: '热门',
        from: 'custom' as const,
        disabled: false,
      },
    ],
  };
}

function createRequest(body: unknown) {
  return { json: async () => body } as NextRequest;
}

function getHandler() {
  const { POST } = require('../category/route');
  return POST as (request: NextRequest) => Promise<Response>;
}

describe('admin category route', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getSpecialSourceAdapter).mockReturnValue(undefined);
    (requireAdmin as jest.Mock).mockResolvedValue({ role: 'owner' });
    (saveConfig as jest.Mock).mockResolvedValue(undefined);
  });

  it('edits a category and rebuilds the config file', async () => {
    const config = createConfig();
    (getConfig as jest.Mock).mockResolvedValue(config);

    const response = await getHandler()(
      createRequest({
        action: 'edit',
        originalQuery: '热门',
        originalType: 'movie',
        name: '院线电影',
        type: 'movie',
        query: '院线',
      }),
    );

    expect(response.status).toBe(200);
    expect(config.CustomCategories[0]).toMatchObject({
      name: '院线电影',
      type: 'movie',
      query: '院线',
    });
    expect(buildConfigFileFromAdminConfig).toHaveBeenCalledWith(
      config,
      'old-config',
    );
    expect(config.ConfigFile).toBe('old-config');
    expect(saveConfig).toHaveBeenCalledWith(
      config,
      expect.objectContaining({
        subscription: expect.objectContaining({
          next: expect.objectContaining({ ConfigFile: 'rebuilt-config' }),
        }),
      }),
    );
  });

  it('deletes a config category after confirmation reaches the API', async () => {
    const config = createConfig();
    (getConfig as jest.Mock).mockResolvedValue(config);

    const response = await getHandler()(
      createRequest({ action: 'delete', query: '热门', type: 'movie' }),
    );

    expect(response.status).toBe(200);
    expect(config.CustomCategories).toHaveLength(1);
    expect(config.CustomCategories[0].type).toBe('tv');
    expect(buildConfigFileFromAdminConfig).toHaveBeenCalledWith(
      config,
      'old-config',
    );
    expect(config.ConfigFile).toBe('old-config');
    expect(saveConfig).toHaveBeenCalledWith(
      config,
      expect.objectContaining({
        subscription: expect.objectContaining({
          next: expect.objectContaining({ ConfigFile: 'rebuilt-config' }),
        }),
      }),
    );
  });
});

describe('source category management', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getSpecialSourceAdapter).mockReturnValue(undefined);
    jest.mocked(requireAdmin).mockResolvedValue({ role: 'owner' } as never);
    jest.mocked(getConfig).mockResolvedValue(createConfig() as never);
  });
  it.each([true, false, undefined, 'true'])(
    'accepts source categories and normalizes channel %s',
    async (channel) => {
      const response = await getHandler()(
        createRequest({
          action: 'add',
          name: '短剧',
          type: 'source',
          query: 'cms:5',
          channel,
        }),
      );
      expect(response.status).toBe(200);
      expect(
        jest.mocked(saveConfig).mock.calls[0][0].CustomCategories.at(-1),
      ).toMatchObject({
        type: 'source',
        query: 'cms:5',
        channel: channel === true,
      });
    },
  );
  it.each(['bad', 'cms:0', 'missing:5'])(
    'rejects invalid binding %s',
    async (query) => {
      const response = await getHandler()(
        createRequest({ action: 'add', name: '短剧', type: 'source', query }),
      );
      expect(response.status).toBe(400);
      expect(saveConfig).not.toHaveBeenCalled();
    },
  );
  it.each(['add', 'edit'])(
    'accepts declared category capability for %s',
    async (action) => {
      jest.mocked(getSpecialSourceAdapter).mockReturnValue({
        categories: { listClasses: jest.fn(), listPage: jest.fn() },
      } as never);
      const response = await getHandler()(
        createRequest({
          action,
          name: '短剧',
          type: 'source',
          query: 'cms:5',
          originalQuery: '热门',
          originalType: 'movie',
          channel: true,
        }),
      );
      expect(response.status).toBe(200);
      expect(saveConfig).toHaveBeenCalled();
      expect(
        jest.mocked(invalidateConfigCache).mock.invocationCallOrder[0],
      ).toBeLessThan(jest.mocked(getConfig).mock.invocationCallOrder[0]);
    },
  );
  it.each(['add', 'edit'])('rejects special source for %s', async (action) => {
    jest.mocked(getSpecialSourceAdapter).mockReturnValue({} as never);
    const response = await getHandler()(
      createRequest({
        action,
        name: '短剧',
        type: 'source',
        query: 'cms:5',
        originalQuery: '热门',
        originalType: 'movie',
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: '该源不支持按分类浏览' });
    expect(saveConfig).not.toHaveBeenCalled();
  });
  it('edits an existing source binding and accepts disable, enable, sort and delete', async () => {
    const config = createConfig();
    jest.mocked(getConfig).mockResolvedValue(config as never);
    expect(
      (
        await getHandler()(
          createRequest({
            action: 'add',
            name: '短剧',
            type: 'source',
            query: 'cms:5',
            channel: true,
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await getHandler()(
          createRequest({
            action: 'edit',
            originalQuery: 'cms:5',
            originalType: 'source',
            name: '都市',
            type: 'source',
            query: 'cms:501',
            channel: false,
          }),
        )
      ).status,
    ).toBe(200);
    for (const action of ['disable', 'enable']) {
      expect(
        (
          await getHandler()(
            createRequest({ action, query: 'cms:501', type: 'source' }),
          )
        ).status,
      ).toBe(200);
      expect(config.CustomCategories.at(-1)?.disabled).toBe(
        action === 'disable',
      );
    }
    expect(
      (
        await getHandler()(
          createRequest({ action: 'sort', order: ['cms:501:source'] }),
        )
      ).status,
    ).toBe(200);
    expect(config.CustomCategories[0].query).toBe('cms:501');
    expect(
      (
        await getHandler()(
          createRequest({ action: 'delete', query: 'cms:501', type: 'source' }),
        )
      ).status,
    ).toBe(200);
    expect(config.CustomCategories).toHaveLength(2);
  });
});

describe('分类批量操作', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(requireAdmin).mockResolvedValue({ role: 'owner' } as never);
    jest.mocked(saveConfig).mockResolvedValue(createConfig() as never);
  });

  it.each(['batch_enable', 'batch_disable', 'batch_delete'])(
    '%s 按完整身份处理、跳过缺失项并联合保存配置原文',
    async (action) => {
      const config = {
        ...createConfig(),
        CustomCategories: [
          {
            name: '源站',
            type: 'source' as const,
            query: 'cms:series:12',
            disabled: action === 'batch_enable',
            from: 'custom' as const,
          },
          {
            name: '电影',
            type: 'movie' as const,
            query: 'cms:series:12',
            disabled: action === 'batch_enable',
            from: 'config' as const,
          },
          createConfig().CustomCategories[1],
        ],
      };
      jest.mocked(getConfig).mockResolvedValue(config as never);
      jest
        .mocked(buildConfigFileFromAdminConfig)
        .mockImplementationOnce(
          jest.requireActual('@/lib/config-file-json')
            .buildConfigFileFromAdminConfig,
        );
      const target = { type: 'movie', query: 'cms:series:12' };
      const response = await getHandler()(
        createRequest({
          action,
          categories: [
            target,
            target,
            { type: 'source', query: target.query },
            { type: 'tv', query: 'missing' },
          ],
        }),
      );
      expect(response.status).toBe(200);
      expect(saveConfig).toHaveBeenCalledTimes(1);
      expect(jest.mocked(saveConfig).mock.calls[0][0]).toBe(config);
      expect(
        jest.mocked(invalidateConfigCache).mock.invocationCallOrder[0],
      ).toBeLessThan(jest.mocked(getConfig).mock.invocationCallOrder[0]);
      const saved = jest.mocked(saveConfig).mock.calls[0][1]!.subscription!;
      expect(saved.expected.ConfigFile).toBe('old-config');
      const raw = JSON.parse(saved.next.ConfigFile).custom_category;
      if (action === 'batch_delete') {
        expect(config.CustomCategories).toHaveLength(1);
        expect(raw).toHaveLength(1);
      } else {
        expect(
          config.CustomCategories.slice(0, 2).map(
            (category) => category.disabled,
          ),
        ).toEqual([action === 'batch_disable', action === 'batch_disable']);
        expect(raw.slice(0, 2)).toEqual([
          expect.objectContaining({
            type: 'source',
            query: target.query,
            disabled: action === 'batch_disable',
          }),
          expect.objectContaining({
            type: 'movie',
            query: target.query,
            disabled: action === 'batch_disable',
          }),
        ]);
      }
      expect(config.CustomCategories.at(-1)).toMatchObject({
        type: 'tv',
        query: '热门',
        disabled: false,
      });
    },
  );

  it.each(
    [
      undefined,
      [],
      {},
      Array.from({ length: 501 }, () => ({ type: 'tv', query: '热门' })),
      [null],
      [{ type: 'other', query: '热门' }],
      [{ type: 'movie', query: ' ' }],
      [{ type: 'movie', query: 42 }],
      [{ type: 'movie', query: 'x'.repeat(201) }],
      [
        { type: 'movie', query: '热门' },
        { type: 'bad', query: '热门' },
      ],
    ].map((categories) => [categories]),
  )('拒绝无效列表 %# 且不产生部分修改', async (categories) => {
    const config = createConfig();
    jest.mocked(getConfig).mockResolvedValue(config as never);
    const response = await getHandler()(
      createRequest({ action: 'batch_disable', categories }),
    );
    expect(response.status).toBe(400);
    expect(
      config.CustomCategories.every((category) => !category.disabled),
    ).toBe(true);
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('同 query 不同 type 分别定位', async () => {
    const config = createConfig();
    jest.mocked(getConfig).mockResolvedValue(config as never);
    const response = await getHandler()(
      createRequest({
        action: 'batch_disable',
        categories: [{ type: 'tv', query: '热门' }],
      }),
    );
    expect(response.status).toBe(200);
    expect(
      config.CustomCategories.map((category) => category.disabled),
    ).toEqual([false, true]);
  });

  it('配置冲突沿用单条操作的 409 响应', async () => {
    jest.mocked(getConfig).mockResolvedValue(createConfig() as never);
    jest.mocked(saveConfig).mockRejectedValueOnce(new ConfigConflictError());
    const response = await getHandler()(
      createRequest({
        action: 'batch_delete',
        categories: [{ type: 'movie', query: '热门' }],
      }),
    );
    expect(response.status).toBe(409);
    expect(saveConfig).toHaveBeenCalledTimes(1);
  });
});
