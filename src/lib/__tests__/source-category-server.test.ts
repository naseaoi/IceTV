/** @jest-environment node */

import type { ActiveUserInfo } from '@/lib/api-auth';
import { getAvailableApiSites, getConfigForRead } from '@/lib/config';
import { getSpecialSourceAdapter } from '@/lib/downstream-sources/registry.server';
import { requestSourceJson } from '@/lib/downstream-sources/request.server';
import { ResourceLimitError } from '@/lib/server-resource-errors';

import {
  getAdminSourceClasses,
  getSourceCategory,
  loadSourceClasses,
  parseSourceClasses,
} from '../source-category.server';

jest.mock('@/lib/config', () => ({
  getAvailableApiSites: jest.fn(),
  getConfigForRead: jest.fn(),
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
