import { parsePlayPagePath } from '@/features/play/lib/playPageUrl';

interface ReadonlySearchParams {
  get(name: string): string | null;
}

// 已知播放源的入口从第一帧起渲染播放器外壳，其余先显示整页搜索进度。
// 播放页与路由 loading 共用此判断；只读地址、不读会话存储，硬加载时服务端与水合首帧才一致。
// 聚合组只有一条时由入口写成 singleSource，prefer 一律走搜索进度
export function startsInPlayerShell(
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
