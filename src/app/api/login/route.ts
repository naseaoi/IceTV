import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

import { db } from '@/lib/db';
import { getOwnerPassword, getOwnerUsername } from '@/lib/env.server';
import { seedListCountCookies } from '@/lib/list-count-seed.server';
import {
  generateAuthCookie,
  recordLoginActivity,
  setAuthCookies,
} from '@/lib/login-session.server';
import { verifyPassword } from '@/lib/password';
import { normalizeUsername } from '@/lib/username';

export const runtime = 'nodejs';

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, Buffer.alloc(bufA.length));
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_USER_MAX_ATTEMPTS = 30;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const LOGIN_MAP_MAX_SIZE = 10000;
const DUMMY_PASSWORD_HASH =
  '$2b$10$J4vvp7o4hU/dCA4bL.lkUOp3ln9qAhmtTN81BNVvFa1afAhuOnBA2';

type LoginAttemptState = {
  failCount: number;
  windowStart: number;
  lockedUntil: number;
};

const loginAttempts = new Map<string, LoginAttemptState>();

function getTrustedProxyCount(): number {
  const raw = Number.parseInt(process.env.TRUSTED_PROXY_COUNT || '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function getClientIp(req: NextRequest): string {
  const forwardedFor = req.headers.get('x-forwarded-for');
  const trustedProxyCount = getTrustedProxyCount();

  if (trustedProxyCount > 0 && forwardedFor) {
    const parts = forwardedFor
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    const index = parts.length - trustedProxyCount;
    if (index >= 0 && parts[index]) {
      return parts[index];
    }
  }

  const realIp =
    req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip');
  if (realIp) {
    return realIp.trim();
  }

  if (forwardedFor) {
    return forwardedFor.split(',')[0]?.trim() || 'unknown';
  }

  return 'unknown';
}

type AttemptBucket = {
  key: string;
  maxAttempts: number;
};

function getAttemptBuckets(
  req: NextRequest,
  username?: string,
): AttemptBucket[] {
  const buckets: AttemptBucket[] = [
    {
      key: `ip:${getClientIp(req)}:${username || 'anonymous'}`,
      maxAttempts: LOGIN_MAX_ATTEMPTS,
    },
  ];

  if (username) {
    buckets.push({
      key: `user:${username}`,
      maxAttempts: LOGIN_USER_MAX_ATTEMPTS,
    });
  }

  return buckets;
}

function getLockRemainingMs(state: LoginAttemptState, now: number): number {
  return Math.max(0, state.lockedUntil - now);
}

function getRateLimitState(
  req: NextRequest,
  username?: string,
): {
  blocked: boolean;
  retryAfterSec?: number;
  buckets: AttemptBucket[];
} {
  const now = Date.now();
  const buckets = getAttemptBuckets(req, username);
  let retryAfterSec: number | undefined;

  for (const bucket of buckets) {
    const state = loginAttempts.get(bucket.key);
    if (!state) {
      continue;
    }

    const lockRemainingMs = getLockRemainingMs(state, now);
    if (lockRemainingMs > 0) {
      retryAfterSec = Math.max(
        retryAfterSec ?? 0,
        Math.ceil(lockRemainingMs / 1000),
      );
      continue;
    }

    if (now - state.windowStart > LOGIN_WINDOW_MS) {
      loginAttempts.delete(bucket.key);
    }
  }

  return {
    blocked: retryAfterSec !== undefined,
    retryAfterSec,
    buckets,
  };
}

function markLoginFailure(buckets: AttemptBucket[]): void {
  const now = Date.now();

  // 容量保护：超限时清理过期条目，仍超限则丢弃最旧条目
  if (loginAttempts.size >= LOGIN_MAP_MAX_SIZE) {
    const expiredKeys: string[] = [];
    loginAttempts.forEach((s, k) => {
      if (
        now - s.windowStart > LOGIN_WINDOW_MS &&
        getLockRemainingMs(s, now) <= 0
      ) {
        expiredKeys.push(k);
      }
    });
    expiredKeys.forEach((k) => loginAttempts.delete(k));

    // 仍超限：按插入顺序删除最旧的 10%
    if (loginAttempts.size >= LOGIN_MAP_MAX_SIZE) {
      const toDelete = Math.max(1, Math.floor(loginAttempts.size * 0.1));
      let deleted = 0;
      const keysToRemove: string[] = [];
      loginAttempts.forEach((_, k) => {
        if (deleted < toDelete) {
          keysToRemove.push(k);
          deleted++;
        }
      });
      keysToRemove.forEach((k) => loginAttempts.delete(k));
    }
  }

  for (const bucket of buckets) {
    const state = loginAttempts.get(bucket.key);
    if (!state || now - state.windowStart > LOGIN_WINDOW_MS) {
      loginAttempts.set(bucket.key, {
        failCount: 1,
        windowStart: now,
        lockedUntil: 0,
      });
      continue;
    }

    state.failCount += 1;
    if (state.failCount >= bucket.maxAttempts) {
      state.lockedUntil = now + LOGIN_LOCK_MS;
    }
    loginAttempts.set(bucket.key, state);
  }
}

function clearLoginFailures(buckets: AttemptBucket[]): void {
  buckets.forEach((bucket) => loginAttempts.delete(bucket.key));
}

export async function POST(req: NextRequest) {
  try {
    const ownerUsername = getOwnerUsername();
    const ownerPassword = getOwnerPassword();

    const body = (await req.json()) as { username?: string; password?: string };
    const usernameInput =
      typeof body.username === 'string'
        ? normalizeUsername(body.username)
        : undefined;
    const rateLimitState = getRateLimitState(req, usernameInput);
    if (rateLimitState.blocked) {
      return NextResponse.json(
        {
          ok: false,
          error: `尝试次数过多，请在 ${rateLimitState.retryAfterSec} 秒后重试`,
          retryAfter: rateLimitState.retryAfterSec,
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(rateLimitState.retryAfterSec || 60),
          },
        },
      );
    }

    const rawUsername = body.username;
    const username =
      typeof rawUsername === 'string' ? normalizeUsername(rawUsername) : '';
    const { password } = body;

    if (!username) {
      return NextResponse.json({ error: '用户名不能为空' }, { status: 400 });
    }
    if (!password || typeof password !== 'string') {
      return NextResponse.json({ error: '密码不能为空' }, { status: 400 });
    }

    if (
      typeof rawUsername === 'string' &&
      safeEqual(rawUsername, ownerUsername) &&
      safeEqual(password, ownerPassword)
    ) {
      const response = NextResponse.json({ ok: true });
      const sessionAccess = await db.getUserSessionAccess(username);
      const authPayload = await generateAuthCookie(
        'owner',
        rawUsername,
        sessionAccess!.sessionKey,
      );
      setAuthCookies(response, req, authPayload);
      clearLoginFailures(rateLimitState.buckets);
      await Promise.all([
        recordLoginActivity(username),
        seedListCountCookies(response, username),
      ]);

      return response;
    } else if (
      typeof rawUsername === 'string' &&
      safeEqual(rawUsername, ownerUsername)
    ) {
      markLoginFailure(rateLimitState.buckets);
      return NextResponse.json({ error: '用户名或密码错误' }, { status: 401 });
    }

    try {
      // 先取会话密钥再验密码：改密事务同时轮换密钥，旧密码在改密并发中通过时
      // 拿到的必是旧密钥，签出的会话随即被 Guard 拒绝。
      const sessionAccess = await db.getUserSessionAccess(username);
      const pass = sessionAccess
        ? await db.verifyUser(username, password)
        : (await verifyPassword(password, DUMMY_PASSWORD_HASH)).match;
      if (!pass || !sessionAccess) {
        markLoginFailure(rateLimitState.buckets);
        return NextResponse.json(
          { error: '用户名或密码错误' },
          { status: 401 },
        );
      }

      const user = sessionAccess.access;
      if (user.banned) {
        return NextResponse.json(
          {
            error: '账号已被封禁，请联系管理员',
            code: 'USER_BANNED',
            accountStatus: 'banned',
          },
          { status: 403 },
        );
      }

      const response = NextResponse.json({ ok: true });
      const authPayload = await generateAuthCookie(
        user.role === 'admin' ? 'admin' : 'user',
        username,
        sessionAccess.sessionKey,
      );
      setAuthCookies(response, req, authPayload);
      clearLoginFailures(rateLimitState.buckets);
      await Promise.all([
        recordLoginActivity(username),
        seedListCountCookies(response, username),
      ]);

      return response;
    } catch (err) {
      console.error('数据库验证失败', err);
      return NextResponse.json(
        { error: '登录暂时不可用，请稍后重试' },
        { status: 500 },
      );
    }
  } catch (error) {
    console.error('登录接口异常', error);
    return NextResponse.json({ error: '服务器错误' }, { status: 500 });
  }
}
