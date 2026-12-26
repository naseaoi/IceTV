/** @jest-environment node */

import type { ActiveUserInfo } from '@/lib/api-auth';
import {
  getAvailableApiSites,
  getConfigForRead,
  getConfigFresh,
} from '@/lib/config';
import { db } from '@/lib/db';
import { getSpecialSourceAdapter } from '@/lib/downstream-sources/registry.server';
import { requestSourceJson } from '@/lib/downstream-sources/request.server';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import { SourceCategoryError } from '@/lib/source-category';

import {
  checkSourceCategory,
  getAdminSourceClasses,
  getSourceBrowse,
  getSourceCategory,
  loadSourceClasses,
  parseSourceClasses,
} from '../source-category.server';

jest.mock('@/lib/config', () => ({
  getAvailableApiSites: jest.fn(),
  getConfigForRead: jest.fn(),
  getConfigFresh: jest.fn(),
}));
jest.mock('@/lib/downstream-sources/registry.server', () => ({
  getSpecialSourceAdapter: jest.fn(),
}));
jest.mock('@/lib/downstream-sources/request.server', () => ({
  requestSourceJson: jest.fn(),
}));

const user: ActiveUserInfo = {
  username: 'alice',
  role: 'user',
  isOwner: false,
};
const classPayload = {
  code: 1,
  class: [
    { type_id: 5, type_pid: 0, type_name: '短剧' },
    { type_id: '501', type_pid: '5', type_name: '都市' },
    { type_id: 502, type_pid: 5, type_name: '古装' },
    { type_id: 1, type_pid: 0, type_name: '电影' },
  ],
};
const listPayload = {
  code: 1,
  pagecount: '3',
  list: [
    {
      vod_id: 42,
      vod_name: '作品&nbsp; 一',
      vod_pic: 'https://img.example/42',
      vod_year: '2026年',
      vod_remarks: '已完结&nbsp;',
      vod_play_url:
        '一$https://media.example/1.m3u8#二$https://media.example/2.m3u8',
    },
  ],
};
let serial = 0;
let site: { key: string; name: string; api: string };
let config: {
  CustomCategories: { type: string; query: string; disabled?: boolean }[];
  SourceConfig: (typeof site)[];
};
function params(extra = '') {
  return new URLSearchParams(`q=${site.key}:5${extra}`);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(db, 'recordCategoryHealth').mockResolvedValue(undefined);
  site = {
    key: `cms-${++serial}`,
    name: 'CMS',
    api: 'https://api.example/vod?token=secret&pg=9',
  };
  config = {
    CustomCategories: [{ type: 'source', query: `${site.key}:5` }],
    SourceConfig: [site],
  };
  jest.mocked(getConfigForRead).mockResolvedValue(config as never);
  jest.mocked(getConfigFresh).mockResolvedValue(config as never);
  jest.mocked(getAvailableApiSites).mockResolvedValue([site]);
  jest.mocked(getSpecialSourceAdapter).mockReturnValue(undefined);
  jest
    .mocked(requestSourceJson)
    .mockImplementation(async (_label, url) =>
      new URL(url).searchParams.get('ac') === 'list'
        ? classPayload
        : listPayload,
    );
});
afterEach(() => jest.restoreAllMocks());

