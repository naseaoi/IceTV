/** @jest-environment node */
import { fetchTmdbJson, getTmdbApiKey } from '@/lib/tmdb.server';

import {
  getTmdbBackdrop,
  matchTmdbResult,
  pickTmdbBackdrop,
} from './tmdb-backdrop.server';

jest.mock('@/lib/tmdb.server', () => ({
  fetchTmdbJson: jest.fn(),
  getTmdbApiKey: jest.fn(),
}));
jest.mock('@/lib/db', () => ({ db: {} }));

const input = {
  doubanId: '1',
  title: '电影：Ａ',
  year: '2026',
  type: 'movie' as const,
};
const movie = (id: number, title: string, year: string) => ({
  id,
  title,
  release_date: `${year}-01-01`,
  backdrop_path: '/fallback.jpg',
});
const image = (
  path: string,
  language: string | null,
  vote = 5,
  count = 10,
  width = 1920,
  height = 1080,
) => ({
  file_path: path,
  iso_639_1: language,
  vote_average: vote,
  vote_count: count,
  width,
  height,
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getTmdbApiKey).mockResolvedValue('test-key');
});

describe('TMDB 匹配与选图', () => {
  it('优先标题归一化相同且年份相差一年以内，再回退同年份首项', () => {
    const results = [movie(1, '别名', '2026'), movie(2, '电 影 A', '2025')];
    expect(matchTmdbResult(input, results)?.id).toBe(2);
    expect(
      matchTmdbResult(input, [results[0], movie(3, '电影A', '2023')])?.id,
    ).toBe(1);
    expect(matchTmdbResult(input, [movie(3, '电影A', '2023')])).toBeUndefined();
  });
  it('无年份只认精确标题，同时支持原名与剧集字段', () => {
    expect(
      matchTmdbResult({ ...input, year: '' }, [movie(1, '其他', '2026')]),
    ).toBeUndefined();
    expect(
      matchTmdbResult({ ...input, year: '' }, [
        { ...movie(2, '其他', ''), original_title: '电影A' },
      ])?.id,
    ).toBe(2);
    expect(
      matchTmdbResult({ ...input, type: 'tv' }, [
        { id: 3, original_name: '电影Ａ', first_air_date: '2027-02-01' },
      ])?.id,
    ).toBe(3);
  });
  it('只取高清横图，优先无文字，再按评分与票数排序', () => {
    expect(
      pickTmdbBackdrop(
        [
          image('/text.jpg', 'zh', 10),
          image('/low.jpg', null, 10, 10, 800, 450),
          image('/portrait.jpg', null, 10, 10, 1500, 2000),
          image('/a.jpg', null, 7, 20),
          image('/b.jpg', null, 7, 30),
          image('/c.jpg', null, 6, 40),
        ],
        '/fallback.jpg',
      ),
    ).toBe('/b.jpg');
    expect(pickTmdbBackdrop([], '/fallback.jpg')).toBe('/fallback.jpg');
    expect(pickTmdbBackdrop([], '//evil.example/x.jpg')).toBeNull();
  });
});

describe('TMDB 共享缓存', () => {
  it('没有密钥时直接返回，之后配置密钥仍可加载', async () => {
    const work = { ...input, doubanId: 'no-key' };
    jest.mocked(getTmdbApiKey).mockResolvedValueOnce('');
    expect(await getTmdbBackdrop(work)).toBeNull();
    expect(fetchTmdbJson).not.toHaveBeenCalled();
    jest
      .mocked(fetchTmdbJson)
      .mockResolvedValueOnce({ results: [movie(1, '电影A', '2026')] })
      .mockResolvedValueOnce({ backdrops: [] });
    expect(await getTmdbBackdrop(work)).toBe('/fallback.jpg');
  });
  it('缓存成功与未匹配结果，类型与豆瓣 ID 分隔', async () => {
    const work = { ...input, doubanId: 'cache' };
    jest.mocked(fetchTmdbJson).mockResolvedValue({ results: [] });
    expect(await getTmdbBackdrop(work)).toBeNull();
    expect(await getTmdbBackdrop(work)).toBeNull();
    expect(fetchTmdbJson).toHaveBeenCalledTimes(1);
    await getTmdbBackdrop({ ...work, type: 'tv' });
    expect(fetchTmdbJson).toHaveBeenCalledTimes(2);
    expect(fetchTmdbJson).toHaveBeenLastCalledWith(
      'search/tv',
      'test-key',
      expect.objectContaining({ first_air_date_year: '2026' }),
    );
  });
  it('网络与异常正文失败不写负缓存', async () => {
    const work = { ...input, doubanId: 'error' };
    jest
      .mocked(fetchTmdbJson)
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce({ malformed: true })
      .mockResolvedValueOnce({ results: [movie(2, '电影A', '2026')] })
      .mockResolvedValueOnce({ backdrops: [] });
    await expect(getTmdbBackdrop(work)).rejects.toThrow('unavailable');
    await expect(getTmdbBackdrop(work)).rejects.toThrow(
      'Invalid TMDB response',
    );
    expect(await getTmdbBackdrop(work)).toBe('/fallback.jpg');
    expect(await getTmdbBackdrop(work)).toBe('/fallback.jpg');
    expect(fetchTmdbJson).toHaveBeenCalledTimes(4);
  });
  it('负缓存两天后重试，成功缓存七天后后台刷新', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const work = { ...input, doubanId: 'ttl' };
    jest.mocked(fetchTmdbJson).mockResolvedValueOnce({ results: [] });
    await getTmdbBackdrop(work);
    clock.mockReturnValue(1_000_000 + 2 * 86400000 + 1);
    jest
      .mocked(fetchTmdbJson)
      .mockResolvedValueOnce({ results: [movie(1, '电影A', '2026')] })
      .mockResolvedValueOnce({ backdrops: [] });
    expect(await getTmdbBackdrop(work)).toBe('/fallback.jpg');
    clock.mockReturnValue(1_000_000 + 9 * 86400000 + 2);
    jest.mocked(fetchTmdbJson).mockRejectedValue(new Error('unavailable'));
    expect(await getTmdbBackdrop(work)).toBe('/fallback.jpg');
    clock.mockRestore();
  });
});
