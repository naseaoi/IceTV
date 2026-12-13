/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import {
  type AuthCookiePayload,
  generateSignature,
  getSignatureData,
} from '@/lib/auth.server';
import { db } from '@/lib/db';

installCryptoPolyfill();
installWebPolyfills();
jest.mock('@/lib/db', () => ({
  db: {
    getUserSessionAccess: jest.fn(),
    ensureUserProfile: jest.fn().mockResolvedValue(null),
    recordUserActivity: jest.fn(),
  },
}));
jest.mock('@/lib/env.server', () => ({ getOwnerUsername: () => 'owner' }));
jest.mock('@/lib/user-activity.server', () => ({
  touchUserActivity: jest.fn(),
}));

const { isGuardFailure, requireActiveUserFromAuthInfo } =
  require('@/lib/api-auth') as typeof import('@/lib/api-auth');
const { GET } = require('./route') as typeof import('./route');
const secret = 'session-test-auth-secret-with-32-characters';
let originalSecret: string | undefined;
beforeEach(() => {
  jest.clearAllMocks();
  originalSecret = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = secret;
});
afterEach(() => {
  if (originalSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = originalSecret;
});

async function cookie(
  username: string,
  sessionKey?: string,
): Promise<AuthCookiePayload> {
  const expiresAt = Date.now() + 3_600_000;
  return {
    username,
    expiresAt,
    sessionType: 'account',
    ...(sessionKey === undefined ? {} : { sessionKey }),
    signature: await generateSignature(
      getSignatureData('account', expiresAt, username, sessionKey),
      secret,
    ),
  };
}
function request(auth: AuthCookiePayload): NextRequest {
  return {
    cookies: {
      get: () => ({ value: encodeURIComponent(JSON.stringify(auth)) }),
    },
  } as unknown as NextRequest;
}

it.each(['alice', 'owner'])(
  '旧格式 Cookie 在 %s 空密钥时通过，并复用权限快照',
  async (username) => {
    const access = {
      username,
      role: username === 'owner' ? 'owner' : 'admin',
      banned: false,
      tags: ['members'],
    };
    (db.getUserSessionAccess as jest.Mock).mockResolvedValue({
      access,
      sessionKey: '',
    });
    const auth = await cookie(username);
    const guard = await requireActiveUserFromAuthInfo(auth);
    expect(guard).toMatchObject({
      username,
      role: access.role,
      userAccess: access,
    });
    if (!isGuardFailure(guard)) expect(guard.userAccess).toBe(access);
    expect(db.getUserSessionAccess).toHaveBeenCalledTimes(1);
    const response = await GET(request(auth));
    expect(await response.json()).toMatchObject({
      authenticated: true,
      reason: 'ok',
      role: access.role,
    });
  },
);

it.each(['alice', 'owner'])(
  '撤销 %s 的旧、新格式 Cookie 后，Guard 返回 401 且 session 返回 session_revoked',
  async (username) => {
    (db.getUserSessionAccess as jest.Mock).mockResolvedValue({
      access: { username, role: 'user', banned: false },
      sessionKey: 'rotated-key',
    });
    for (const key of [undefined, 'old-key']) {
      const auth = await cookie(username, key);
      const guard = await requireActiveUserFromAuthInfo(auth);
      expect(isGuardFailure(guard) && guard.response.status).toBe(401);
      if (isGuardFailure(guard))
        expect(await guard.response.json()).toEqual({ error: 'Unauthorized' });
      const response = await GET(request(auth));
      expect(await response.json()).toMatchObject({
        authenticated: false,
        reason: 'session_revoked',
      });
    }
  },
);

it('非空密钥签名匹配时通过，篡改 Cookie 密钥时在查库前拒绝', async () => {
  (db.getUserSessionAccess as jest.Mock).mockResolvedValue({
    access: { username: 'alice', role: 'user' },
    sessionKey: 'new-key',
  });
  const auth = await cookie('alice', 'new-key');
  expect(await requireActiveUserFromAuthInfo(auth)).toMatchObject({
    username: 'alice',
  });
  expect(await (await GET(request(auth))).json()).toMatchObject({
    authenticated: true,
  });
  jest.clearAllMocks();
  auth.sessionKey = 'tampered';
  expect(await (await GET(request(auth))).json()).toMatchObject({
    reason: 'invalid_signature',
  });
  const guard = await requireActiveUserFromAuthInfo(auth);
  expect(isGuardFailure(guard) && guard.response.status).toBe(401);
  expect(db.getUserSessionAccess).not.toHaveBeenCalled();
});

it.each([
  [null, 'user_not_found', 'USER_NOT_FOUND'],
  [
    {
      access: { username: 'alice', role: 'user', banned: true },
      sessionKey: '',
    },
    'user_banned',
    'USER_BANNED',
  ],
])('保留删号、封禁错误语义：%s', async (sessionAccess, reason, code) => {
  (db.getUserSessionAccess as jest.Mock).mockResolvedValue(sessionAccess);
  const auth = await cookie('alice');
  expect(await (await GET(request(auth))).json()).toMatchObject({
    authenticated: false,
    reason,
  });
  const guard = await requireActiveUserFromAuthInfo(auth);
  expect(isGuardFailure(guard) && guard.response.status).toBe(403);
  if (isGuardFailure(guard))
    expect(await guard.response.json()).toMatchObject({ code });
});
