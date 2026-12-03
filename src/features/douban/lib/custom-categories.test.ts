import {
  type CustomCategory,
  getCustomCategoryHref,
  getCustomPrimaryOptions,
  isCustomSelectionAvailable,
  scopeCustomCategories,
} from '@/features/douban/lib/custom-categories';

const sci: CustomCategory = {
  name: '科幻',
  type: 'movie',
  query: '科幻',
  channel: false,
};
const drama: CustomCategory = {
  name: '短剧',
  type: 'source',
  query: 'cz:5',
  channel: true,
};
const hidden: CustomCategory = {
  name: '综艺',
  type: 'source',
  query: 'hh:3',
  channel: false,
};

describe('custom categories', () => {
  it('keeps channel categories out of the grouped entry', () => {
    expect(scopeCustomCategories([sci, drama, hidden], null)).toEqual([
      sci,
      hidden,
    ]);
  });

  it('scopes a standalone page to the category in its URL', () => {
    const href = getCustomCategoryHref(drama);
    const id = new URLSearchParams(href.split('?')[1]).get('c');
    expect(scopeCustomCategories([sci, drama], id)).toEqual([drama]);
    expect(scopeCustomCategories([sci, drama], 'source:gone:1')).toEqual([]);
  });

  it.each(['source:cz:5', 'source:hh:5'])(
    'includes the entire same-name source channel for %s in config order',
    (categoryId) => {
      const second: CustomCategory = {
        ...drama,
        name: ' 短剧 ',
        query: 'hh:5',
      };
      const nonChannel = { ...drama, query: 'other:5', channel: false };
      const movie: CustomCategory = {
        ...sci,
        name: '短剧',
        channel: true,
      };
      const otherChannel = { ...hidden, channel: true };
      const categories = [drama, movie, nonChannel, otherChannel, second];

      expect(scopeCustomCategories(categories, categoryId)).toEqual([
        drama,
        second,
      ]);
      expect(scopeCustomCategories(categories, 'movie:科幻')).toEqual([movie]);
      expect(scopeCustomCategories(categories, 'source:other:5')).toEqual([
        nonChannel,
      ]);
      expect(scopeCustomCategories(categories, null)).toEqual([nonChannel]);
    },
  );

  it('uses query fallback names when grouping unnamed source channels', () => {
    const unnamed = { ...drama, name: ' ' };
    const matching = { ...drama, name: drama.query, query: 'other:5' };
    expect(
      scopeCustomCategories([unnamed, matching], 'source:other:5'),
    ).toEqual([unnamed, matching]);
  });

  it('labels same-name sources by source name without changing identities', () => {
    const first = { ...drama, sourceName: '源站甲' };
    const second = {
      ...drama,
      name: ' 短剧 ',
      query: 'hh:5',
      sourceName: '源站乙',
    };
    const noSourceName = { ...drama, query: 'other:5' };
    expect(getCustomPrimaryOptions([first, second, noSourceName])).toEqual([
      { label: '源站甲', value: 'source:cz:5' },
      { label: '源站乙', value: 'source:hh:5' },
      { label: '短剧', value: 'source:other:5' },
    ]);
    expect(getCustomPrimaryOptions([first])).toEqual([
      { label: '短剧', value: 'source:cz:5' },
    ]);
    expect(getCustomPrimaryOptions([{ ...sci, name: '短剧' }, first])).toEqual([
      { label: '电影', value: 'movie' },
      { label: '短剧', value: 'source:cz:5' },
    ]);
  });

  it('labels matching sources by source name in the non-channel entry too', () => {
    expect(
      getCustomPrimaryOptions([
        { ...drama, channel: false, sourceName: '源站甲' },
        { ...drama, channel: false, query: 'hh:5', sourceName: '源站乙' },
      ]),
    ).toEqual([
      { label: '源站甲', value: 'source:cz:5' },
      { label: '源站乙', value: 'source:hh:5' },
    ]);
  });

  it('lists douban groups before each source category', () => {
    expect(getCustomPrimaryOptions([hidden, sci])).toEqual([
      { label: '电影', value: 'movie' },
      { label: '综艺', value: 'source:hh:3' },
    ]);
  });

  it('rejects remembered selections outside the current scope', () => {
    expect(isCustomSelectionAvailable([drama], 'source:cz:5', '501')).toBe(
      true,
    );
    expect(isCustomSelectionAvailable([drama], 'movie', '科幻')).toBe(false);
    expect(isCustomSelectionAvailable([sci], 'movie', '科幻')).toBe(true);
  });
});
