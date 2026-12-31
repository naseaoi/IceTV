import 'server-only';

import type { ApiSite } from '@/lib/config';
import type { LazyEpisodeKind } from '@/lib/lazy-episodes';
import type { SourceCategoryPage, SourceClass } from '@/lib/source-category';
import type { SearchResult } from '@/lib/types';

import {
  getDetailFromGanfan,
  isGanfanSource,
  resolveGanfanEpisodeUrlByPath,
  searchFromGanfan,
} from './ganfan';
import {
  getDetailFromGirigiri,
  isGirigiriSource,
  resolveGirigiriEpisodePlayUrlByPath,
  searchFromGirigiri,
} from './giri';
import {
  getDetailFromJinpai,
  isJinpaiSource,
  resolveJinpaiEpisodeUrlByPath,
  searchFromJinpai,
} from './jinpai';
import {
  getDetailFromOlevod,
  isOlevodSource,
  searchFromOlevod,
} from './olevod';
import { getDetailFromPpnix, isPpnixSource, searchFromPpnix } from './ppnix';
import {
  getDetailFromXgcartoon,
  isXgcartoonSource,
  resolveXgcartoonEpisodeUrlByPath,
  searchFromXgcartoon,
} from './xgcartoon';
import {
  getDetailFromXifan,
  isXifanSource,
  resolveXifanEpisodeUrlByPath,
  searchFromXifan,
} from './xifan';
import {
  getDetailFromXingya,
  isXingyaSource,
  listXingyaCategoryPage,
  listXingyaClasses,
  resolveXingyaEpisodeUrlByPath,
  searchFromXingya,
} from './xingya';

export interface SpecialSourceAdapter {
  omitSeasonInSearch?: boolean;
  matches: (site: ApiSite) => boolean;
  search: (
    site: ApiSite,
    query: string,
    signal?: AbortSignal,
  ) => Promise<SearchResult[]>;
  detail?: (site: ApiSite, id: string) => Promise<SearchResult>;
  categories?: {
    listClasses: (
      site: ApiSite,
      signal?: AbortSignal,
    ) => Promise<SourceClass[]>;
    listPage: (
      site: ApiSite,
      typeId: number,
      page: number,
      signal?: AbortSignal,
    ) => Promise<SourceCategoryPage>;
  };
  episode?: {
    kind: LazyEpisodeKind;
    resolve: (
      site: ApiSite,
      path: string,
      signal?: AbortSignal,
    ) => Promise<string | null>;
  };
  // 允许 quick 跳过详情等待；候选仍须通过字段完整性与媒体地址检查。
  canStartFromSearch: boolean;
}

// 每个客户端 kind 都必须注册同名适配器及解析器，纯搜索适配器无需逐集解析。
type SpecialSourceRegistry = Record<string, SpecialSourceAdapter> & {
  [Kind in LazyEpisodeKind]: SpecialSourceAdapter & {
    episode: NonNullable<SpecialSourceAdapter['episode']> & { kind: Kind };
  };
};

export const specialSourceAdapters = {
  ganfan: {
    matches: isGanfanSource,
    search: searchFromGanfan,
    detail: getDetailFromGanfan,
    episode: { kind: 'ganfan', resolve: resolveGanfanEpisodeUrlByPath },
    canStartFromSearch: false,
  },
  jinpai: {
    matches: isJinpaiSource,
    search: searchFromJinpai,
    detail: getDetailFromJinpai,
    episode: { kind: 'jinpai', resolve: resolveJinpaiEpisodeUrlByPath },
    canStartFromSearch: false,
  },
  giri: {
    omitSeasonInSearch: true,
    matches: isGirigiriSource,
    search: searchFromGirigiri,
    detail: getDetailFromGirigiri,
    episode: { kind: 'giri', resolve: resolveGirigiriEpisodePlayUrlByPath },
    canStartFromSearch: false,
  },
  xgcartoon: {
    matches: isXgcartoonSource,
    search: searchFromXgcartoon,
    detail: getDetailFromXgcartoon,
    episode: { kind: 'xgcartoon', resolve: resolveXgcartoonEpisodeUrlByPath },
    canStartFromSearch: false,
  },
  xifan: {
    omitSeasonInSearch: true,
    matches: isXifanSource,
    search: searchFromXifan,
    detail: getDetailFromXifan,
    episode: { kind: 'xifan', resolve: resolveXifanEpisodeUrlByPath },
    canStartFromSearch: false,
  },
  xingya: {
    matches: isXingyaSource,
    search: searchFromXingya,
    detail: getDetailFromXingya,
    categories: {
      listClasses: listXingyaClasses,
      listPage: listXingyaCategoryPage,
    },
    episode: { kind: 'xingya', resolve: resolveXingyaEpisodeUrlByPath },
    canStartFromSearch: false,
  },
  olevod: {
    omitSeasonInSearch: true,
    matches: isOlevodSource,
    search: searchFromOlevod,
    detail: getDetailFromOlevod,
    canStartFromSearch: false,
  },
  ppnix: {
    matches: isPpnixSource,
    search: searchFromPpnix,
    detail: getDetailFromPpnix,
    canStartFromSearch: false,
  },
} satisfies SpecialSourceRegistry;

export function getSourceSearchKeyword(
  adapter: SpecialSourceAdapter | undefined,
  query: string,
): string {
  if (!adapter?.omitSeasonInSearch) return query;
  const title = query.replace(
    /第[零〇一二三四五六七八九十百千万两兩\d]+季$/u,
    '',
  );
  return title === query ? query : title.trimEnd() || query;
}

export function getSpecialSourceAdapter(
  site: ApiSite,
): SpecialSourceAdapter | undefined {
  return Object.values(specialSourceAdapters).find((adapter) =>
    adapter.matches(site),
  );
}
