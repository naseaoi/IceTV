import {
  type PublicCustomCategory,
  buildSourceCategoryQuery,
  filterPublicCustomCategories,
  parseSourceCategoryQuery,
  sanitizeCustomCategoriesForGuest,
} from '../source-category';

describe('source category query', () => {
  it('splits on the last colon and round trips source keys', () => {
    expect(
      parseSourceCategoryQuery(buildSourceCategoryQuery('cms:main', 5)),
    ).toEqual({ sourceKey: 'cms:main', typeId: 5 });
    expect(buildSourceCategoryQuery('cms', '5')).toBe('cms:5');
    expect(
      parseSourceCategoryQuery(`${'x'.repeat(64)}:9007199254740991`),
    ).toEqual({ sourceKey: 'x'.repeat(64), typeId: Number.MAX_SAFE_INTEGER });
  });
  it.each([
    '',
    'cms',
    ':5',
    ' :5',
    `${'x'.repeat(65)}:5`,
    'cms:0',
    'cms:-1',
    'cms:1.5',
    'cms:1e2',
    'cms:+1',
    'cms:01',
    'cms: 1',
    'cms:1 ',
    'cms:9007199254740992',
  ])('rejects invalid query %s', (query) => {
    expect(parseSourceCategoryQuery(query)).toBeNull();
  });
  it('rejects invalid build inputs', () => {
    expect(() => buildSourceCategoryQuery('', 5)).toThrow();
    expect(() => buildSourceCategoryQuery('cms', NaN)).toThrow();
  });
});

describe('filterPublicCustomCategories', () => {
  const categories: PublicCustomCategory[] = [
    {
      name: ' 短剧 ',
      type: 'source',
      query: 'alpha:5',
      channel: true,
      sourceName: '甲资源',
    },
    {
      name: '短剧',
      type: 'source',
      query: 'beta:46',
      channel: true,
      sourceName: '乙资源',
    },
    {
      name: '短剧',
      type: 'source',
      query: 'gamma:9',
      channel: false,
      sourceName: '丙资源',
    },
    {
      name: ' ',
      type: 'source',
      query: 'unnamed:1',
      channel: true,
      sourceName: '未命名源',
    },
    { name: '热门', type: 'movie', query: '热门', channel: false },
  ];

  it('omits source list details and deduplicates by scope and display name for guests', () => {
    expect(sanitizeCustomCategoriesForGuest(categories)).toEqual([
      { name: '短剧', type: 'source', query: '短剧', channel: true },
      { name: '短剧', type: 'source', query: '短剧', channel: false },
      { name: '热门', type: 'movie', query: '热门', channel: false },
    ]);
    expect(
      filterPublicCustomCategories(
        categories,
        new Set(['alpha', 'beta', 'gamma', 'unnamed']),
        true,
      ),
    ).toEqual(sanitizeCustomCategoriesForGuest(categories));
  });

  it('filters bindings before guest channel deduplication', () => {
    expect(
      filterPublicCustomCategories(categories, new Set(['beta']), true),
    ).toEqual([
      { name: '短剧', type: 'source', query: '短剧', channel: true },
      categories[4],
    ]);
    expect(filterPublicCustomCategories(categories, new Set(), true)).toEqual([
      categories[4],
    ]);
  });

  it('keeps accessible source bindings with sourceName for authenticated users', () => {
    expect(
      filterPublicCustomCategories(categories, new Set(['alpha', 'gamma'])),
    ).toEqual([categories[0], categories[2], categories[4]]);
  });
});
