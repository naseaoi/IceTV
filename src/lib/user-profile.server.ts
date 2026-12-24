import 'server-only';

import { cookies } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import { NextRequest, NextResponse } from 'next/server';

import { InvalidFavoriteLibraryQuery } from '@/features/favorites/lib/library-storage';
import { isGuardFailure, requireActiveUser } from '@/lib/api-auth';
import { getServerAuthSession } from '@/lib/auth-session.server';
import { isFavoriteWatchStatus } from '@/lib/catalog-favorites';
import { getClientIp } from '@/lib/client-ip';
import { db } from '@/lib/db';
import { FixedWindowRateLimiter } from '@/lib/fixed-window-rate-limit';
import { LINUXDO_NAME_ATTEMPTS, linuxDoNameSuffix } from '@/lib/oauth-identity';
import { NicknameTakenError } from '@/lib/review-social-storage';
import type {
  IStorage,
  ProfileShowcaseItem,
  PublicFavoriteItem,
  UserProfile,
  UserProfileView,
} from '@/lib/types';
import {
  FULL_LIBRARY_VISIBILITY,
  libraryVisibilityScope,
  NICKNAME_MAX_LENGTH,
  ProfileValidationError,
  validateAvatarSeed,
  validateBio,
  validateGuestVisible,
  validateLibraryVisibility,
  validateNickname,
  validateShowcaseKeys,
  validateWatchTimePublic,
} from '@/lib/user-profile';
import { normalizeUsername } from '@/lib/username';
import { ReviewValidationError } from '@/lib/video-reviews';

const nicknameLimiter = new FixedWindowRateLimiter(30, 60_000);

export function socialJson(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export function socialFailure(error: unknown) {
  if (error instanceof NicknameTakenError)
    return socialJson({ error: '昵称已被使用' }, 409);
  if (
    error instanceof ReviewValidationError ||
    error instanceof ProfileValidationError ||
    error instanceof InvalidFavoriteLibraryQuery
  )
    return socialJson({ error: error.message }, 400);
  console.error('用户社交操作失败', error);
  return socialJson({ error: '操作失败，请稍后重试' }, 500);
}

export async function socialBody(
  request: NextRequest,
): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await request.json();
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new ReviewValidationError('请求体必须为有效 JSON 对象');
  }
}

export async function requireNickname(
  username: string,
): Promise<NextResponse | null> {
  const profile = await db.ensureUserProfile(normalizeUsername(username));
  return profile.nickname
    ? null
    : socialJson({ error: '请先设置昵称', code: 'NICKNAME_REQUIRED' }, 403);
}

function ownProfile(profile: UserProfile, showcase: ProfileShowcaseItem[]) {
  return {
    bio: profile.bio ?? null,
    showcase,
    watchTimePublic: profile.watch_time_public ?? false,
    guestVisible: profile.guest_visible ?? false,
    profileId: profile.profile_id,
    nickname: profile.nickname,
    avatarSeed: profile.avatar_seed,
    level: profile.level ?? 1,
    libraryVisibility: profile.favorites_public,
  };
}

async function suggestLinuxDoNickname(
  username: string,
): Promise<string | null> {
  const identity = await db.getUserOAuthIdentity(username);
  if (identity?.provider !== 'linuxdo') return null;
  const base = Array.from(
    identity.providerUsername
      .normalize('NFKC')
      .trim()
      .replace(/[^\p{L}\p{N}_\-·]/gu, ''),
  ).slice(0, NICKNAME_MAX_LENGTH);
  try {
    validateNickname(base.join(''));
  } catch (error) {
    if (error instanceof ProfileValidationError) return null;
    throw error;
  }
  for (let attempt = 0; attempt < LINUXDO_NAME_ATTEMPTS; attempt++) {
    const suffix = linuxDoNameSuffix(attempt);
    const candidate =
      base.slice(0, NICKNAME_MAX_LENGTH - suffix.length).join('') + suffix;
    if (await db.isNicknameAvailable(candidate, username)) return candidate;
  }
  return null;
}

