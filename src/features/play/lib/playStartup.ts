import { parsePlayPagePath } from '@/features/play/lib/playPageUrl';

interface ReadonlySearchParams {
  get(name: string): string | null;
}

function readInitialAggregateGroupLength() {
  if (typeof window === 'undefined') return 0;

  try {
    const raw = window.sessionStorage.getItem('aggregate_group');
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

// 已知播放源的入口从第一帧起渲染播放器外壳，其余先显示整页搜索进度。
// 播放页与路由 loading 共用同一判断，导航提交时的骨架才与页面首帧一致
export function startsInPlayerShell(
  searchParams: ReadonlySearchParams,
  pathname: string | null,
): boolean {
  if (searchParams.get('singleSource') === 'true') return true;
  if (searchParams.get('directStart') === 'true') return true;

  const needPrefer = searchParams.get('prefer') === 'true';
  if (needPrefer) return readInitialAggregateGroupLength() === 1;

  const { source, id } = readPlayTarget(searchParams, pathname);
  return Boolean(source && id);
}

// 短地址的源与 ID 在路径里，旧地址在查询参数里
export function readPlayTarget(
  searchParams: ReadonlySearchParams,
  pathname: string | null,
): { source: string; id: string } {
  const pathTarget = pathname ? parsePlayPagePath(pathname) : null;
  return {
    source: pathTarget?.source || searchParams.get('source') || '',
    id: pathTarget?.id || searchParams.get('id') || '',
  };
}