it('declared category capability serves admin, user, cache and health paths', async () => {
  const categories = {
    listClasses: jest.fn(async () => [{ id: 5, pid: 0, name: '目录' }]),
    listPage: jest.fn(async () => ({
      page: 1,
      pageCount: 2,
      items: [
        {
          id: '546',
          title: '作品',
          poster: '',
          year: '',
          episodes: 2,
          remarks: '',
        },
      ],
    })),
  };
  jest.mocked(getSpecialSourceAdapter).mockReturnValue({ categories } as never);
  expect(await getAdminSourceClasses(site.key)).toEqual({
    classes: [{ id: 5, pid: 0, name: '目录' }],
  });
  expect(await getSourceCategory(params(), user)).toMatchObject({
    items: [{ id: '546' }],
    pageCount: 2,
  });
  await getSourceCategory(params(), user);
  expect(categories.listClasses).toHaveBeenCalledTimes(1);
  expect(categories.listPage).toHaveBeenCalledTimes(1);
  expect(await checkSourceCategory(`${site.key}:5`)).toMatchObject({
    outcome: 'ok',
    itemCount: 1,
  });
  expect(categories.listClasses).toHaveBeenCalledTimes(2);
  expect(categories.listPage).toHaveBeenLastCalledWith(
    site,
    5,
    1,
    expect.any(AbortSignal),
  );
  expect(requestSourceJson).not.toHaveBeenCalled();
  expect(db.recordCategoryHealth).toHaveBeenCalledTimes(2);
});

it.each([400, 502] as const)(
  'special category business error %s preserves health semantics',
  async (status) => {
    const error = new SourceCategoryError(status, '目录错误');
    jest.mocked(getSpecialSourceAdapter).mockReturnValue({
      categories: {
        listClasses: async () => [{ id: 5, pid: 0, name: '目录' }],
        listPage: async () => {
          throw error;
        },
      },
    } as never);
    await expect(getSourceCategory(params(), user)).rejects.toBe(error);
    if (status === 400) {
      expect(db.recordCategoryHealth).not.toHaveBeenCalled();
      await expect(checkSourceCategory(`${site.key}:5`)).rejects.toBe(error);
      expect(db.recordCategoryHealth).not.toHaveBeenCalled();
    } else {
      expect(db.recordCategoryHealth).toHaveBeenCalledWith(
        expect.objectContaining({ errorCount: 1 }),
      );
      expect(await checkSourceCategory(`${site.key}:5`)).toMatchObject({
        outcome: 'error',
      });
    }
  },
);