export async function handleProfile(request: NextRequest) {
  try {
    const guard = await requireActiveUser(request);
    if (isGuardFailure(guard)) return guard.response;
    if (request.method === 'GET') {
      const profile = await db.ensureUserProfile(guard.username);
      return socialJson({
        ...ownProfile(profile, await db.getProfileShowcase(guard.username)),
        suggestedNickname: profile.nickname
          ? null
          : await suggestLinuxDoNickname(guard.username),
      });
    }
    const body = await socialBody(request);
    if (
      body.nickname === undefined &&
      body.favoritesPublic === undefined &&
      body.libraryVisibility === undefined &&
      body.avatarSeed === undefined &&
      body.bio === undefined &&
      body.showcaseKeys === undefined &&
      body.watchTimePublic === undefined &&
      body.guestVisible === undefined
    )
      throw new ReviewValidationError('请提供要修改的资料');
    const patch: Parameters<IStorage['updateUserProfile']>[1] = {};
    if (body.bio !== undefined) patch.bio = validateBio(body.bio);
    if (body.showcaseKeys !== undefined)
      patch.showcaseKeys = validateShowcaseKeys(body.showcaseKeys);
    if (body.watchTimePublic !== undefined)
      patch.watchTimePublic = validateWatchTimePublic(body.watchTimePublic);
    if (body.guestVisible !== undefined)
      patch.guestVisible = validateGuestVisible(body.guestVisible);
    if (body.nickname !== undefined)
      patch.nickname = validateNickname(body.nickname, {
        allowReserved: guard.role === 'owner',
      }).nickname;
    if (body.avatarSeed !== undefined)
      patch.avatarSeed = validateAvatarSeed(body.avatarSeed);
    if (body.libraryVisibility !== undefined) {
      patch.libraryVisibility = validateLibraryVisibility(
        body.libraryVisibility,
      );
    } else if (body.favoritesPublic !== undefined) {
      if (typeof body.favoritesPublic !== 'boolean')
        throw new ReviewValidationError('收藏公开状态必须为布尔值');
      patch.libraryVisibility = body.favoritesPublic ? 1 : 0;
    }
    return socialJson(
      ownProfile(
        await db.updateUserProfile(guard.username, patch),
        await db.getProfileShowcase(guard.username),
      ),
    );
  } catch (error) {
    return socialFailure(error);
  }
}

export async function handleNicknameAvailability(request: NextRequest) {
  try {
    const verdict = nicknameLimiter.check(getClientIp(request));
    if (!verdict.allowed)
      return NextResponse.json(
        { error: '检测过于频繁，请稍后再试' },
        {
          status: 429,
          headers: {
            'Cache-Control': 'no-store',
            'Retry-After': String(verdict.retryAfterSeconds),
          },
        },
      );
    const guard = await requireActiveUser(request);
    const signedIn = !isGuardFailure(guard);
    let nickname: string;
    try {
      nickname = validateNickname(
        request.nextUrl.searchParams.get('nickname'),
        { allowReserved: signedIn && guard.role === 'owner' },
      ).nickname;
    } catch (error) {
      if (error instanceof ProfileValidationError)
        return socialJson({ available: false, error: error.message });
      throw error;
    }
    const available = await db.isNicknameAvailable(
      nickname,
      signedIn ? guard.username : undefined,
    );
    return socialJson(
      available
        ? { available: true }
        : { available: false, error: '昵称已被使用' },
    );
  } catch (error) {
    return socialFailure(error);
  }
}

export type ProfileRouteContext = { params: Promise<{ profileId: string }> };

// 登录 Guard 未通过时按游客放行对游客可见的主页，封禁账号与页面会话一致，同样视为游客；
// 未开放与不存在一律返回 null，由调用方沿用 Guard 的响应，避免探测账号
export async function getGuestVisibleProfile(
  profileId: string,
): Promise<UserProfile | null> {
  const profile = await db.getUserProfileById(profileId);
  return profile?.guest_visible ? profile : null;
}

// 供路由门禁判断；读取失败按不可见处理，仍走登录提示
export async function isProfileGuestVisible(
  profileId: string,
): Promise<boolean> {
  try {
    return (await db.getUserProfileById(profileId))?.guest_visible === true;
  } catch (error) {
    console.error('读取主页游客可见状态失败', error);
    return false;
  }
}

