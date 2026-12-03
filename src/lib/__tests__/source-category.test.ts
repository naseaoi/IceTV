import {
  buildSourceCategoryQuery,
  parseSourceCategoryQuery,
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
