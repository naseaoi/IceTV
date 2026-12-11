import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie, getSignatureData } from '@/lib/auth.server';
import { db } from '@/lib/db';
import { getOwnerUsername } from '@/lib/env.server';
import { NO_STORE_HEADERS } from '@/lib/http-cache';
import { verifyAuthSignature } from '@/lib/signing-secret.server';
import { normalizeUsername } from '@/lib/username';

export const runtime = 'nodejs';

type SessionReason =
  | 'ok'
  | 'missing_cookie'
  | 'session_expired'
  | 'session_revoked'
  | 'invalid_signature'
  | 'missing_signature'
  | 'missing_username'
  | 'user_not_found'
  | 'user_banned'
  | 'server_error';

async function sessionResponse(
  authenticated: boolean,
  reason: SessionReason,
  username?: string,
  role?: 'owner' | 'admin' | 'user',
) {
  const profile =
    authenticated && username ? await db.ensureUserProfile(username) : null;
  return NextResponse.json(
    {
      profileId: profile?.profile_id ?? null,
      nickname: profile?.nickname ?? null,
      avatarSeed: profile?.avatar_seed ?? null,
      level: profile ? (profile.level ?? 1) : null,
      authenticated,
      reason,
      username: username || null,
      role: role || null,
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

export async function GET(request: NextRequest) {
  try {
    const ownerUsername = getOwnerUsername();
    const authInfo = getAuthInfoFromCookie(request);

    if (!authInfo) {
      return await sessionResponse(false, 'missing_cookie');
    }
    if (!authInfo.username) {
      return await sessionResponse(false, 'missing_username');
    }

    if (!authInfo.signature) {
      return await sessionResponse(
        false,
        'missing_signature',
        authInfo.username,
      );
    }

    if (!authInfo.expiresAt || Date.now() > authInfo.expiresAt) {
      return await sessionResponse(false, 'session_expired', authInfo.username);
    }

    const isValidSignature = await verifyAuthSignature(
      getSignatureData(
        'account',
        authInfo.expiresAt,
        authInfo.username,
        authInfo.sessionKey,
      ),
      authInfo.signature,
    );

    if (!isValidSignature) {
      return await sessionResponse(
        false,
        'invalid_signature',
        authInfo.username,
      );
    }

    const username = normalizeUsername(authInfo.username);
    const sessionAccess = await db.getUserSessionAccess(username);
    if (
      sessionAccess &&
      (authInfo.sessionKey ?? '') !== sessionAccess.sessionKey
    ) {
      return await sessionResponse(false, 'session_revoked', username);
    }
    if (authInfo.username === ownerUsername) {
      return await sessionResponse(true, 'ok', authInfo.username, 'owner');
    }

    const user = sessionAccess?.access;

    if (!user) {
      return await sessionResponse(false, 'user_not_found', username);
    }

    if (user.banned) {
      return await sessionResponse(false, 'user_banned', username);
    }

    return await sessionResponse(
      true,
      'ok',
      username,
      user.role === 'admin' ? 'admin' : 'user',
    );
  } catch (error) {
    console.error('会话检查失败:', error);
    return NextResponse.json(
      {
        authenticated: false,
        reason: 'server_error',
        username: null,
        role: null,
      },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
