import type {
  PartyListing,
  PartyListingResponse,
} from '@/features/watch-party/types';
import { socialRequest } from '@/lib/profile.client';

export async function fetchPartyListings(
  signal: AbortSignal,
): Promise<PartyListing[]> {
  const { rooms } = await socialRequest<PartyListingResponse>(
    '/api/watch-party/rooms',
    { cache: 'no-store', signal },
  );
  return rooms;
}

export function closePartyAsAdmin(code: string): Promise<unknown> {
  return socialRequest('/api/watch-party/rooms/close', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
}