it('normalizes numeric/string class ids and preserves order', () => {
  expect(parseSourceClasses(classPayload)).toEqual([
    { id: 5, pid: 0, name: '短剧' },
    { id: 501, pid: 5, name: '都市' },
    { id: 502, pid: 5, name: '古装' },
    { id: 1, pid: 0, name: '电影' },
  ]);
});
it('treats omitted, undefined and null parent ids as top-level classes', () => {
  expect(
    parseSourceClasses({
      code: 1,
      class: [
        { type_id: 5, type_name: '短剧' },
        { type_id: '6', type_pid: undefined, type_name: '漫剧' },
        { type_id: 7, type_pid: null, type_name: '电影' },
      ],
    }),
  ).toEqual([
    { id: 5, pid: 0, name: '短剧' },
    { id: 6, pid: 0, name: '漫剧' },
    { id: 7, pid: 0, name: '电影' },
  ]);
});
it.each([-1, '-1', '', ' ', 'abc', '1.2', 1.2, true, {}, [], Infinity])(
  'rejects an invalid parent id %p',
  (type_pid) => {
    expect(() =>
      parseSourceClasses({
        class: [{ type_id: 5, type_pid, type_name: '短剧' }],
      }),
    ).toThrow('无效分类条目');
  },
);
it('loads flat class tables for admin and returns a channel without children', async () => {
  jest.mocked(requestSourceJson).mockResolvedValueOnce({
    code: 1,
    class: [
      { type_id: 5, type_name: '短剧' },
      { type_id: 6, type_pid: null, type_name: '漫剧' },
    ],
  });
  expect(await getAdminSourceClasses(site.key)).toEqual({
    classes: [
      { id: 5, pid: 0, name: '短剧' },
      { id: 6, pid: 0, name: '漫剧' },
    ],
  });
  expect(await getSourceCategory(params(), user)).toMatchObject({
    classes: [],
    items: [{ id: '42' }],
  });
  expect(requestSourceJson).toHaveBeenCalledTimes(2);
});
it.each([
  {},
  { class: null },
  { code: 0, class: [] },
  { class: [{ type_id: true, type_pid: 0, type_name: '坏' }] },
  { class: [{ type_id: 1, type_pid: -1, type_name: '坏' }] },
  { class: [{ type_id: 1, type_pid: 0, type_name: 12 }] },
])('rejects malformed class tables', (payload) => {
  expect(() => parseSourceClasses(payload)).toThrow();
});
it('maps a category page and shares the admin class loader', async () => {
  await getAdminSourceClasses(site.key);
  expect(await getSourceCategory(params(), user)).toEqual({
    classes: [
      { id: 501, name: '都市' },
      { id: 502, name: '古装' },
    ],
    page: 1,
    pageCount: 3,
    items: [
      {
        id: '42',
        title: '作品 一',
        poster: 'https://img.example/42',
        year: '2026',
        episodes: 2,
        remarks: '已完结',
      },
    ],
  });
  expect(requestSourceJson).toHaveBeenCalledTimes(2);
  const listUrl = new URL(jest.mocked(requestSourceJson).mock.calls[1][1]);
  expect(listUrl.searchParams.get('token')).toBe('secret');
  expect(listUrl.searchParams.get('t')).toBe('5');
  expect(listUrl.searchParams.has('pg')).toBe(false);
  expect(getAvailableApiSites).toHaveBeenCalledWith('alice', config, undefined);
});
it('accepts direct children and pagination, rejects unrelated and grandchild ids', async () => {
  await getSourceCategory(params('&t=501&page=2'), user);
  const url = new URL(jest.mocked(requestSourceJson).mock.calls[1][1]);
  expect(url.searchParams.get('t')).toBe('501');
  expect(url.searchParams.get('pg')).toBe('2');
  await expect(getSourceCategory(params('&t=1'), user)).rejects.toMatchObject({
    status: 400,
  });
});
it.each([
  '&t=0',
  '&t=abc',
  '&t=1.2',
  '&page=0',
  '&page=10001',
  '&page=1e2',
  '&page=',
  '&page=9007199254740992',
])('rejects invalid params before upstream %s', async (extra) => {
  await expect(getSourceCategory(params(extra), user)).rejects.toMatchObject({
    status: 400,
  });
  expect(requestSourceJson).not.toHaveBeenCalled();
});
it('checks category and source permission before cached data', async () => {
  await getSourceCategory(params(), user);
  jest.mocked(getAvailableApiSites).mockResolvedValue([]);
  await expect(getSourceCategory(params(), user)).rejects.toMatchObject({
    status: 403,
    message: '无权访问该分类',
  });
  config.CustomCategories[0].disabled = true;
  await expect(getSourceCategory(params(), user)).rejects.toMatchObject({
    status: 404,
    message: '分类不存在或已停用',
  });
  expect(requestSourceJson).toHaveBeenCalledTimes(2);
});
it('rejects unconfigured categories and missing or special sources', async () => {
  await expect(
    getSourceCategory(new URLSearchParams('q=other:5'), user),
  ).rejects.toMatchObject({ status: 404 });
  await expect(getAdminSourceClasses('missing')).rejects.toMatchObject({
    status: 404,
  });
  jest.mocked(getSpecialSourceAdapter).mockReturnValue({} as never);
  await expect(getAdminSourceClasses(site.key)).rejects.toMatchObject({
    status: 400,
    message: '该源不支持按分类浏览',
  });
  await expect(getSourceCategory(params(), user)).rejects.toMatchObject({
    status: 400,
  });
  expect(requestSourceJson).not.toHaveBeenCalled();
});
it('caches nonempty lists ten minutes and classes one hour', async () => {
  const now = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(now);
  await getSourceCategory(params(), user);
  jest.spyOn(Date, 'now').mockReturnValue(now + 599_000);
  await getSourceCategory(params(), user);
  expect(requestSourceJson).toHaveBeenCalledTimes(2);
  jest.spyOn(Date, 'now').mockReturnValue(now + 601_000);
  await getSourceCategory(params(), user);
  expect(requestSourceJson).toHaveBeenCalledTimes(3);
  jest.spyOn(Date, 'now').mockReturnValue(now + 3_601_000);
  await getSourceCategory(params(), user);
  expect(requestSourceJson).toHaveBeenCalledTimes(5);
});
it('partitions pages by source configuration, type and page', async () => {
  await getSourceCategory(params(), user);
  await getSourceCategory(params('&page=2'), user);
  await getSourceCategory(params('&t=501'), user);
  expect(requestSourceJson).toHaveBeenCalledTimes(4);
  site.api = 'https://new.example/vod';
  await getSourceCategory(params(), user);
  expect(requestSourceJson).toHaveBeenCalledTimes(6);
});
it('shares empty lists one minute, never caches failures and propagates resource limits', async () => {
  const now = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(now);
  await loadSourceClasses(site);
  jest
    .mocked(requestSourceJson)
    .mockResolvedValueOnce({ code: 1, list: [] })
    .mockResolvedValueOnce({ code: 1, list: null, total: 0 });
  expect((await getSourceCategory(params(), user)).items).toEqual([]);
  jest.spyOn(Date, 'now').mockReturnValue(now + 59_000);
  expect((await getSourceCategory(params(), user)).items).toEqual([]);
  expect(requestSourceJson).toHaveBeenCalledTimes(2);
  jest.spyOn(Date, 'now').mockReturnValue(now + 61_000);
  expect((await getSourceCategory(params(), user)).items).toEqual([]);
  expect(requestSourceJson).toHaveBeenCalledTimes(3);
  jest.spyOn(Date, 'now').mockReturnValue(now + 122_000);
  jest
    .mocked(requestSourceJson)
    .mockResolvedValueOnce({ list: [{ bad: true }] });
  await expect(getSourceCategory(params(), user)).rejects.toThrow();
  const limit = new ResourceLimitError(429, 5);
  jest.mocked(requestSourceJson).mockRejectedValueOnce(limit);
  await expect(getSourceCategory(params(), user)).rejects.toBe(limit);
  await expect(getSourceCategory(params(), user)).resolves.toMatchObject({
    items: [{ id: '42' }],
  });
  expect(requestSourceJson).toHaveBeenCalledTimes(6);
});
it('handles missing optional CMS fields safely', async () => {
  await loadSourceClasses(site);
  jest.mocked(requestSourceJson).mockResolvedValueOnce({
    list: [
      {
        vod_id: 'id',
        vod_name: 'title',
        vod_play_url: 123,
        vod_year: false,
        vod_remarks: {},
      },
    ],
  });
  expect((await getSourceCategory(params(), user)).items).toEqual([
    {
      id: 'id',
      title: 'title',
      poster: '',
      year: '',
      episodes: 0,
      remarks: '',
    },
  ]);
});

