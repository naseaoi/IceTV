import type { ApiSite } from '@/lib/config';
import { createAnimeOverlapRecorder } from '@/lib/search-anime-overlap.server';
import type { SearchResult } from '@/lib/types';

const site = (key: string, api: string): ApiSite =>
  ({ key, name: key, api, detail: '' }) as ApiSite;

const giri = site('giri', 'https://anime.girigirilove.icu');
const xifan = site('xifan', 'https://next.xifanacg.com');
const normalA = site('a', 'https://a.example.com/api.php/provide/vod');
const normalB = site('b', 'https://b.example.com/api.php/provide/vod');

const result = (type_name: string, extra: Partial<SearchResult> = {}) =>
  ({ id: '1', title: 't', type_name, class: '', ...extra }) as SearchResult;

function lastLog(spy: jest.SpyInstance) {
  const [tag, payload] = spy.mock.calls.at(-1) as [string, string];
  expect(tag).toBe('[search.anime-overlap]');
  return JSON.parse(payload) as Record<string, number | null>;
}

describe('createAnimeOverlapRecorder', () => {
  let warn: jest.SpyInstance;
  let clock: number;
  const now = () => clock;

  beforeEach(() => {
    clock = 1000;
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => warn.mockRestore());

  it('skips searches without both anime-only and general sources', () => {
    expect(createAnimeOverlapRecorder([normalA, normalB], now)).toBeNull();
    expect(createAnimeOverlapRecorder([giri, xifan], now)).toBeNull();
  });

  it('records hits and timings without the query', () => {
    const recorder = createAnimeOverlapRecorder(
      [giri, xifan, normalA, normalB],
      now,
    );
    clock = 1300;
    recorder?.onResult(giri, [result('TV')]);
    clock = 1500;
    recorder?.onResult(normalA, [result('剧情片')]);
    clock = 1800;
    recorder?.onResult(normalB, [result('电影'), result('日韩动漫')]);
    clock = 2000;
    recorder?.onError(xifan);
    recorder?.finish();

    expect(lastLog(warn)).toEqual({
      normalSources: 2,
      normalHit: 2,
      normalAnime: 1,
      normalFailed: 0,
      normalAnimeFirstMs: 800,
      normalDoneMs: 800,
      animeSources: 2,
      animeHit: 1,
      animeFailed: 1,
      animeFirstMs: 300,
    });
  });

  it('does not treat manju or empty results as anime hits', () => {
    const recorder = createAnimeOverlapRecorder([giri, normalA, normalB], now);
    recorder?.onResult(giri, []);
    recorder?.onResult(normalA, [result('漫剧', { class: '动漫' })]);
    clock = 1400;
    recorder?.onError(normalB);
    recorder?.finish();

    expect(lastLog(warn)).toMatchObject({
      normalHit: 1,
      normalAnime: 0,
      normalFailed: 1,
      normalAnimeFirstMs: null,
      normalDoneMs: 400,
      animeHit: 0,
      animeFirstMs: null,
    });
  });
});
