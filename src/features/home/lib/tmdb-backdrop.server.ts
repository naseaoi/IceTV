import 'server-only';

import { createSharedServerCache } from '@/lib/shared-server-cache';
import { fetchTmdbJson, getTmdbApiKey } from '@/lib/tmdb.server';
import { isValidTmdbImagePath } from '@/lib/tmdb-image';

export interface TmdbBackdropInput {
  doubanId: string;
  title: string;
  year: string;
  type: 'movie' | 'tv';
}

type TmdbRecord = Record<string, unknown>;

function record(value: unknown): value is TmdbRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function records(data: unknown, field: string): TmdbRecord[] {
  if (!record(data) || !Array.isArray(data[field])) {
    throw new Error('Invalid TMDB response');
  }
  return data[field].filter(record);
}

function normalizeTitle(value: unknown): string {
  return typeof value === 'string'
    ? value
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\s\p{P}\p{S}]/gu, '')
    : '';
}

function yearOf(value: unknown): number | undefined {
  return typeof value === 'string' && /^\d{4}(?:-|$)/.test(value)
    ? Number(value.slice(0, 4))
    : undefined;
}

export function matchTmdbResult(
  input: TmdbBackdropInput,
  results: TmdbRecord[],
): TmdbRecord | undefined {
  const title = normalizeTitle(input.title);
  const year = yearOf(input.year);
  const candidates = results.filter(
    (item) => Number.isSafeInteger(item.id) && Number(item.id) > 0,
  );
  const sameTitle = (item: TmdbRecord) => {
    const titles =
      input.type === 'movie'
        ? [item.title, item.original_title]
        : [item.name, item.original_name];
    return (
      Boolean(title) && titles.some((value) => normalizeTitle(value) === title)
    );
  };
  const resultYear = (item: TmdbRecord) =>
    yearOf(input.type === 'movie' ? item.release_date : item.first_air_date);
  return (
    candidates.find((item) => {
      const candidateYear = resultYear(item);
      return (
        sameTitle(item) &&
        (year === undefined ||
          (candidateYear !== undefined && Math.abs(candidateYear - year) <= 1))
      );
    }) ??
    (year === undefined
      ? undefined
      : candidates.find((item) => resultYear(item) === year))
  );
}

export function pickTmdbBackdrop(
  images: TmdbRecord[],
  fallback: unknown,
): string | null {
  const valid = images.filter(
    (image) =>
      isValidTmdbImagePath(image.file_path) &&
      typeof image.width === 'number' &&
      image.width >= 1280 &&
      typeof image.height === 'number' &&
      image.height > 0 &&
      image.width / image.height >= 1.6 &&
      image.width / image.height <= 1.9,
  );
  const score = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  valid.sort(
    (a, b) =>
      Number(b.iso_639_1 === null) - Number(a.iso_639_1 === null) ||
      score(b.vote_average) - score(a.vote_average) ||
      score(b.vote_count) - score(a.vote_count),
  );
  return (
    (valid[0]?.file_path as string | undefined) ??
    (isValidTmdbImagePath(fallback) ? fallback : null)
  );
}

const DAY = 24 * 60 * 60 * 1000;
const backdrops = createSharedServerCache<{ path: string | null }>({
  name: 'home-tmdb-backdrop-v1',
  maxSize: 512,
  maxWeightBytes: 256 * 1024,
  freshMs: 7 * DAY,
  staleMs: 30 * DAY,
  getTtl: ({ path }) =>
    path
      ? { freshMs: 7 * DAY, staleMs: 30 * DAY }
      : { freshMs: 2 * DAY, staleMs: 0 },
});

export async function getTmdbBackdrop(
  input: TmdbBackdropInput,
): Promise<string | null> {
  const key = await getTmdbApiKey();
  if (!key) return null;
  const result = await backdrops.getOrLoad(
    `${input.type}:${input.doubanId}`,
    async () => {
      const params: Record<string, string> = {
        query: input.title,
        language: 'zh-CN',
      };
      const year = yearOf(input.year);
      if (year !== undefined)
        params[
          input.type === 'movie'
            ? 'primary_release_year'
            : 'first_air_date_year'
        ] = String(year);
      const search = await fetchTmdbJson(`search/${input.type}`, key, params);
      const matched = matchTmdbResult(input, records(search, 'results'));
      if (!matched) return { path: null };
      const images = await fetchTmdbJson(
        `${input.type}/${matched.id}/images`,
        key,
        { include_image_language: 'null,zh,en' },
      );
      return {
        path: pickTmdbBackdrop(
          records(images, 'backdrops'),
          matched.backdrop_path,
        ),
      };
    },
  );
  return result.path;
}
