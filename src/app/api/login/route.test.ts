/** @jest-environment node */

import type { NextRequest } from 'next/server';

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';

installWebPolyfills();
installCryptoPolyfill();

const mockGetUserAccess = jest.fn();
const mockVerifyUser = jest.fn();
const mockGetConfig = jest.fn();
const mockVerifyPassword = jest.fn();

jest.mock('@/lib/db', () => ({
  db: {
    getUserSessionAccess: (...args: unknown[]) => mockGetUserAccess(...args),
    recordUserActivity: jest.fn(),
    verifyUser: (...args: unknown[]) => mockVerifyUser(...args),
  },
}));

jest.mock('@/lib/list-count-seed.server', () => ({
  seedListCountCookies: jest.fn(),
}));

jest.mock('@/lib/config', () => ({
  getConfig: (...args: unknown[]) => mockGetConfig(...args),
}));

jest.mock('@/lib/env.server', () => ({
  getOwnerPassword: () => 'owner-pass',
  getOwnerUsername: () => 'owner',
}));

jest.mock('@/lib/password', () => ({
  verifyPassword: (...args: unknown[]) => mockVerifyPassword(...args),
}));

jest.mock('@/lib/signing-secret.server', () => ({
  getAuthSigningSecret: () => 'auth-secret',
}));

const { POST } = require('./route') as typeof import('./route');

const EXISTING_USER = {
  access: { role: 'user', banned: false },
  sessionKey: 'existing-session-key',
};

function createLoginRequest(
  username: string,
  password: string,
  headers: Record<string, string> = {},
): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/login'),
    headers: new Headers({ 'Content-Type': 'application/json', ...headers }),
    json: async () => ({ username, password }),
  } as NextRequest;
}

describe('login route enumeration hardening', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetConfig.mockResolvedValue({
      UserConfig: {
        Users: [{ username: 'banned-user', role: 'user', banned: true }],
      },
    });
    mockVerifyPassword.mockResolvedValue({ match: false, needsRehash: false });
  });

  it('does not reveal banned state before password verification succeeds', async () => {
    mockGetUserAccess.mockResolvedValue(EXISTING_USER);
    mockVerifyUser.mockResolvedValue(false);

    const response = await POST(
      createLoginRequest('banned-user', 'wrong-password'),
    );
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body).toEqual({ error: '用户名或密码错误' });
    expect(mockGetConfig).not.toHaveBeenCalled();
  });

  it('凭据正确的封禁账号返回结构化状态且不签发会话', async () => {
    mockGetUserAccess.mockResolvedValue(EXISTING_USER);
    mockVerifyUser.mockResolvedValue(true);
    mockGetUserAccess.mockResolvedValue({
      access: { banned: true },
      sessionKey: 'test-session-key',
    });
    const response = await POST(
      createLoginRequest('verified-banned-user', 'correct-password'),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: '账号已被封禁，请联系管理员',
      code: 'USER_BANNED',
      accountStatus: 'banned',
    });
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('uses a dummy password verification for missing users', async () => {
    mockGetUserAccess.mockResolvedValue(null);

    const response = await POST(createLoginRequest('missing-user', 'password'));

    expect(response.status).toBe(401);
    expect(mockVerifyUser).not.toHaveBeenCalled();
    expect(mockVerifyPassword).toHaveBeenCalledWith(
      'password',
      expect.stringMatching(/^\$2b\$10\$/),
    );
  });
});

describe('login route rate limiting', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetConfig.mockResolvedValue({ UserConfig: { Users: [] } });
    mockVerifyPassword.mockResolvedValue({ match: false, needsRehash: false });
  });

  it('locks a username after repeated failures across rotating ip headers', async () => {
    mockGetUserAccess.mockResolvedValue(EXISTING_USER);
    mockVerifyUser.mockResolvedValue(false);

    for (let i = 0; i < 30; i++) {
      const response = await POST(
        createLoginRequest('sprayed-user', 'wrong-password', {
          'x-forwarded-for': `203.0.113.${i}`,
        }),
      );
      expect(response.status).toBe(401);
    }

    const blocked = await POST(
      createLoginRequest('sprayed-user', 'wrong-password', {
        'x-forwarded-for': '198.51.100.1',
      }),
    );

    expect(blocked.status).toBe(429);
    expect(mockVerifyUser).toHaveBeenCalledTimes(30);
  });

  it('keeps other usernames unaffected by a locked username bucket', async () => {
    mockGetUserAccess.mockResolvedValue(EXISTING_USER);
    mockVerifyUser.mockResolvedValue(false);

    const response = await POST(
      createLoginRequest('another-user', 'wrong-password', {
        'x-forwarded-for': '198.51.100.2',
      }),
    );

    expect(response.status).toBe(401);
  });
});

describe('登录签发可撤销会话', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetUserAccess.mockResolvedValue(EXISTING_USER);
    mockVerifyUser.mockResolvedValue(true);
  });
  it.each(['owner', 'new-user'])(
    '%s 登录把当前会话密钥写入签名且仅写入 HttpOnly Cookie',
    async (username) => {
      mockGetUserAccess.mockResolvedValue({
        access: { username, role: 'user' },
        sessionKey: 'current-session-key',
      });
      const response = await POST(
        createLoginRequest(
          username,
          username === 'owner' ? 'owner-pass' : 'password',
        ),
      );
      expect(response.status).toBe(200);
      const auth = JSON.parse(
        decodeURIComponent(response.cookies.get('auth')!.value),
      );
      expect(auth.sessionKey).toBe('current-session-key');
      expect(response.cookies.get('auth')!.httpOnly).toBe(true);
      const { verifySignature, getSignatureData } =
        await import('@/lib/auth.server');
      expect(
        await verifySignature(
          getSignatureData(
            'account',
            auth.expiresAt,
            username,
            auth.sessionKey,
          ),
          auth.signature,
          'auth-secret',
        ),
      ).toBe(true);
      expect(response.cookies.get('auth_meta')!.value).not.toContain(
        'sessionKey',
      );
    },
  );
  it('先读会话密钥再验密码，改密并发时只能签出已失效的旧密钥', async () => {
    mockGetUserAccess.mockResolvedValue(EXISTING_USER);
    const response = await POST(createLoginRequest('racing-user', 'password'));
    expect(response.status).toBe(200);
    expect(mockGetUserAccess.mock.invocationCallOrder[0]).toBeLessThan(
      mockVerifyUser.mock.invocationCallOrder[0],
    );
  });
  it('存量空密钥会话维持旧 Cookie 格式', async () => {
    mockGetUserAccess.mockResolvedValue({
      access: { username: 'legacy-user', role: 'user' },
      sessionKey: '',
    });
    const response = await POST(createLoginRequest('legacy-user', 'password'));
    expect(response.status).toBe(200);
    expect(
      JSON.parse(decodeURIComponent(response.cookies.get('auth')!.value)),
    ).not.toHaveProperty('sessionKey');
  });
});
