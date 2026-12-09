import { getBangumiCalendarData } from '@/features/bangumi/lib/bangumi';
import { isUsableBangumiCalendarData } from '@/features/bangumi/lib/bangumi-normalize';
import { DOUBAN_PAGE_SIZE } from '@/features/douban/lib/grid-layout';
import { getServerCacheBudget } from '@/lib/cache-budget-profile';
import { getPublicConfig } from '@/lib/config';
import { fetchDoubanData } from '@/lib/douban';
import { processDoubanImageUrl } from '@/lib/douban-image-url';
import { readServerDoubanImageProxyType } from '@/lib/douban-image-url.server';
import { filterDoubanCategoryItems } from '@/lib/douban-normalize';
import { buildDoubanRecentHotUrl } from '@/lib/douban-upstream-url';
import { createSharedServerCache } from '@/lib/shared-server-cache';
import { getTmdbApiKey } from '@/lib/tmdb.server';
import { DoubanItem } from '@/lib/types';

import { HomeInitialData } from './home.types';
import { HOME_RECOMMENDATION_REVALIDATE_SECONDS } from './home-cache';
import {
  type HomeHeroItem,
  HERO_BACKDROP_CANDIDATE_LIMIT,
  HERO_ITEM_LIMIT,
  HERO_MIN_BACKDROP_ITEMS,
  isBackdropHero,
  parseDoubanCardSubtitle,
  pickHomeHeroItems,
} from './home-hero';
import { getTmdbBackdrop } from './tmdb-backdrop.server';

interface DoubanCategoryApiResponse {
  items: Array<{
    id: string;
    title: string;
    card_subtitle: string;
    episodes_info?: string;
    pic: {
      large: string;
      normal: string;
    };
    rating: {
      value: number;
    };
  }>;
}

const homeRecommendations = createSharedServerCache<DoubanCategoryApiResponse>({
  name: 'home-douban-v1',
  ...getServerCacheBudget('douban-route'),
  freshMs: HOME_RECOMMENDATION_REVALIDATE_SECONDS * 1000,
  staleMs: HOME_RECOMMENDATION_REVALIDATE_SECONDS * 1000,
});

const HERO_INTRO_MAX_LENGTH = 300;
const HOME_UPSTREAM_WAIT_MS = 800;

const heroIntros = createSharedServerCache<string>({
  name: 'home-douban-intro-v1',
  ...getServerCacheBudget('douban-route'),
  freshMs: 24 * 60 * 60 * 1000,
  staleMs: 6 * 24 * 60 * 60 * 1000,
});

interface RecentHotItem extends DoubanItem {
  subtitle: string;
  episodesInfo: string;
}

async function getServerDoubanRecentHot(params: {
  kind: 'movie' | 'tv';
  category: string;
  type: string;
  imageProxyType: string;
  limit?: number;
  start?: number;
}): Promise<RecentHotItem[]> {
  const {
    kind,
    category,
    type,
    imageProxyType,
    // 与分类页同一页大小：首页结果会预填为分类第一页，续取从这里接上
    limit = DOUBAN_PAGE_SIZE,
    start = 0,
  } = params;
  const target = buildDoubanRecentHotUrl({
    kind,
    category,
    type,
    start,
    limit,
  });
  const doubanData = await homeRecommendations.getOrLoad(target, () =>
    fetchDoubanData<DoubanCategoryApiResponse>(target, { cache: 'no-store' }),
  );

  return filterDoubanCategoryItems(doubanData.items).map((item) => ({
    id: item.id,
    title: item.title,
    poster: processDoubanImageUrl(
      item.pic?.normal || item.pic?.large || '',
      imageProxyType,
    ),
    rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
    year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
    subtitle: item.card_subtitle || '',
    episodesInfo: item.episodes_info || '',
  }));
}

function toDoubanItem({ id, title, poster, rate, year }: RecentHotItem) {
  return { id, title, poster, rate, year };
}

function loadHeroIntroDetail(target: string) {
  return fetchDoubanData<{ intro?: string }>(target, {
    cache: 'no-store',
  }).then((detail) =>
    (detail.intro || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, HERO_INTRO_MAX_LENGTH),
  );
}

