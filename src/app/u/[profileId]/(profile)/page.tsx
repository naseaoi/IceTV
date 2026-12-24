import ProfilePageClient from '@/features/profile/ProfilePageClient';
import { getInitialProfileView } from '@/lib/user-profile.server';

export default async function ProfilePage({
  params,
}: {
  params: Promise<{ profileId: string }>;
}) {
  const { profileId } = await params;
  const initial = await getInitialProfileView(profileId);
  return (
    <ProfilePageClient
      key={profileId}
      profileId={profileId}
      initialProfile={initial?.profile}
      initialViewerId={initial?.viewerId}
    />
  );
}
