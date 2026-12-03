export interface SourceClass {
  id: number;
  pid: number;
  name: string;
}

export interface SourceCategoryPage {
  items: {
    id: string;
    title: string;
    poster: string;
    year: string;
    episodes: number;
    remarks: string;
  }[];
  page: number;
  // 未知总页数的目录只承诺下一页存在，不代表总页数。
  pageCount: number;
}

export class SourceCategoryError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 502,
    message: string,
  ) {
    super(message);
    this.name = 'SourceCategoryError';
  }
}

export interface SourceCategoryQuery {
  sourceKey: string;
  typeId: number;
}

export function parseSourceCategoryQuery(
  query: string,
): SourceCategoryQuery | null {
  const separator = query.lastIndexOf(':');
  const sourceKey = query.slice(0, separator);
  const rawTypeId = query.slice(separator + 1);
  if (
    separator < 1 ||
    sourceKey.length > 64 ||
    !sourceKey.trim() ||
    !/^[1-9]\d*$/.test(rawTypeId)
  )
    return null;
  const typeId = Number(rawTypeId);
  return Number.isSafeInteger(typeId) ? { sourceKey, typeId } : null;
}

export function buildSourceCategoryQuery(
  sourceKey: string,
  typeId: number | string,
): string {
  const query = `${sourceKey}:${typeId}`;
  if (!parseSourceCategoryQuery(query)) throw new Error('源站分类参数格式错误');
  return query;
}