// 首屏整页共用一个短暂预算：共享缓存命中即刻返回，冷启动回源超时则本次留空，加载在后台继续写缓存
async function waitWithinBudget<T>(
  task: Promise<T>,
  deadline: number,
): Promise<T | undefined> {
  if (Date.now() >= deadline) {
    return Promise.race([task, Promise.resolve(undefined)]).catch(
      () => undefined,
    );
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(
      () => resolve(undefined),
      Math.max(0, deadline - Date.now()),
    );
  });
  try {
    return await Promise.race([task, timeout]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function getHeroIntro(
  item: { id: string; type?: string },
  deadline: number,
): Promise<string | undefined> {
  if (!/^\d+$/.test(item.id)) return undefined;
  const kind = item.type === 'movie' ? 'movie' : 'tv';
  const target = `https://m.douban.com/rexxar/api/v2/${kind}/${item.id}`;
  return (
    (await waitWithinBudget(
      heroIntros.getOrLoad(target, () => loadHeroIntroDetail(target)),
      deadline,
    )) || undefined
  );
}

async function buildHeroItems(
  hotMovies: RecentHotItem[],
  hotTvShows: RecentHotItem[],
  deadline: number,
): Promise<HomeHeroItem[]> {
  const candidates = pickHomeHeroItems(
    hotMovies,
    hotTvShows,
    HERO_BACKDROP_CANDIDATE_LIMIT,
  );
  const resolved = candidates.map(() => false);
  const paths: Array<string | undefined> = candidates.map(() => undefined);
  const intros = new Map<string, Promise<string | undefined>>();
  const loadIntro = (item: (typeof candidates)[number]) => {
    if (!intros.has(item.id)) intros.set(item.id, getHeroIntro(item, deadline));
  };
  // 前五个候选即海报版式的入选条目，先取简介，横图超时退回海报时不缺简介
  candidates.slice(0, HERO_ITEM_LIMIT).forEach(loadIntro);
  let finishSelection!: () => void;
  const selectionReady = new Promise<void>((resolve) => {
    finishSelection = resolve;
  });
  const allBackdrops = Promise.all(
    candidates.map(async (item, index) => {
      paths[index] =
        (await waitWithinBudget(
          getTmdbBackdrop({
            doubanId: item.id,
            title: item.title,
            year: item.year,
            type: item.type === 'movie' ? 'movie' : 'tv',
          }),
          deadline,
        )) || undefined;
      resolved[index] = true;
      // 已完成的有序前缀达到门槛后，其中前五个必定入选；简介与后续横图并行。
      const firstPending = resolved.indexOf(false);
      const prefix = candidates
        .slice(0, firstPending < 0 ? candidates.length : firstPending)
        .filter((_, i) => paths[i])
        .slice(0, HERO_ITEM_LIMIT);
      if (prefix.length >= HERO_MIN_BACKDROP_ITEMS) prefix.forEach(loadIntro);
      if (prefix.length === HERO_ITEM_LIMIT) finishSelection();
    }),
  );
  // 前五部已确定时直接交付，后续候选继续在后台预热。
  await Promise.race([allBackdrops, selectionReady]);
  const withBackdrops = candidates
    .flatMap((item, i) => (paths[i] ? [{ ...item, backdrop: paths[i] }] : []))
    .slice(0, HERO_ITEM_LIMIT);
  const picked =
    withBackdrops.length >= HERO_MIN_BACKDROP_ITEMS
      ? withBackdrops
      : pickHomeHeroItems(hotMovies, hotTvShows);
  return Promise.all(
    picked.map(async ({ subtitle, episodesInfo, ...item }) => {
      loadIntro({ ...item, subtitle, episodesInfo });
      return {
        ...item,
        ...parseDoubanCardSubtitle(subtitle),
        episodesInfo: episodesInfo || undefined,
        intro: await intros.get(item.id),
      };
    }),
  );
}

// 最近一次下发的 Hero 版式，供路由加载骨架选用；进程内记录，尚未下发过时按是否配置 TMDB 推测
let lastHeroBackdrop: boolean | undefined;

export async function predictHomeHeroBackdrop(): Promise<boolean> {
  return lastHeroBackdrop ?? Boolean(await getTmdbApiKey());
}

export async function getHomeInitialData(): Promise<HomeInitialData> {
  const deadline = Date.now() + HOME_UPSTREAM_WAIT_MS;
  const publicConfig = await getPublicConfig();
  const imageProxyType = await readServerDoubanImageProxyType(
    publicConfig.DoubanImageProxyType,
  );
  // 超时为 undefined、回源失败为空列表，两者都留给客户端补齐
  const loadRecentHot = (
    params: Pick<
      Parameters<typeof getServerDoubanRecentHot>[0],
      'kind' | 'category' | 'type'
    >,
  ) =>
    waitWithinBudget(
      getServerDoubanRecentHot({ ...params, imageProxyType }).catch(
        () => [] as RecentHotItem[],
      ),
      deadline,
    );
  const moviesTask = loadRecentHot({
    kind: 'movie',
    category: '热门',
    type: '全部',
  });
  const tvTask = loadRecentHot({ kind: 'tv', category: 'tv', type: 'tv' });
  const heroTask = Promise.all([moviesTask, tvTask]).then(([movies, tv]) =>
    movies && tv ? buildHeroItems(movies, tv, deadline) : [],
  );
  const [
    hotMovies,
    hotTvShows,
    hotVarietyShows,
    bangumiCalendarData,
    heroItems,
  ] = await Promise.all([
    moviesTask,
    tvTask,
    loadRecentHot({ kind: 'tv', category: 'show', type: 'show' }),
    waitWithinBudget(getBangumiCalendarData(), deadline).then((data) =>
      data && isUsableBangumiCalendarData(data) ? data : [],
    ),
    heroTask,
  ]);
  if (heroItems.length > 0) lastHeroBackdrop = isBackdropHero(heroItems);

  return {
    hotMovies: (hotMovies ?? []).map(toDoubanItem),
    hotTvShows: (hotTvShows ?? []).map(toDoubanItem),
    hotVarietyShows: (hotVarietyShows ?? []).map(toDoubanItem),
    bangumiCalendarData,
    // 电影或剧集未赶上预算时由客户端拿到完整列表后再挑，避免 Hero 只含另一类
    heroItems,
  };
}
