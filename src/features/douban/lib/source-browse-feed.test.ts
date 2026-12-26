import {
  fetchFeedPage,
  getDefaultFeedQuery,
  withPrimary,
} from '@/features/douban/lib/feed-query';
import {
  getBrowsePrimaryOptions,
  getBrowseSecondaryOptions,
  getKnownBrowseClasses,
} from '@/features/douban/lib/source-browse-feed';

jest.mock('@/features/bangumi/lib/bangumi.client', () => ({
  GetBangumiCalendarDataWithMeta: jest.fn(),
}));

jest.mock('@/lib/douban.client', () => ({
  getDoubanCategories: jest.fn(),
  getDoubanList: jest.fn(),
  getDoubanRecommends: jest.fn(),
}));

const classes = [
  { id: 1, pid: 0, name: '电影' },
  { id: 2, pid: 0, name: '连续剧' },
  { id: 11, pid: 1, name: '动作片' },
  { id: 12, pid: 1, name: '喜剧片' },
];

function jsonResponse(body: unknown) {
  return { ok: true, json: async () => body };
}

function pageResponse(ids: string[]) {
  return jsonResponse({
    items: ids.map((id) => ({
      id,
      title: id,
      poster: '',
      year: '2024',
      episodes: 1,
    })),
    page: 1,
    pageCount: 2,
  });
}

function mockBrowseFetch(pages: Record<string, string[]>) {
  const fetchMock = jest.fn(async (url: string) => {
    const params = new URL(url, 'http://localhost').searchParams;
    if (!params.has('t')) return jsonResponse({ classes });
    return pageResponse(pages[params.get('t') ?? ''] ?? []);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe('源站浏览查询', () => {
  it('没有精选分类时默认浏览第一个源站', () => {
    expect(getDefaultFeedQuery('custom', [], 'Mon', ['a', 'b'])).toMatchObject({
      source: 'a',
      primary: '',
      secondary: '',
    });
  });

  it('首屏补齐分类表并以首个顶级分类为一级筛选', async () => {
    mockBrowseFetch({ '1': ['m1'] });
    const query = getDefaultFeedQuery('custom', [], 'Mon', ['src-first']);
    const page = await fetchFeedPage(query, 0, []);

    expect(page.items.map((item) => item.id)).toEqual(['m1']);
    expect(page.hasMore).toBe(true);
    expect(page.query).toMatchObject({ primary: '1', secondary: '' });
    expect(getBrowsePrimaryOptions(getKnownBrowseClasses('src-first'))).toEqual(
      [
        { label: '电影', value: '1' },
        { label: '连续剧', value: '2' },
      ],
    );
  });

  it('父分类为空且有子分类时改取第一个子分类，并省去「全部」', async () => {
    const fetchMock = mockBrowseFetch({ '1': [], '11': ['a1'] });
    const query = getDefaultFeedQuery('custom', [], 'Mon', ['src-empty']);
    const page = await fetchFeedPage(query, 0, []);

    expect(page.items.map((item) => item.id)).toEqual(['a1']);
    expect(page.query).toMatchObject({ primary: '1', secondary: '11' });
    expect(
      getBrowseSecondaryOptions(
        'src-empty',
        getKnownBrowseClasses('src-empty'),
        '1',
      ).map((option) => option.value),
    ).toEqual(['11', '12']);
    // 之后切回该父分类直接默认第一个子分类，不再探测父分类
    expect(withPrimary({ ...query, primary: '2' }, '1', []).secondary).toBe(
      '11',
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('续页按所选子分类请求', async () => {
    const fetchMock = mockBrowseFetch({ '12': ['c2'] });
    const query = {
      ...getDefaultFeedQuery('custom', [], 'Mon', ['src-next']),
      primary: '1',
      secondary: '12',
    };
    await fetchFeedPage(query, 1, []);

    const pageUrl = fetchMock.mock.calls
      .map(([url]) => url)
      .find((url) => url.includes('t='));
    expect(pageUrl).toBe('/api/source-browse?source=src-next&t=12&page=2');
  });
});
