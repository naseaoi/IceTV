export const TMDB_IMAGE_SIZES = ['w300', 'w780', 'w1280'] as const;
export type TmdbImageSize = (typeof TMDB_IMAGE_SIZES)[number];

export function isValidTmdbImagePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    /^\/[A-Za-z0-9_-]+\.(jpg|png|webp)$(?![\s\S])/.test(path)
  );
}

export function isValidTmdbImageSize(size: string): size is TmdbImageSize {
  return TMDB_IMAGE_SIZES.some((allowed) => allowed === size);
}

export function buildTmdbImageUrl(path: string, size: TmdbImageSize): string {
  if (!isValidTmdbImagePath(path) || !isValidTmdbImageSize(size)) return '';
  return `/api/tmdb-image/${size}${path}`;
}