it('samples only real first-page loaders and attributes child content to the binding', async () => {
  await getSourceCategory(params('&t=501'), user);
  await getSourceCategory(params('&t=501'), user);
  await getSourceCategory(params('&t=501&page=2'), user);
  expect(db.recordCategoryHealth).toHaveBeenCalledTimes(1);
  expect(db.recordCategoryHealth).toHaveBeenCalledWith(
    expect.objectContaining({
      query: `${site.key}:5`,
      okCount: 1,
      latencySamples: 1,
    }),
  );
});

it('skips structural empty parent samples even when the child is already cached', async () => {
  await getSourceCategory(params('&t=501'), user);
  jest.mocked(db.recordCategoryHealth).mockClear();
  jest.mocked(requestSourceJson).mockResolvedValueOnce({ code: 1, list: [] });
  expect((await getSourceCategory(params(), user)).items).toEqual([]);
  expect((await getSourceCategory(params('&t=501'), user)).items).toHaveLength(
    1,
  );
  expect(db.recordCategoryHealth).not.toHaveBeenCalled();
});

it('records an empty leaf category as empty', async () => {
  jest.mocked(requestSourceJson).mockResolvedValueOnce({
    code: 1,
    class: [{ type_id: 5, type_name: '短剧' }],
  });
  jest.mocked(requestSourceJson).mockResolvedValueOnce({ code: 1, list: [] });
  await getSourceCategory(params(), user);
  expect(db.recordCategoryHealth).toHaveBeenCalledTimes(1);
  expect(db.recordCategoryHealth).toHaveBeenCalledWith(
    expect.objectContaining({ emptyCount: 1, okCount: 0, errorCount: 0 }),
  );
});

