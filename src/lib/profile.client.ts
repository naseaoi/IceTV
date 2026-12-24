import { fetchWithAuth } from '@/lib/db.client.internal';
import type {
  FavoriteWatchStatus,
  FollowListPage,
  LibraryVisibility,
  ProfileShowcaseItem,
  PublicFavoritePage,
  PublicUserRef,
  PublicVideoReviewPage,
  UserProfileView,
} from '@/lib/types';
import { DisplayableError, getHttpErrorMessage } from '@/lib/user-facing-error';

export const PROFILE_REQUIRED_EVENT = 'auth:profile-required';
export const PROFILE_UPDATED_EVENT = 'profile:updated';
export type MyProfile = PublicUserRef & {
  suggestedNickname?: string | null;
  libraryVisibility: LibraryVisibility;
  bio: string | null;
  showcase: ProfileShowcaseItem[];
  watchTimePublic: boolean;
  guestVisible: boolean;
};

export async function socialRequest<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  let response = await fetch(url, { ...init, credentials: 'same-origin' });
  let data = await response.json().catch(() => null);
  if (response.status === 403 && data?.code === 'NICKNAME_REQUIRED') {
    window.dispatchEvent(new Event(PROFILE_REQUIRED_EVENT));
    throw new DisplayableError(
      typeof data.error === 'string' ? data.error : '请先设置昵称',
      { status: response.status, code: data.code },
    );
  }
  // 其余 401/403 视为会话可能失效（封禁、删号），交给统一鉴权恢复；社交写接口均幂等，可重放
  if (response.status === 401 || response.status === 403) {
    response = await fetchWithAuth(url, init);
    data = await response.json().catch(() => null);
  }
  if (!response.ok)
    throw new DisplayableError(
      typeof data?.error === 'string'
        ? data.error
        : getHttpErrorMessage(response.status, '请求失败，请稍后重试'),
      {
        status: response.status,
        code: typeof data?.code === 'string' ? data.code : undefined,
      },
    );
  if (!data) throw new DisplayableError('服务器响应异常，请稍后重试');
  return data as T;
}

export function getMyProfile() {
  return socialRequest<MyProfile>('/api/profile');
}
export async function updateProfile(input: {
  nickname?: string;
  avatarSeed?: string | null;
  libraryVisibility?: LibraryVisibility;
  bio?: string;
  showcaseKeys?: string[];
  watchTimePublic?: boolean;
  guestVisible?: boolean;
}) {
  const profile = await socialRequest<MyProfile>('/api/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT));
  return profile;
}
// 本标签页内已知的公开评价数；个人主页资料返回前（含路由 loading）按它渲染评价骨架条数
const knownPublicReviewCounts = new Map<string, number>();

export function getKnownPublicReviewCount(profileId: string): number | null {
  return knownPublicReviewCounts.get(profileId) ?? null;
}

export function rememberPublicReviewCount(profileId: string, count: number) {
  knownPublicReviewCounts.set(profileId, count);
}

export async function getUserProfile(profileId: string) {
  const view = await socialRequest<UserProfileView>(
    `/api/users/${encodeURIComponent(profileId)}`,
  );
  rememberPublicReviewCount(profileId, view.publicReviewCount);
  return view;
}
function userPageUrl(profileId: string, kind: string, cursor?: string | null) {
  return `/api/users/${encodeURIComponent(profileId)}/${kind}?${new URLSearchParams(cursor ? { cursor } : {})}`;
}
export function getUserReviews(profileId: string, cursor?: string | null) {
  return socialRequest<PublicVideoReviewPage>(
    userPageUrl(profileId, 'reviews', cursor),
  );
}
export function getUserFavorites(
  profileId: string,
  cursor?: string | null,
  filter: 'all' | FavoriteWatchStatus = 'all',
) {
  return socialRequest<PublicFavoritePage>(
    `${userPageUrl(profileId, 'favorites', cursor)}&filter=${filter}`,
  );
}
export function getUserFollows(
  profileId: string,
  type: 'followers' | 'following',
  cursor?: string | null,
) {
  return socialRequest<FollowListPage>(
    `${userPageUrl(profileId, 'follows', cursor)}&type=${type}`,
  );
}
export function setFollowing(profileId: string, following: boolean) {
  return socialRequest<{ following: boolean; followerCount: number }>(
    following
      ? '/api/follows'
      : `/api/follows?${new URLSearchParams({ profileId })}`,
    {
      method: following ? 'PUT' : 'DELETE',
      ...(following
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profileId }),
          }
        : {}),
    },
  );
}
