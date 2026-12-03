/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { requireActiveUser, requireAdmin } from '@/lib/api-auth';
import { ResourceLimitError } from '@/lib/server-resource-errors';
import {
  getAdminSourceClasses,
  getSourceCategory,
  SourceCategoryError,
} from '@/lib/source-category.server';

jest.mock('@/lib/api-auth', () => ({
  requireActiveUser: jest.fn(),
  requireAdmin: jest.fn(),
  isGuardFailure: (result: { response?: unknown }) => !!result.response,
}));
jest.mock('@/lib/source-category.server', () => ({
  getAdminSourceClasses: jest.fn(),
  getSourceCategory: jest.fn(),
  SourceCategoryError: class extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));
installWebPolyfills();

const cases = [
  {
    name: 'admin classes',
    route: '../admin/source-classes/route',
    guard: requireAdmin,
    loader: getAdminSourceClasses,
    query: 'source=cms',
    result: { classes: [{ id: 5, pid: 0, name: '短剧' }] },
    error: '无法读取该源的分类',
  },
  {
    name: 'category list',
    route: '../source-category/route',
    guard: requireActiveUser,
    loader: getSourceCategory,
    query: 'q=cms:5',
    result: { classes: [], items: [], page: 1, pageCount: 1 },
    error: '源站暂时不可用',
  },
];
const user = { username: 'alice', role: 'admin' };
describe.each(cases)(
  '$name route',
  ({ route, guard, loader, query, result, error }) => {
    const request = {
      nextUrl: new URL(`http://localhost/api?${query}`),
    } as NextRequest;
    const handler = () =>
      (require(route) as { GET: (req: NextRequest) => Promise<Response> }).GET(
        request,
      );
    beforeEach(() => {
      jest.clearAllMocks();
      jest.mocked(guard).mockResolvedValue(user as never);
      jest.mocked(loader).mockResolvedValue(result as never);
    });
    it('returns the contract and private no-store', async () => {
      const response = await handler();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(result);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    });
    it.each([401, 403])(
      'returns guard rejection %s before loading',
      async (status) => {
        jest.mocked(guard).mockResolvedValue({
          response: Response.json({ error: 'denied' }, { status }),
        } as never);
        expect((await handler()).status).toBe(status);
        expect(loader).not.toHaveBeenCalled();
      },
    );
    it.each([400, 403, 404, 502] as const)(
      'preserves business status %s',
      async (status) => {
        jest
          .mocked(loader)
          .mockRejectedValue(new SourceCategoryError(status, '可展示错误'));
        const response = await handler();
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual({ error: '可展示错误' });
      },
    );
    it('returns 502 without leaking upstream details', async () => {
      const spy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      jest.mocked(loader).mockRejectedValue(new Error('secret upstream body'));
      const response = await handler();
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error });
      spy.mockRestore();
    });
    it('preserves resource-limit status and retry header', async () => {
      jest.mocked(loader).mockRejectedValue(new ResourceLimitError(429, 5));
      const response = await handler();
      expect(response.status).toBe(429);
      expect(response.headers.get('retry-after')).toBe('5');
    });
  },
);
