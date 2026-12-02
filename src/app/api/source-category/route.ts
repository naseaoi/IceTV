import { unstable_rethrow } from 'next/navigation';
import { NextRequest, NextResponse } from 'next/server';

import { isGuardFailure, requireActiveUser } from '@/lib/api-auth';
import { resourceLimitResponse } from '@/lib/server-resource-errors';
import {
  getSourceCategory,
  SourceCategoryError,
} from '@/lib/source-category.server';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const user = await requireActiveUser(request);
    if (isGuardFailure(user)) return user.response;
    return NextResponse.json(
      await getSourceCategory(
        request.nextUrl.searchParams,
        user,
        request.signal,
      ),
      {
        headers: { 'Cache-Control': 'private, no-store' },
      },
    );
  } catch (error) {
    unstable_rethrow(error);
    const limited = resourceLimitResponse(error);
    if (limited) return limited;
    if (error instanceof SourceCategoryError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error('源站暂时不可用', error);
    return NextResponse.json({ error: '源站暂时不可用' }, { status: 502 });
  }
}
