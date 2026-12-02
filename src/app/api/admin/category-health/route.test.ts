/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { requireAdmin } from '@/lib/api-auth';
import { getCategoryHealthReport } from '@/lib/category-health.server';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import {
  checkSourceCategory,
  SourceCategoryError,
} from '@/lib/source-category.server';

jest.mock('@/lib/api-auth', () => ({
  requireAdmin: jest.fn(),
  isGuardFailure: (value: object) => 'response' in value,
}));
jest.mock('@/lib/category-health.server', () => ({
  getCategoryHealthReport: jest.fn(),
}));
jest.mock('@/lib/source-category.server', () => ({
  checkSourceCategory: jest.fn(),
  SourceCategoryError: class extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));
installWebPolyfills();
const { GET, POST } = require('./route') as typeof import('./route');
const request = (search = '', body: unknown = { query: 'cms:5' }) =>
  ({
    nextUrl: new URL(`http://localhost/api/admin/category-health${search}`),
    signal: new AbortController().signal,
    json: async () => body,
  }) as NextRequest;

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireAdmin).mockResolvedValue({ username: 'admin' } as never);
  jest
    .mocked(getCategoryHealthReport)
    .mockImplementation(async (days) => ({ days, items: [] }));
  jest.mocked(checkSourceCategory).mockResolvedValue({
    query: 'cms:5',
    outcome: 'ok',
    latencyMs: 100,
    itemCount: 2,
  });
});
afterEach(() => jest.restoreAllMocks());

it.each([401, 403])(
  'guards both methods before accessing data (%s)',
  async (status) => {
    const response = Response.json({ error: 'denied' }, { status });
    jest.mocked(requireAdmin).mockResolvedValue({ response } as never);
    expect(await GET(request())).toBe(response);
    expect(await POST(request())).toBe(response);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(getCategoryHealthReport).not.toHaveBeenCalled();
    expect(checkSourceCategory).not.toHaveBeenCalled();
  },
);
it.each([
  ['', 7],
  ['?days=1', 1],
  ['?days=30', 30],
] as const)('reads %s without caching', async (search, days) => {
  const response = await GET(request(search));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ days, items: [] });
  expect(response.headers.get('Cache-Control')).toContain('no-store');
});
it.each(['0', '31', '-1', '1.5', '1e1', 'x', '', ' 7'])(
  'rejects invalid days %s',
  async (days) => {
    expect(
      (await GET(request(`?days=${encodeURIComponent(days)}`))).status,
    ).toBe(400);
    expect(getCategoryHealthReport).not.toHaveBeenCalled();
  },
);
it.each([null, [], {}, { query: 5 }, 'cms:5'])(
  'rejects invalid POST body %j',
  async (body) => {
    expect((await POST(request('', body))).status).toBe(400);
    expect(checkSourceCategory).not.toHaveBeenCalled();
  },
);
it('rejects malformed JSON', async () => {
  const req = request();
  req.json = async () => {
    throw new SyntaxError('invalid');
  };
  expect((await POST(req)).status).toBe(400);
});
it.each(['ok', 'empty', 'error'] as const)(
  'returns detection result %s unchanged',
  async (outcome) => {
    const result = {
      query: 'cms:5',
      outcome,
      latencyMs: 100,
      itemCount: outcome === 'ok' ? 2 : 0,
      ...(outcome === 'error' ? { error: '分类检测超时' } : {}),
    };
    jest.mocked(checkSourceCategory).mockResolvedValue(result);
    const req = request();
    const response = await POST(req);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(checkSourceCategory).toHaveBeenCalledWith('cms:5', req.signal);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
  },
);
it.each([400, 404] as const)(
  'returns known validation failures %s',
  async (status) => {
    jest
      .mocked(checkSourceCategory)
      .mockRejectedValue(new SourceCategoryError(status, '分类不存在'));
    const response = await POST(request());
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: '分类不存在' });
  },
);
it('preserves resource-limit responses and sanitizes unexpected failures', async () => {
  jest
    .mocked(checkSourceCategory)
    .mockRejectedValueOnce(new ResourceLimitError());
  expect((await POST(request())).status).toBe(503);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.mocked(getCategoryHealthReport).mockRejectedValue(new Error('secret'));
  const response = await GET(request());
  expect(response.status).toBe(500);
  expect(JSON.stringify(await response.json())).not.toContain('secret');
});
