/** @jest-environment node */

import type { NextRequest, NextResponse } from 'next/server';

import { installCryptoPolyfill } from '@/app/api/test-utils/crypto-polyfill';
import {
  generateSignature,
  getSignatureData,
  verifySignature,
} from '@/lib/auth.server';
import { proxy } from '@/proxy';

const AUTH_SECRET = 'auth-secret-with-at-least-32-chars';

installCryptoPolyfill();

type CookieCall = {
  name: string;
  value: string;
  options: { expires?: Date };
};

type MockResponse = NextResponse & { cookieCalls: CookieCall[] };

function createMockResponse() {
  const cookieCalls: CookieCall[] = [];
  return {
    cookieCalls,
    cookies: {
      set(name: string, value: string, options: { expires?: Date }) {
        cookieCalls.push({ name, value, options });
      },
    },
  };
}

jest.mock('next/server', () => ({
  NextResponse: {
    next: () => createMockResponse(),
  },
}));

function createRequest(cookieValue?: string): NextRequest {
  return {
    cookies: {
      get: (name: string) =>
        name === 'auth' && cookieValue !== undefined
          ? { name, value: cookieValue }
          : undefined,
      has: () => false,
    },
    nextUrl: { protocol: 'http:' },
    headers: { get: () => null },
  } as unknown as NextRequest;
}

async function buildAuthCookie(
  secret: string,
  expiresAt: number,
  sessionKey?: string,
): Promise<string> {
  const signature = await generateSignature(
    getSignatureData('account', expiresAt, 'alice', sessionKey),
    secret,
  );

  return encodeURIComponent(
    JSON.stringify({
      username: 'alice',
      role: 'user',
      signature,
      expiresAt,
      sessionType: 'account',
      ...(sessionKey ? { sessionKey } : {}),
    }),
  );
}

function parseAuthCookie(value: string): {
  signature: string;
  expiresAt: number;
  username: string;
} {
  return JSON.parse(decodeURIComponent(value));
}

const HOUR_MS = 60 * 60 * 1000;
const ORIGINAL_ENV = {
  AUTH_SECRET: process.env.AUTH_SECRET,
  ICETV_PASSWORD: process.env.ICETV_PASSWORD,
  AUTH_SESSION_TTL_HOURS: process.env.AUTH_SESSION_TTL_HOURS,
};

describe('proxy middleware session handling', () => {
  beforeEach(() => {
    process.env.AUTH_SECRET = AUTH_SECRET;
    process.env.ICETV_PASSWORD = 'owner-pass';
    delete process.env.AUTH_SESSION_TTL_HOURS;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    Object.entries(ORIGINAL_ENV).forEach(([key, value]) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    });
  });

  it('keeps AUTH_SECRET-signed session without touching cookies', async () => {
    const cookie = await buildAuthCookie(
      AUTH_SECRET,
      Date.now() + 30 * 24 * HOUR_MS,
    );

    const response = (await proxy(createRequest(cookie))) as MockResponse;

    expect(response.cookieCalls).toHaveLength(0);
  });

  it('refreshes near-expiry session with AUTH_SECRET signature', async () => {
    const cookie = await buildAuthCookie(AUTH_SECRET, Date.now() + HOUR_MS);

    const response = (await proxy(createRequest(cookie))) as MockResponse;

    const authCall = response.cookieCalls.find((call) => call.name === 'auth');
    expect(authCall).toBeDefined();
    const refreshed = parseAuthCookie(authCall!.value);
    expect(refreshed.expiresAt).toBeGreaterThan(Date.now() + HOUR_MS);
    await expect(
      verifySignature(
        getSignatureData('account', refreshed.expiresAt, 'alice'),
        refreshed.signature,
        AUTH_SECRET,
      ),
    ).resolves.toBe(true);
  });

  it('clears cookies when signature is invalid', async () => {
    const expiresAt = Date.now() + HOUR_MS;
    const cookie = encodeURIComponent(
      JSON.stringify({
        username: 'alice',
        role: 'user',
        signature: 'deadbeef',
        expiresAt,
        sessionType: 'account',
      }),
    );

    const response = (await proxy(createRequest(cookie))) as MockResponse;

    const names = response.cookieCalls.map((call) => call.name);
    expect(names).toEqual(expect.arrayContaining(['auth', 'auth_meta']));
    response.cookieCalls.forEach((call) => {
      expect(call.value).toBe('');
      expect(call.options.expires?.getTime()).toBe(0);
    });
  });

  it.each([AUTH_SECRET, undefined])(
    'clears owner-password-signed cookies when AUTH_SECRET is %s',
    async (secret) => {
      if (secret) process.env.AUTH_SECRET = secret;
      else delete process.env.AUTH_SECRET;
      const cookie = await buildAuthCookie('owner-pass', Date.now() + HOUR_MS);

      const response = (await proxy(createRequest(cookie))) as MockResponse;

      expect(response.cookieCalls.map((call) => call.name)).toEqual(
        expect.arrayContaining(['auth', 'auth_meta']),
      );
      response.cookieCalls.forEach((call) => {
        expect(call.value).toBe('');
        expect(call.options.expires?.getTime()).toBe(0);
      });
    },
  );
});

it('按日续期并保留原会话密钥', async () => {
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  const previousSecret = process.env.AUTH_SECRET;
  const previousTtl = process.env.AUTH_SESSION_TTL_HOURS;
  process.env.AUTH_SECRET = AUTH_SECRET;
  delete process.env.AUTH_SESSION_TTL_HOURS;
  try {
    const expiresAt = now + 30 * 24 * HOUR_MS;
    const cookie = await buildAuthCookie(
      AUTH_SECRET,
      expiresAt,
      'revocable-key',
    );
    clock.mockReturnValue(now + 24 * HOUR_MS - 1);
    expect(
      ((await proxy(createRequest(cookie))) as MockResponse).cookieCalls,
    ).toHaveLength(0);
    clock.mockReturnValue(now + 24 * HOUR_MS);
    const response = (await proxy(createRequest(cookie))) as MockResponse;
    const refreshed = JSON.parse(
      decodeURIComponent(
        response.cookieCalls.find((call) => call.name === 'auth')!.value,
      ),
    );
    expect(refreshed.sessionKey).toBe('revocable-key');
    expect(refreshed.expiresAt).toBe(expiresAt + 24 * HOUR_MS);
    expect(
      await verifySignature(
        getSignatureData(
          'account',
          refreshed.expiresAt,
          'alice',
          'revocable-key',
        ),
        refreshed.signature,
        AUTH_SECRET,
      ),
    ).toBe(true);
  } finally {
    clock.mockRestore();
    if (previousSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = previousSecret;
    if (previousTtl === undefined) delete process.env.AUTH_SESSION_TTL_HOURS;
    else process.env.AUTH_SESSION_TTL_HOURS = previousTtl;
  }
});
