/** @jest-environment node */

import { redirect } from 'next/navigation';

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import { installWebPolyfills } from '@/app/api/test-utils/web-polyfills';
import { LoginPageClient } from '@/features/auth/LoginPageClient';
import { LoginSessionReload } from '@/features/auth/LoginSessionReload';
import { db } from '@/lib/db';
import { generateAuthCookie } from '@/lib/login-session.server';

installCryptoPolyfill();
installWebPolyfills();

const mockGetCookie = jest.fn();
const mockGetHeader = jest.fn();
jest.mock('next/headers', () => ({
  cookies: async () => ({ get: mockGetCookie }),
  headers: async () => ({ get: mockGetHeader }),
}));
jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => {
    throw new Error('NEXT_REDIRECT');
  }),
}));
jest.mock('@/features/auth/LoginPageClient', () => ({
  LoginPageClient: jest.fn(),
}));
jest.mock('@/features/auth/LoginSessionReload', () => ({
  LoginSessionReload: jest.fn(),
}));
jest.mock('@/lib/db', () => ({
  db: {
    getUserSessionAccess: jest.fn(),
    ensureUserProfile: jest.fn().mockResolvedValue({ profile_id: 'abc' }),
  },
}));
jest.mock('@/lib/env.server', () => ({ getOwnerUsername: () => 'owner' }));
jest.mock('@/lib/user-activity.server', () => ({
  touchUserActivity: jest.fn(),
}));

const { default: LoginPage } = require('./page') as typeof import('./page');
const originalSecret = process.env.AUTH_SECRET;
const access = { username: 'alice', role: 'user', banned: false };

beforeAll(() => {
  process.env.AUTH_SECRET = crypto.randomUUID();
});
afterAll(() => {
  if (originalSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = originalSecret;
});

beforeEach(async () => {
  jest.clearAllMocks();
  const auth = await generateAuthCookie('user', 'alice', 'current');
  mockGetCookie.mockImplementation((key: string) =>
    key === 'auth'
      ? { value: encodeURIComponent(JSON.stringify(auth)) }
      : undefined,
  );
  (db.getUserSessionAccess as jest.Mock).mockResolvedValue({
    access,
    sessionKey: 'current',
  });
  mockGetHeader.mockImplementation((key: string) =>
    key === 'sec-fetch-dest' ? 'document' : null,
  );
});

function visit(params: Record<string, string | string[] | undefined> = {}) {
  return LoginPage({ searchParams: Promise.resolve(params) });
}

it('有效会话直接跳转到指定站内路径，保留查询和锚点', async () => {
  const target = '/play?id=123&episode=2#comments';
  await expect(visit({ redirect: target })).rejects.toThrow('NEXT_REDIRECT');
  expect(redirect).toHaveBeenCalledWith(target);
});

it.each([
  undefined,
  '//evil.example',
  '/\\evil.example',
  'https://evil.example',
  '/a/..//evil.example',
  'javascript:alert(1)',
])('缺失或不安全的 redirect 回退到首页：%s', async (target) => {
  await expect(visit({ redirect: target })).rejects.toThrow('NEXT_REDIRECT');
  expect(redirect).toHaveBeenCalledWith('/');
});

it('游客显示登录表单，登录成功后的跳转同样受校验', async () => {
  mockGetCookie.mockReturnValue(undefined);
  const page = await visit({ redirect: '//evil.example' });
  expect(page.type).toBe(LoginPageClient);
  expect(page.props.redirectTarget).toBe('/');
});

it('已撤销的会话即使签名有效也显示登录表单', async () => {
  (db.getUserSessionAccess as jest.Mock).mockResolvedValue({
    access,
    sessionKey: 'rotated',
  });
  const page = await visit({ redirect: '/favorites' });
  expect(db.getUserSessionAccess).toHaveBeenCalledWith('alice');
  expect(page.type).toBe(LoginPageClient);
  expect(page.props.redirectTarget).toBe('/favorites');
});

it.each([{ linuxdo: 'invite' }, { error: 'linuxdo_invalid_state' }])(
  '已有会话时保留 LinuxDo 回调页面：%j',
  async (params) => {
    expect((await visit(params)).type).toBe(LoginPageClient);
  },
);

it('无关的查询参数不阻止跳转', async () => {
  await expect(visit({ linuxdo: 'other', error: 'other' })).rejects.toThrow(
    'NEXT_REDIRECT',
  );
  expect(redirect).toHaveBeenCalledWith('/');
});

it.each(['empty', null])(
  '非整页加载（Sec-Fetch-Dest=%s）时整页跳转，带回服务端会话',
  async (dest) => {
    mockGetHeader.mockImplementation((key: string) =>
      key === 'sec-fetch-dest' ? dest : null,
    );
    const page = await visit({ redirect: '/favorites' });
    expect(redirect).not.toHaveBeenCalled();
    expect(page.type).toBe(LoginSessionReload);
    expect(page.props.target).toBe('/favorites');
  },
);
