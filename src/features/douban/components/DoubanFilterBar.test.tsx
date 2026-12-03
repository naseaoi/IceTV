import { render, screen } from '@testing-library/react';

import DoubanCustomSelector from '@/components/DoubanCustomSelector';
import { DoubanFilterLoading } from '@/features/douban/components/DoubanFilterBar';
import {
  type CustomCategory,
  getCustomDefaultSecondary,
  isCustomSelectionAvailable,
} from '@/features/douban/lib/custom-categories';
import {
  fetchFeedPage,
  getDefaultFeedQuery,
  withPrimary,
} from '@/features/douban/lib/feed-query';
import {
  getInitialFeedQuery,
  rememberFeedQuery,
  writeFeedEntry,
} from '@/features/douban/lib/feed-store';
import {
  getKnownSourceClasses,
  getSourceSecondaryOptions,
  isSourceParentEmpty,
} from '@/features/douban/lib/source-category-feed';

const shortDramas: CustomCategory[] = [
  {
    name: '短剧',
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
];

let mockCategories: CustomCategory[] = shortDramas;

jest.mock('@/components/RuntimeConfigProvider', () => ({
  useRuntimeConfig: () => ({ CUSTOM_CATEGORIES: mockCategories }),
}));

const ignore = () => undefined;

function activeLabels() {
  return screen
    .getAllByRole('button', { hidden: true })
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.textContent);
}

describe('源站频道筛选', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    mockCategories = shortDramas;
  });

  it('已知空父分类默认选首个子分类，骨架与真实筛选选项和高亮一致', async () => {
    const categories = [
      { ...shortDramas[0], query: 'empty-options:46' },
      { ...shortDramas[1], query: 'full-options:5' },
    ];
    mockCategories = categories;
    const parent = getDefaultFeedQuery('custom', categories);
    const classes = [
      { id: 47, name: '都市' },
      { id: 48, name: '古装' },
    ];
    const item = { id: '1', title: '影片', poster: '', year: '', episodes: 1 };
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ items: [], classes }),
      })
      .mockResolvedValue({
        ok: true,
        json: async () => ({ items: [item], classes }),
      });
    const page = await fetchFeedPage(parent, 0, categories);
    const primary = parent.primary;

    expect(page.query?.secondary).toBe('47');
    expect(getCustomDefaultSecondary(categories, primary)).toBe('47');
    expect(withPrimary(parent, primary, categories).secondary).toBe('47');
    expect(isCustomSelectionAvailable(categories, primary, '')).toBe(false);
    expect(isCustomSelectionAvailable(categories, primary, '47')).toBe(true);
    expect(
      getSourceSecondaryOptions(
        getKnownSourceClasses(categories[0].query),
        isSourceParentEmpty(categories[0].query),
      ),
    ).toEqual([
      { label: '都市', value: '47' },
      { label: '古装', value: '48' },
    ]);

    writeFeedEntry(parent, {
      items: [],
      pageCount: 1,
      hasMore: false,
      preview: false,
      calendarStale: false,
      loadedAt: Date.now(),
    });
    rememberFeedQuery(parent);
    const restored = getInitialFeedQuery('custom', categories);
    expect(restored.secondary).toBe('47');
    const { rerender } = render(
      <DoubanFilterLoading type='custom' categoryId={primary} />,
    );
    const loadingSelection = activeLabels();
    expect(loadingSelection).toEqual(['甲资源', '都市']);
    expect(screen.queryByText('全部')).not.toBeInTheDocument();
    expect(screen.getByText('古装')).toBeInTheDocument();

    rerender(
      <DoubanCustomSelector
        customCategories={categories}
        sourceClasses={getKnownSourceClasses(categories[0].query)}
        standalone
        primarySelection={restored.primary}
        secondarySelection={restored.secondary}
        onPrimaryChange={ignore}
        onSecondaryChange={ignore}
      />,
    );
    expect(activeLabels()).toEqual(loadingSelection);
    expect(screen.queryByText('全部')).not.toBeInTheDocument();
    expect(screen.getByText('古装')).toBeInTheDocument();

    const fullParent = withPrimary(
      restored,
      'source:full-options:5',
      categories,
    );
    await fetchFeedPage(fullParent, 0, categories);
    expect(getCustomDefaultSecondary(categories, fullParent.primary)).toBe('');
    expect(isCustomSelectionAvailable(categories, fullParent.primary, '')).toBe(
      true,
    );
    expect(
      getSourceSecondaryOptions(
        getKnownSourceClasses(categories[1].query),
        isSourceParentEmpty(categories[1].query),
      )[0],
    ).toEqual({
      label: '全部',
      value: '',
    });
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it('同名频道按源站名切换，子分类到达前先显示「全部」', () => {
    const { rerender } = render(
      <DoubanCustomSelector
        customCategories={shortDramas}
        standalone
        primarySelection='source:alpha:5'
        secondarySelection=''
        onPrimaryChange={ignore}
        onSecondaryChange={ignore}
      />,
    );

    expect(screen.getByText('甲资源')).toBeInTheDocument();
    expect(screen.getByText('乙资源')).toBeInTheDocument();
    expect(screen.getByText('全部')).toBeInTheDocument();

    rerender(
      <DoubanCustomSelector
        customCategories={shortDramas}
        sourceClasses={[{ id: 6, name: '都市' }]}
        standalone
        primarySelection='source:alpha:5'
        secondarySelection=''
        onPrimaryChange={ignore}
        onSecondaryChange={ignore}
      />,
    );
    expect(screen.getByText('都市')).toBeInTheDocument();
  });

  it('独立页只有一个源站分类时不显示一级筛选', () => {
    render(
      <DoubanCustomSelector
        customCategories={[{ ...shortDramas[0], sourceName: undefined }]}
        standalone
        primarySelection='source:alpha:5'
        secondarySelection=''
        onPrimaryChange={ignore}
        onSecondaryChange={ignore}
      />,
    );

    expect(screen.queryByText('短剧')).not.toBeInTheDocument();
    expect(screen.getByText('全部')).toBeInTheDocument();
  });

  it('筛选骨架高亮最近选择的源站，与恢复后的分类页一致', () => {
    mockCategories = shortDramas;
    const query = {
      ...getDefaultFeedQuery('custom', shortDramas),
      primary: 'source:beta:46',
      secondary: '',
    };
    writeFeedEntry(query, {
      items: [],
      pageCount: 1,
      hasMore: false,
      preview: false,
      calendarStale: false,
      loadedAt: Date.now(),
    });
    rememberFeedQuery(query);

    render(<DoubanFilterLoading type='custom' categoryId='source:alpha:5' />);

    expect(activeLabels()).toEqual(['乙资源', '全部']);
  });
});
