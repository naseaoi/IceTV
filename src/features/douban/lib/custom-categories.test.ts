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
