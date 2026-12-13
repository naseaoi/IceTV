/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { requireActiveUser } from '@/lib/api-auth';
import { db } from '@/lib/db';

installWebPolyfills();
jest.mock('@/lib/api-auth', () => ({
  requireActiveUser: jest.fn(),
  isGuardFailure: (value: object) => 'response' in value,
}));
jest.mock('@/lib/db', () => ({ db: { rotateUserSessionKey: jest.fn() } }));
const { POST } = require('./route') as typeof import('./route');
function request(body?: unknown, malformed = false): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/logout'),
    headers: new Headers(),
    json: async () => {
      if (malformed || body === undefined)
        throw new SyntaxError('Invalid JSON');
      return body;
    },
  } as unknown as NextRequest;
}
beforeEach(() => {
  jest.clearAllMocks();
  (requireActiveUser as jest.Mock).mockResolvedValue({ username: 'alice' });
});
it('全设备退出先鉴权和轮换密钥，再清 Cookie', async () => {
  const response = await POST(request({ allDevices: true }));
  expect(requireActiveUser).toHaveBeenCalledTimes(1);
  expect(db.rotateUserSessionKey).toHaveBeenCalledWith('alice');
  expect(
    (requireActiveUser as jest.Mock).mock.invocationCallOrder[0],
  ).toBeLessThan(
    (db.rotateUserSessionKey as jest.Mock).mock.invocationCallOrder[0],
  );
  expect(await response.json()).toEqual({ ok: true });
  expect(response.cookies.get('auth')?.expires).toEqual(new Date(0));
  expect(response.cookies.get('auth_meta')?.expires).toEqual(new Date(0));
});
it('全设备退出鉴权失败直接返回原响应', async () => {
  const { NextResponse } =
    require('next/server') as typeof import('next/server');
  const failure = NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  (requireActiveUser as jest.Mock).mockResolvedValue({ response: failure });
  expect(await POST(request({ allDevices: true }))).toBe(failure);
  expect(db.rotateUserSessionKey).not.toHaveBeenCalled();
  expect(failure.cookies.getAll()).toHaveLength(0);
});
it.each([
  undefined,
  null,
  {},
  { allDevices: false },
  { allDevices: 'true' },
  { allDevices: 1 },
])('普通退出兼容请求体 %s', async (body) => {
  const response = await POST(request(body));
  expect(await response.json()).toEqual({ ok: true });
  expect(response.cookies.get('auth')?.value).toBe('');
  expect(requireActiveUser).not.toHaveBeenCalled();
  expect(db.rotateUserSessionKey).not.toHaveBeenCalled();
});
it('非法 JSON 视为普通退出', async () => {
  expect((await POST(request(undefined, true))).status).toBe(200);
  expect(db.rotateUserSessionKey).not.toHaveBeenCalled();
});
it('密钥轮换失败显式暴露错误', async () => {
  (db.rotateUserSessionKey as jest.Mock).mockRejectedValueOnce(
    new Error('storage unavailable'),
  );
  await expect(POST(request({ allDevices: true }))).rejects.toThrow(
    'storage unavailable',
  );
});
