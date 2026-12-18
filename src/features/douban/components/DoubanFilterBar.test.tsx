import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import DoubanCustomSelector from '@/components/DoubanCustomSelector';
import { PAGE_VIEWPORT_CLASS } from '@/components/page-container';
import { CustomCategoryFilter } from '@/features/douban/components/CustomCategoryFilter';
import { DoubanPageLoading } from '@/features/douban/components/DoubanPageLoading';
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
import { sanitizeCustomCategoriesForGuest } from '@/lib/source-category';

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
let mockAuthStatus: 'authenticated' | 'guest' = 'authenticated';
let lastActivePath: string | undefined;

jest.mock('@/components/AuthProvider', () => ({
  useAuthSession: () => ({ session: { status: mockAuthStatus } }),
}));

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({
    children,
    activePath,
  }: {
    children: ReactNode;
    activePath?: string;
  }) => {
    lastActivePath = activePath;
    return children;
  },
}));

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
    mockAuthStatus = 'authenticated';
    lastActivePath = undefined;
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
      <DoubanPageLoading type='custom' categoryId={primary} />,
    );
    const loadingSelection = activeLabels();
    expect(
      screen.getByRole('button', { name: '源站', hidden: true }),
    ).toHaveTextContent('甲资源');
    expect(loadingSelection).toEqual(['都市']);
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
    expect(screen.getByRole('button', { name: '源站' })).toHaveTextContent(
      '甲资源',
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

  it('独立多源频道的一级源站用下拉切换，子分类到达前占住胶囊行，到达后展示子分类', () => {
    const onPrimaryChange = jest.fn();
    const onSecondaryChange = jest.fn();
    const { container, rerender } = render(
      <DoubanCustomSelector
        customCategories={shortDramas}
        standalone
        secondaryPending
        primarySelection='source:alpha:5'
        secondarySelection=''
        onPrimaryChange={onPrimaryChange}
        onSecondaryChange={onSecondaryChange}
      />,
    );

    const trigger = screen.getByRole('button', { name: '源站' });
    expect(trigger).toHaveTextContent('甲资源');
    expect(screen.queryByText('全部')).not.toBeInTheDocument();
    expect(container.querySelector('.skeleton')).toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByRole('option', { name: '甲资源' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(screen.getByRole('option', { name: '乙资源' }));
    expect(onPrimaryChange).toHaveBeenCalledWith('source:beta:46');

    rerender(
      <DoubanCustomSelector
        customCategories={shortDramas}
        sourceClasses={[{ id: 6, name: '都市' }]}
        standalone
        secondaryPending={false}
        primarySelection='source:alpha:5'
        secondarySelection=''
        onPrimaryChange={onPrimaryChange}
        onSecondaryChange={onSecondaryChange}
      />,
    );
    expect(container.querySelector('.skeleton')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '全部' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: '都市' }));
    expect(onSecondaryChange).toHaveBeenCalledWith('6');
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

    expect(
      screen.queryByRole('button', { name: '源站' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('短剧')).not.toBeInTheDocument();
    expect(screen.getByText('全部')).toBeInTheDocument();
  });

  it('合并入口保持范围下拉与胶囊行布局，不把源站一级改为源站下拉', () => {
    const mergedSources = shortDramas.map((item) => ({
      ...item,
      channel: false,
    }));
    render(
      <CustomCategoryFilter
        categories={mergedSources}
        standalone={false}
        canAccessSources
        source=''
        browseSources={[{ key: 'alpha', name: '甲资源' }]}
        primarySelection='source:alpha:5'
        secondarySelection=''
        onSourceChange={ignore}
        onPrimaryChange={ignore}
        onSecondaryChange={ignore}
      />,
    );

    expect(screen.getByRole('button', { name: '分类范围' })).toHaveTextContent(
      '精选',
    );
    expect(
      screen.queryByRole('button', { name: '源站' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '甲资源' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: '乙资源' })).toBeInTheDocument();
  });

  it('筛选骨架高亮最近选择的源站，与恢复后的分类页一致', () => {
    const rememberedGroup = [
      { ...shortDramas[0], query: 'remember-alpha:5' },
      { ...shortDramas[1], query: 'remember-beta:46' },
    ];
    mockCategories = rememberedGroup;
    const query = {
      ...getDefaultFeedQuery('custom', rememberedGroup),
      primary: 'source:remember-beta:46',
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

    const { container } = render(
      <DoubanPageLoading type='custom' categoryId='source:remember-alpha:5' />,
    );

    expect(
      screen.getByRole('button', { name: '源站', hidden: true }),
    ).toHaveTextContent('乙资源');
    expect(
      container.querySelector('[data-nav-subbar] .skeleton'),
    ).toBeInTheDocument();
  });

  it.each([
    [
      '游客频道链接',
      'source:短剧',
      '/login?redirect=%2Fdouban%3Ftype%3Dcustom%26c%3Dsource%253A%25E7%259F%25AD%25E5%2589%25A7',
    ],
    [
      '分享源站链接',
      'source:alpha:5',
      '/login?redirect=%2Fdouban%3Ftype%3Dcustom%26c%3Dsource%253Aalpha%253A5',
    ],
  ])(
    '游客经%s访问独立源站分类页加载态时不渲染筛选栏与卡片骨架，直接展示登录提示',
    (_label, categoryId, expectedLoginHref) => {
      mockAuthStatus = 'guest';
      mockCategories = sanitizeCustomCategoriesForGuest(shortDramas);

      const { container } = render(
        <DoubanPageLoading type='custom' categoryId={categoryId} />,
      );

      expect(
        container.querySelector('[data-nav-subbar]'),
      ).not.toBeInTheDocument();
      expect(
        container.querySelector('[data-douban-feed-loading]'),
      ).not.toBeInTheDocument();
      expect(screen.queryByText('甲资源')).not.toBeInTheDocument();
      expect(screen.queryByText('乙资源')).not.toBeInTheDocument();
      expect(screen.queryByText('全部')).not.toBeInTheDocument();
      expect(screen.getByText('需要登录')).toBeInTheDocument();
      expect(
        screen.getByText('需要登录').parentElement?.parentElement
          ?.parentElement,
      ).toHaveClass(...PAGE_VIEWPORT_CLASS.split(' '));
      expect(screen.getByRole('link', { name: '前往登录' })).toHaveAttribute(
        'href',
        expectedLoginHref,
      );
    },
  );

  it('游客在合并自定义分类页（服务端净化后）看不到源站名与源站二级「全部」，但保留豆瓣与分类入口', () => {
    const merged: CustomCategory[] = sanitizeCustomCategoriesForGuest([
      { name: '科幻', type: 'movie', query: '科幻', channel: false },
      { ...shortDramas[0], channel: false },
      { ...shortDramas[1], channel: false },
    ]);
    render(
      <DoubanCustomSelector
        customCategories={merged}
        standalone={false}
        canAccessSources={false}
        primarySelection='source:短剧'
        secondarySelection=''
        onPrimaryChange={ignore}
        onSecondaryChange={ignore}
      />,
    );

    expect(screen.getByText('电影')).toBeInTheDocument();
    expect(screen.getByText('短剧')).toBeInTheDocument();
    expect(screen.queryByText('甲资源')).not.toBeInTheDocument();
    expect(screen.queryByText('乙资源')).not.toBeInTheDocument();
    expect(screen.queryByText('全部')).not.toBeInTheDocument();
  });

  it.each(['source:alpha:5', 'source:beta:46', 'source:短剧'])(
    '登录用户在加载态下访问 %s 仍显示源站下拉、卡片骨架并高亮组内首条顶栏入口',
    (categoryId) => {
      mockAuthStatus = 'authenticated';
      mockCategories = shortDramas;

      const { container } = render(
        <DoubanPageLoading type='custom' categoryId={categoryId} />,
      );

      expect(container.querySelector('[data-nav-subbar]')).toBeInTheDocument();
      expect(
        container.querySelector('[data-douban-feed-loading]'),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: '源站', hidden: true }),
      ).toHaveTextContent('甲资源');
      expect(screen.queryByText('需要登录')).not.toBeInTheDocument();
      expect(lastActivePath).toBe('/douban?type=custom&c=source%3Aalpha%3A5');
    },
  );
});
