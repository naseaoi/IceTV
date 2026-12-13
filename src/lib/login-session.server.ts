import 'server-only';

import { NextRequest, NextResponse } from 'next/server';

import {
  type AuthCookiePayload,
  generateSignature,
  getSessionExpiresAt,
  getSignatureData,
  isSecureRequest,
} from '@/lib/auth.server';
import { db } from '@/lib/db';
import { clearListCountCookiesOnResponse } from '@/lib/list-count-cookies';
import { getAuthSigningSecret } from '@/lib/signing-secret.server';
type AuthRole = 'owner' | 'admin' | 'user';

type LoginAuthCookiePayload = AuthCookiePayload & {
  role: AuthRole;
  signature: string;
  expiresAt: number;
  sessionType: 'account';
};

export function safeLoginRedirect(
  value: string | string[] | null | undefined,
): string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    /[\\\u0000- ]/.test(value)
  )
    return '/';
  const url = new URL(value, 'http://local');
  if (url.origin !== 'http://local' || url.pathname.startsWith('//'))
    return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}

export async function recordLoginActivity(username: string): Promise<void> {
  try {
    await db.recordUserActivity(username, Date.now());
  } catch (err) {
    console.error('记录登录时间失败', err);
  }
}

export function setAuthCookies(
  response: NextResponse,
  req: NextRequest,
  authData: LoginAuthCookiePayload,
): void {
  const expires = new Date(authData.expiresAt);
  const secure = isSecureRequest(req);

  response.cookies.set('auth', encodeURIComponent(JSON.stringify(authData)), {
    path: '/',
    expires,
    sameSite: 'lax',
    httpOnly: true,
    secure,
  });

  response.cookies.set(
    'auth_meta',
    encodeURIComponent(
      JSON.stringify({
        username: authData.username,
        role: authData.role,
      }),
    ),
    {
      path: '/',
      expires,
      sameSite: 'lax',
      httpOnly: false,
      secure,
    },
  );

  // 计数快照不区分账号，换账号登录时清掉上一位用户的条数
  clearListCountCookiesOnResponse(response);
}

export async function generateAuthCookie(
  role: AuthRole,
  username: string,
  sessionKey: string,
): Promise<LoginAuthCookiePayload> {
  const expiresAt = getSessionExpiresAt();
  const signatureData = getSignatureData(
    'account',
    expiresAt,
    username,
    sessionKey,
  );
  const signature = await generateSignature(
    signatureData,
    getAuthSigningSecret(),
  );

  return {
    role,
    username,
    signature,
    expiresAt,
    sessionType: 'account',
    ...(sessionKey ? { sessionKey } : {}),
  };
}
