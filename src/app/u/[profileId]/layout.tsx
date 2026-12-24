import { ReactNode } from 'react';

import { ProfileAccessGate } from '@/features/profile/ProfileAccessGate';
import { isProfileGuestVisible } from '@/lib/user-profile.server';

export default async function ProfileLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ profileId: string }>;
}) {
  const { profileId } = await params;
  return (
    <ProfileAccessGate guestVisible={await isProfileGuestVisible(profileId)}>
      {children}
    </ProfileAccessGate>
  );
}
