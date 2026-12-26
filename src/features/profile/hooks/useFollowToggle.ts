import { type Dispatch, type SetStateAction, useRef, useState } from 'react';

import { setFollowing } from '@/lib/profile.client';
import type { UserProfileView } from '@/lib/types';
import { getErrorMessage, isAbortError } from '@/lib/user-facing-error';

/** 切换关注：先更新界面，失败回滚并通过 onError 反馈。 */
export function useFollowToggle(
  profile: UserProfileView | null,
  setProfile: Dispatch<SetStateAction<UserProfileView | null>>,
  onError: (message: string) => void,
) {
  const [busy, setBusy] = useState(false);
  const following = useRef(false);

  async function toggleFollow() {
    if (!profile || following.current) return;
    following.current = true;
    setBusy(true);
    const previous = profile;
    setProfile({
      ...profile,
      isFollowing: !profile.isFollowing,
      followerCount: Math.max(
        0,
        profile.followerCount + (profile.isFollowing ? -1 : 1),
      ),
    });
    try {
      const result = await setFollowing(
        profile.profileId,
        !previous.isFollowing,
      );
      setProfile(
        (current) =>
          current && {
            ...current,
            isFollowing: result.following,
            followerCount: result.followerCount,
          },
      );
    } catch (error) {
      setProfile(previous);
      if (!isAbortError(error))
        onError(getErrorMessage(error, '操作失败，请稍后重试'));
    } finally {
      following.current = false;
      setBusy(false);
    }
  }

  return { busy, toggleFollow };
}
