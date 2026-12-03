export interface DoubanSubject {
  rate: number | null;
  directors: string[];
  actors: string[];
  duration: string;
  region: string;
  types: string[];
  episodesCount: number | null;
  shortComment: { content: string; author: string } | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseNames(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const names = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const name = item.trim();
    if (!name || name.length > 40) continue;
    names.add(name);
    if (names.size === limit) break;
  }
  return [...names];
}

function parseText(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function parseNumber(value: unknown): number {
  return typeof value === 'string' || typeof value === 'number'
    ? Number(value)
    : NaN;
}

export function parseDoubanSubject(data: unknown): DoubanSubject | null {
  if (!isRecord(data) || !isRecord(data.subject)) return null;
  const subject = data.subject;
  const rate = parseNumber(subject.rate);
  const episodesCount = parseNumber(subject.episodes_count);
  const comment = isRecord(subject.short_comment)
    ? subject.short_comment
    : null;
  const content = parseText(comment?.content, 200);

  return {
    rate: Number.isFinite(rate) && rate > 0 && rate <= 10 ? rate : null,
    directors: parseNames(subject.directors, 3),
    actors: parseNames(subject.actors, 10),
    duration: parseText(subject.duration, 40),
    region: parseText(subject.region, 40),
    types: parseNames(subject.types, 6),
    episodesCount:
      Number.isInteger(episodesCount) && episodesCount > 0
        ? episodesCount
        : null,
    shortComment: content
      ? { content, author: parseText(comment?.author, 40) }
      : null,
  };
}
