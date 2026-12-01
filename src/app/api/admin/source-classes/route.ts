import { unstable_rethrow } from 'next/navigation';
import { NextRequest, NextResponse } from 'next/server';

import { isGuardFailure, requireAdmin } from '@/lib/api-auth';
import { resourceLimitResponse } from '@/lib/server-resource-errors';
import {
  getAdminSourceClasses,
  SourceCategoryError,
} from '@/lib/source-category.server';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const user = await requireAdmin(request);
    if (isGuardFailure(user)) return user.response;
    return NextResponse.json(
      await getAdminSourceClasses(request.nextUrl.searchParams.get('source')),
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
    console.error('无法读取该源的分类', error);
    return NextResponse.json({ error: '无法读取该源的分类' }, { status: 502 });
  }
}
