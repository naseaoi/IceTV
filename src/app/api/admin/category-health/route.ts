import { unstable_rethrow } from 'next/navigation';
import { NextRequest, NextResponse } from 'next/server';

import { isGuardFailure, requireAdmin } from '@/lib/api-auth';
import { getCategoryHealthReport } from '@/lib/category-health.server';
import { NO_STORE_HEADERS } from '@/lib/http-cache';
import { resourceLimitResponse } from '@/lib/server-resource-errors';
import {
  checkSourceCategory,
  SourceCategoryError,
} from '@/lib/source-category.server';

export const runtime = 'nodejs';

function failure(error: unknown) {
  unstable_rethrow(error);
  const limited = resourceLimitResponse(error);
  if (limited) return limited;
  if (error instanceof SourceCategoryError) {
    return NextResponse.json(
      { error: error.message },
      { status: error.status, headers: NO_STORE_HEADERS },
    );
  }
  console.error('Category health request failed', error);
  return NextResponse.json(
    { error: '分类运行状态暂时不可用' },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

export async function GET(request: NextRequest) {
  try {
    const guard = await requireAdmin(request);
    if (isGuardFailure(guard)) {
      guard.response.headers.set('Cache-Control', 'no-store');
      return guard.response;
    }
    const rawDays = request.nextUrl.searchParams.get('days');
    const days = rawDays === null ? 7 : Number(rawDays);
    if (
      (rawDays !== null && !/^\d+$/.test(rawDays)) ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > 30
    ) {
      return NextResponse.json(
        { error: 'days 须为 1 至 30 的整数' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(await getCategoryHealthReport(days), {
      headers: NO_STORE_HEADERS,
    });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const guard = await requireAdmin(request);
    if (isGuardFailure(guard)) {
      guard.response.headers.set('Cache-Control', 'no-store');
      return guard.response;
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: '请求体须为有效 JSON' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      !('query' in body) ||
      typeof body.query !== 'string'
    ) {
      return NextResponse.json(
        { error: '缺少或无效的 query 参数' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      await checkSourceCategory(body.query, request.signal),
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return failure(error);
  }
}