// 资料内容因访客而异，附带 viewerId 供客户端识别登录态是否已变化。
// 个人主页首屏预取资料，骨架即可按公开评价数渲染；失败返回 null，由客户端照常请求并展示错误
export async function getInitialProfileView(
  profileId: string,
): Promise<{ profile: UserProfileView; viewerId: string | null } | null> {
  try {
    const cookieStore = await cookies();
    const session = await getServerAuthSession(cookieStore.get('auth')?.value);
    if (session.status === 'error') return null;
    const viewer = session.status === 'authenticated' ? session.username : null;
    const profile = await db.getUserProfileById(profileId);
    if (!profile || (viewer === null && !profile.guest_visible)) return null;
    const view = await db.getUserProfileView(profile.username, viewer);
    return (
      view && {
        profile: view,
        viewerId: session.status === 'authenticated' ? session.profileId : null,
      }
    );
  } catch (error) {
    unstable_rethrow(error);
    console.error('预取个人主页资料失败:', error);
    return null;
  }
}

export async function handlePublicUser(
  request: NextRequest,
  context: ProfileRouteContext,
  section: 'profile' | 'reviews' | 'favorites' | 'follows' = 'profile',
) {
  try {
    const guard = await requireActiveUser(request);
    const { profileId } = await context.params;
    let profile: UserProfile | null;
    let viewer: string | null = null;
    if (isGuardFailure(guard)) {
      // 关注名单里的用户没有同意对游客公开，始终要求登录
      profile =
        section === 'follows' ? null : await getGuestVisibleProfile(profileId);
      if (!profile) return guard.response;
    } else {
      viewer = guard.username;
      profile = await db.getUserProfileById(profileId);
      if (!profile) return socialJson({ error: '用户不存在' }, 404);
    }
    const cursor = request.nextUrl.searchParams.get('cursor') || undefined;
    if (section === 'profile')
      return socialJson(await db.getUserProfileView(profile.username, viewer));
    if (section === 'reviews')
      return socialJson(
        await db.getUserPublicReviewPage(profile.username, viewer, cursor),
      );
    if (section === 'follows') {
      const type = request.nextUrl.searchParams.get('type');
      if (type !== 'followers' && type !== 'following')
        throw new ReviewValidationError('关注列表类型无效');
      return socialJson(
        await db.getUserFollowPage(profile.username, type, cursor),
      );
    }
    const isSelf =
      viewer !== null && profile.username === normalizeUsername(viewer);
    const libraryVisibility = isSelf
      ? FULL_LIBRARY_VISIBILITY
      : profile.favorites_public;
    const scope = libraryVisibilityScope(libraryVisibility);
    if (!scope.favorites)
      return socialJson({ hidden: true, libraryVisibility });
    const filter = request.nextUrl.searchParams.get('filter') ?? 'all';
    if (
      filter !== 'all' &&
      (!isFavoriteWatchStatus(filter) || !scope.watchStatus)
    )
      throw new ReviewValidationError('当前公开范围不支持此筛选');
    const page = await db.getFavoriteLibraryPage(profile.username, {
      query: '',
      filter: filter as 'all' | import('@/lib/types').FavoriteWatchStatus,
      sort: 'saved',
      cursor,
      profileScope: isSelf ? 'self' : 'public',
    });
    const items: PublicFavoriteItem[] = page.items.map(
      ({ key, favorite: f, watchStatus, myRating }) => ({
        key,
        title: f.title,
        year: f.year,
        cover: f.cover,
        source_name: f.source_name,
        total_episodes: f.total_episodes,
        search_title: f.search_title,
        save_time: f.save_time,
        ...(scope.watchStatus ? { watchStatus } : {}),
        ...(scope.rating ? { rating: myRating } : {}),
      }),
    );
    return socialJson({
      hidden: false,
      libraryVisibility,
      items,
      nextCursor: page.nextCursor,
    });
  } catch (error) {
    return socialFailure(error);
  }
}

export async function handleFollows(request: NextRequest) {
  try {
    const guard = await requireActiveUser(request);
    if (isGuardFailure(guard)) return guard.response;
    const nicknameFailure = await requireNickname(guard.username);
    if (nicknameFailure) return nicknameFailure;
    const profileId =
      request.method === 'DELETE'
        ? request.nextUrl.searchParams.get('profileId')
        : (await socialBody(request)).profileId;
    if (typeof profileId !== 'string' || !/^[A-Za-z0-9]{12}$/.test(profileId))
      throw new ReviewValidationError('用户标识无效');
    const profile = await db.getUserProfileById(profileId);
    if (!profile) return socialJson({ error: '用户不存在' }, 404);
    return socialJson(
      await db.setUserFollow(
        guard.username,
        profile.username,
        request.method === 'PUT',
      ),
    );
  } catch (error) {
    return socialFailure(error);
  }
}
