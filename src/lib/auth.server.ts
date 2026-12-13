import 'server-only';

import { NextRequest } from 'next/server';

export type AuthRole = 'owner' | 'admin' | 'user';

export type AuthCookiePayload = {
  username?: string;
  signature?: string;
  expiresAt?: number;
  role?: AuthRole;
  sessionType?: 'account';
  sessionKey?: string;
};

const SESSION_HOUR_MS = 60 * 60 * 1000;
const DEFAULT_SESSION_TTL_HOURS = 24 * 30;
const PERMANENT_SESSION_EXPIRES_AT = Date.parse('2099-12-31T23:59:59.999Z');

// Secure 只跟随实际协议：浏览器拒收普通 HTTP（localhost 除外）下的 Secure Cookie，
// 按环境强制会让 http://IP:端口 访问登录后仍是游客。
// 转发头可被客户端伪造，但只影响伪造者自己的 Cookie，因此无需 TRUSTED_PROXY_COUNT 把关。
export function isSecureRequest(request: NextRequest): boolean {
  return (
    request.nextUrl.protocol === 'https:' ||
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https'
  );
}

export function getAuthInfoFromCookie(
  request: NextRequest,
): AuthCookiePayload | null {
  const authCookie = request.cookies.get('auth');

  if (!authCookie) {
    return null;
  }

  return parseAuthCookieValue(authCookie.value);
}

export function parseAuthCookieValue(value: string): AuthCookiePayload | null {
  try {
    const decoded = decodeURIComponent(value);
    const authData = JSON.parse(decoded);
    return authData;
  } catch {
    return null;
  }
}

export function getSessionExpiresAt(now: number = Date.now()): number {
  const ttlHoursRaw = process.env.AUTH_SESSION_TTL_HOURS;

  if (!ttlHoursRaw || ttlHoursRaw.trim() === '') {
    return now + DEFAULT_SESSION_TTL_HOURS * SESSION_HOUR_MS;
  }

  const ttlHours = Number(ttlHoursRaw);
  if (!Number.isFinite(ttlHours) || ttlHours <= 0) {
    console.warn('AUTH_SESSION_TTL_HOURS 无效，使用默认会话时长');
    return now + DEFAULT_SESSION_TTL_HOURS * SESSION_HOUR_MS;
  }

  return now + Math.max(1, ttlHours) * SESSION_HOUR_MS;
}

export function getSignatureData(
  sessionType: AuthCookiePayload['sessionType'],
  expiresAt: number,
  username?: string,
  sessionKey?: string,
): string {
  if (sessionType !== 'account') {
    throw new Error('账号会话类型无效');
  }

  if (!username) {
    throw new Error('账号会话缺少用户名');
  }

  // 空密钥兼容升级前的 Cookie；用户名禁止冒号，附加密钥后的格式仍无歧义。
  return sessionKey
    ? `${username}:${expiresAt}:${sessionKey}`
    : `${username}:${expiresAt}`;
}

export function shouldRefreshSession(
  currentExpiresAt: number,
  nextExpiresAt: number,
  now: number = Date.now(),
): boolean {
  if (nextExpiresAt <= currentExpiresAt) {
    return false;
  }

  if (nextExpiresAt >= PERMANENT_SESSION_EXPIRES_AT) {
    return currentExpiresAt < PERMANENT_SESSION_EXPIRES_AT;
  }

  const nextTtlMs = nextExpiresAt - now;
  const refreshThresholdMs = Math.min(24 * SESSION_HOUR_MS, nextTtlMs / 3);

  return nextExpiresAt - currentExpiresAt >= refreshThresholdMs;
}

let _cachedSecret: string | null = null;
let _cachedKey: CryptoKey | null = null;
let _cachedSigningSecret: string | null = null;
let _cachedSigningKey: CryptoKey | null = null;

async function getCachedKey(secret: string): Promise<CryptoKey> {
  if (_cachedKey && _cachedSecret === secret) {
    return _cachedKey;
  }
  const keyData = new TextEncoder().encode(secret);
  _cachedKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  _cachedSecret = secret;
  return _cachedKey;
}

async function getCachedSigningKey(secret: string): Promise<CryptoKey> {
  if (_cachedSigningKey && _cachedSigningSecret === secret) {
    return _cachedSigningKey;
  }

  const keyData = new TextEncoder().encode(secret);
  _cachedSigningKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  _cachedSigningSecret = secret;

  return _cachedSigningKey;
}

export async function generateSignature(
  data: string,
  secret: string,
): Promise<string> {
  const messageData = new TextEncoder().encode(data);
  const key = await getCachedSigningKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, messageData);

  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifySignature(
  data: string,
  signature: string,
  secret: string,
): Promise<boolean> {
  const messageData = new TextEncoder().encode(data);

  try {
    const key = await getCachedKey(secret);

    const signatureBuffer = new Uint8Array(
      signature.match(/.{1,2}/g)?.map((byte) => parseInt(byte, 16)) || [],
    );

    return await crypto.subtle.verify(
      'HMAC',
      key,
      signatureBuffer,
      messageData,
    );
  } catch {
    return false;
  }
}