it.each(['ok', 'empty', 'error', 'classes-error', 'resource'])(
  'samples real %s outcomes without counting resource rejection',
  async (kind) => {
    if (kind !== 'classes-error') await loadSourceClasses(site);
    if (kind === 'error' || kind === 'classes-error')
      jest
        .mocked(requestSourceJson)
        .mockRejectedValueOnce(new Error('upstream'));
    if (kind === 'resource')
      jest
        .mocked(requestSourceJson)
        .mockRejectedValueOnce(new ResourceLimitError());
    if (kind === 'empty')
      jest
        .mocked(requestSourceJson)
        .mockResolvedValueOnce({ code: 1, list: null, total: 0 });
    const pending = getSourceCategory(
      params(kind === 'empty' ? '&t=501' : ''),
      user,
    );
    if (['error', 'classes-error', 'resource'].includes(kind))
      await expect(pending).rejects.toThrow();
    else await pending;
    if (kind === 'resource')
      expect(db.recordCategoryHealth).not.toHaveBeenCalled();
    else
      expect(db.recordCategoryHealth).toHaveBeenCalledWith(
        expect.objectContaining({
          query: `${site.key}:5`,
          okCount: kind === 'ok' ? 1 : 0,
          emptyCount: kind === 'empty' ? 1 : 0,
          errorCount: kind.includes('error') ? 1 : 0,
          latencySamples: kind.includes('error') ? 0 : 1,
        }),
      );
  },
);

it('does not count invalid child selection, later-page class failures or caller cancellation', async () => {
  await expect(getSourceCategory(params('&t=1'), user)).rejects.toThrow();
  expect(db.recordCategoryHealth).not.toHaveBeenCalled();
  site.api += '&partition=other';
  jest
    .mocked(requestSourceJson)
    .mockRejectedValueOnce(new Error('classes failed'));
  await expect(getSourceCategory(params('&page=2'), user)).rejects.toThrow();
  expect(db.recordCategoryHealth).not.toHaveBeenCalled();
  const controller = new AbortController();
  await loadSourceClasses(site);
  jest.mocked(requestSourceJson).mockImplementationOnce(async () => {
    controller.abort();
    return listPayload;
  });
  await getSourceCategory(params(), user, controller.signal);
  expect(db.recordCategoryHealth).not.toHaveBeenCalled();
});

it('keeps category results when the sample write fails', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest
    .mocked(db.recordCategoryHealth)
    .mockRejectedValueOnce(new Error('database down'));
  expect((await getSourceCategory(params(), user)).items).toHaveLength(1);
  expect(console.warn).toHaveBeenCalled();
});

it('manual checks include disabled bindings, bypass warm caches and sample once', async () => {
  await getSourceCategory(params(), user);
  jest.mocked(db.recordCategoryHealth).mockClear();
  jest.mocked(requestSourceJson).mockClear();
  config.CustomCategories[0].disabled = true;
  expect(await checkSourceCategory(`${site.key}:5`)).toMatchObject({
    query: `${site.key}:5`,
    outcome: 'ok',
    itemCount: 1,
    latencyMs: expect.any(Number),
  });
  expect(requestSourceJson).toHaveBeenCalledTimes(2);
  expect(db.recordCategoryHealth).toHaveBeenCalledTimes(1);
});

