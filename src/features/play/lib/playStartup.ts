import { parsePlayPagePath } from '@/features/play/lib/playPageUrl';

interface ReadonlySearchParams {
  get(name: string): string | null;
}

// 只读地址、不读会话存储，保证路由回退与页面首帧的加载文案一致。
// 聚合组只有一条时由入口写成 singleSource，prefer 仍需搜索选源。
export function hasStartupSource(
  searchParams: ReadonlySearchParams,
  pathname: string | null,
): boolean {
  if (searchParams.get('singleSource') === 'true') return true;
  if (searchParams.get('directStart') === 'true') return true;

  if (searchParams.get('prefer') === 'true') return false;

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
