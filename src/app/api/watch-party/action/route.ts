import type { NextRequest } from 'next/server';

import { handleParty } from '@/features/watch-party/lib/party-api.server';

export const runtime = 'nodejs';

export function POST(request: NextRequest) {
  return handleParty(request, 'action');
}