it.each(['ok', 'empty', 'error', 'resource'] as const)(
  'manual checks sample only the first direct child outcome %s when the parent is empty',
  async (outcome) => {
    jest.mocked(requestSourceJson).mockImplementation(async (_label, url) => {
      const params = new URL(url).searchParams;
      if (params.get('ac') === 'list') return classPayload;
      if (params.get('t') === '5') return { code: 1, list: [] };
      if (outcome === 'error') throw new Error('upstream');
      if (outcome === 'resource') throw new ResourceLimitError();
      return outcome === 'ok' ? listPayload : { code: 1, list: null, total: 0 };
    });
    const pending = checkSourceCategory(`${site.key}:5`);
    if (outcome === 'resource') {
      await expect(pending).rejects.toBeInstanceOf(ResourceLimitError);
      expect(db.recordCategoryHealth).not.toHaveBeenCalled();
    } else {
      expect(await pending).toMatchObject({
        outcome,
        itemCount: outcome === 'ok' ? 1 : 0,
      });
      expect(db.recordCategoryHealth).toHaveBeenCalledTimes(1);
      expect(db.recordCategoryHealth).toHaveBeenCalledWith(
        expect.objectContaining({
          query: `${site.key}:5`,
          okCount: outcome === 'ok' ? 1 : 0,
          emptyCount: outcome === 'empty' ? 1 : 0,
          errorCount: outcome === 'error' ? 1 : 0,
        }),
      );
    }
    expect(requestSourceJson).toHaveBeenCalledTimes(3);
    const url = new URL(jest.mocked(requestSourceJson).mock.calls[2][1]);
    expect(url.searchParams.get('t')).toBe('501');
    expect(url.searchParams.has('pg')).toBe(false);
    expect(url.searchParams.get('token')).toBe('secret');
  },
);

it('manual checks keep empty leaf results without probing unrelated classes', async () => {
  jest.mocked(requestSourceJson).mockResolvedValueOnce({
    code: 1,
    class: [
      { type_id: 5, type_name: '短剧' },
      { type_id: 6, type_pid: 1, type_name: '动作' },
    ],
  });
  jest.mocked(requestSourceJson).mockResolvedValueOnce({ code: 1, list: [] });
  expect(await checkSourceCategory(`${site.key}:5`)).toMatchObject({
    outcome: 'empty',
    itemCount: 0,
  });
  expect(requestSourceJson).toHaveBeenCalledTimes(2);
  expect(db.recordCategoryHealth).toHaveBeenCalledTimes(1);
});

it('manual checks reject malformed, missing and special bindings before sampling', async () => {
  await expect(checkSourceCategory('invalid')).rejects.toMatchObject({
    status: 400,
  });
  await expect(checkSourceCategory('missing:1')).rejects.toMatchObject({
    status: 404,
  });
  config.SourceConfig = [];
  await expect(checkSourceCategory(`${site.key}:5`)).rejects.toMatchObject({
    status: 404,
  });
  config.SourceConfig = [site];
  jest.mocked(getSpecialSourceAdapter).mockReturnValue({} as never);
  await expect(checkSourceCategory(`${site.key}:5`)).rejects.toMatchObject({
    status: 400,
  });
  expect(db.recordCategoryHealth).not.toHaveBeenCalled();
  expect(requestSourceJson).not.toHaveBeenCalled();
});

it('manual checks share a ten-second budget across class and list requests', async () => {
  jest.useFakeTimers();
  try {
    jest
      .mocked(requestSourceJson)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(classPayload), 6000),
          ),
      );
    jest.mocked(requestSourceJson).mockImplementationOnce(
      (_label, _url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(options.signal?.reason),
            { once: true },
          );
        }),
    );
    const pending = checkSourceCategory(`${site.key}:5`);
    const settle = () =>
      new Promise<void>((resolve) =>
        jest.requireActual('timers').setImmediate(resolve),
      );
    await settle();
    jest.advanceTimersByTime(6000);
    await settle();
    jest.advanceTimersByTime(4000);
    expect(await pending).toMatchObject({
      outcome: 'error',
      latencyMs: 10_000,
      error: '分类检测超时',
    });
    expect(db.recordCategoryHealth).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

it('manual checks propagate resource limits and caller cancellation without samples', async () => {
  jest
    .mocked(requestSourceJson)
    .mockRejectedValueOnce(new ResourceLimitError());
  await expect(checkSourceCategory(`${site.key}:5`)).rejects.toBeInstanceOf(
    ResourceLimitError,
  );
  const controller = new AbortController();
  jest.mocked(requestSourceJson).mockImplementationOnce(async () => {
    controller.abort();
    throw controller.signal.reason;
  });
  await expect(
    checkSourceCategory(`${site.key}:5`, controller.signal),
  ).rejects.toThrow();
  expect(db.recordCategoryHealth).not.toHaveBeenCalled();
});

describe('源站浏览', () => {
  function browse(query = '') {
    return getSourceBrowse(
      new URLSearchParams(`source=${site.key}${query}`),
      user,
    );
  }
  beforeEach(() => {
    Object.assign(config, {
      SiteConfig: { DisableYellowFilter: false },
      CustomCategories: [],
    });
  });
  it('站点关闭源站浏览时拒绝请求', async () => {
    Object.assign(config, {
      SiteConfig: { DisableYellowFilter: false, EnableSourceBrowse: false },
    });
    await expect(browse()).rejects.toMatchObject({
      status: 403,
      message: '站点未开放源站浏览',
    });
    expect(requestSourceJson).not.toHaveBeenCalled();
  });
  it('先检查用户可见性、浏览开关与特殊源能力', async () => {
    jest.mocked(getAvailableApiSites).mockResolvedValueOnce([]);
    await expect(browse()).rejects.toMatchObject({ status: 403 });
    Object.assign(site, { browseDisabled: true });
    await expect(browse()).rejects.toMatchObject({ status: 403 });
    Object.assign(site, { browseDisabled: false });
    jest.mocked(getSpecialSourceAdapter).mockReturnValueOnce({} as never);
    await expect(browse()).rejects.toMatchObject({ status: 400 });
    expect(requestSourceJson).not.toHaveBeenCalled();
  });
  it('过滤命中分类及后代，切换策略后复用未裁剪分类缓存', async () => {
    jest.mocked(requestSourceJson).mockResolvedValueOnce({
      ...classPayload,
      class: [
        ...classPayload.class.slice(1),
        { type_id: 5, type_pid: 0, type_name: '伦理专区' },
      ],
    });
    await expect(browse()).resolves.toEqual({
      classes: [{ id: 1, pid: 0, name: '电影' }],
    });
    for (const id of [5, 501, 999, '1.5', ''])
      await expect(browse(`&t=${id}`)).rejects.toMatchObject({ status: 400 });
    Object.assign(config, { SiteConfig: { DisableYellowFilter: true } });
    await expect(browse()).resolves.toMatchObject({
      classes: expect.arrayContaining([{ id: 501, pid: 5, name: '都市' }]),
    });
    expect(requestSourceJson).toHaveBeenCalledTimes(1);
  });
  it('允许未绑定分类，返回直属子分类与分页且不写健康样本', async () => {
    await expect(browse('&t=5&page=1')).resolves.toMatchObject({
      classes: [
        { id: 501, name: '都市' },
        { id: 502, name: '古装' },
      ],
      page: 1,
      pageCount: 3,
    });
    await expect(browse('&t=5&page=10001')).rejects.toMatchObject({
      status: 400,
    });
    expect(db.recordCategoryHealth).not.toHaveBeenCalled();
  });
});
