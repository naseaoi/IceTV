import {
  getChannelItems,
  getVisibleNavCount,
  isNavItemActive,
} from '@/components/channel-nav';
import { getDoubanActivePath } from '@/features/douban/lib/pageMeta';
import { DEFAULT_RUNTIME_CONFIG } from '@/lib/runtime-config';

const config = {
  ...DEFAULT_RUNTIME_CONFIG,
  CUSTOM_CATEGORIES: [
    { name: '短剧', type: 'source' as const, query: 'cz:5', channel: true },
    { name: '高分', type: 'movie' as const, query: '高分', channel: false },
  ],
};

describe('channel nav', () => {
  it('gives channel categories their own entry', () => {
    const items = getChannelItems(config);
    expect(items).toContainEqual({
      label: '短剧',
      href: '/douban?type=custom&c=source%3Acz%3A5',
    });
    expect(items).toContainEqual({
      label: '分类',
      href: '/douban?type=custom',
    });
  });

  it('shows the merged entry for source browsing without featured categories', () => {
    const channelOnly = [config.CUSTOM_CATEGORIES[0]];
    const hasEntry = (extra: Partial<typeof config>) =>
      getChannelItems({
        ...config,
        CUSTOM_CATEGORIES: channelOnly,
        ...extra,
      }).some((item) => item.href === '/douban?type=custom');
    expect(hasEntry({})).toBe(false);
    expect(hasEntry({ SOURCE_BROWSE_AVAILABLE: true })).toBe(true);
  });

  it('merges only same-name source channels using the first visible href', () => {
    const categories = [
      { name: '短剧', type: 'movie' as const, query: '短剧', channel: true },
      {
        name: '短剧',
        type: 'source' as const,
        query: 'hidden:5',
        channel: false,
      },
      {
        name: ' 短剧 ',
        type: 'source' as const,
        query: 'first:5',
        channel: true,
      },
      {
        name: '短剧',
        type: 'source' as const,
        query: 'second:5',
        channel: true,
      },
      { name: '短剧', type: 'tv' as const, query: '短剧', channel: true },
    ];
    const items = getChannelItems({ ...config, CUSTOM_CATEGORIES: categories });
    expect(items.filter((item) => item.href.includes('&c='))).toEqual([
      {
        label: '短剧',
        href: '/douban?type=custom&c=movie%3A%E7%9F%AD%E5%89%A7',
      },
      { label: '短剧', href: '/douban?type=custom&c=source%3Afirst%3A5' },
      { label: '短剧', href: '/douban?type=custom&c=tv%3A%E7%9F%AD%E5%89%A7' },
    ]);
    const filtered = getChannelItems({
      ...config,
      CUSTOM_CATEGORIES: categories.filter(
        (category) => category.query !== 'first:5',
      ),
    });
    expect(filtered.filter((item) => item.href.includes('c=source'))).toEqual([
      { label: '短剧', href: '/douban?type=custom&c=source%3Asecond%3A5' },
    ]);
  });

  it('groups source channels by fallback display names', () => {
    const items = getChannelItems({
      ...config,
      CUSTOM_CATEGORIES: [
        { name: '', type: 'source', query: 'first:5', channel: true },
        { name: 'first:5', type: 'source', query: 'second:5', channel: true },
      ],
    });
    expect(items.filter((item) => item.href.includes('&c='))).toEqual([
      { label: 'first:5', href: '/douban?type=custom&c=source%3Afirst%3A5' },
    ]);
  });

  it('omits the grouped entry when every category is a channel', () => {
    const items = getChannelItems({
      ...config,
      CUSTOM_CATEGORIES: [config.CUSTOM_CATEGORIES[0]],
    });
    expect(items.some((item) => item.href === '/douban?type=custom')).toBe(
      false,
    );
  });

  it('highlights only the matching category page', () => {
    const [channel] = getChannelItems(config).filter((item) =>
      item.href.includes('&c='),
    );
    const channelPath = getDoubanActivePath('custom', 'source:cz:5');
    const groupedPath = getDoubanActivePath('custom');

    expect(isNavItemActive(channel.href, '/douban', channelPath)).toBe(true);
    expect(isNavItemActive('/douban?type=custom', '/douban', channelPath)).toBe(
      false,
    );
    expect(isNavItemActive(channel.href, '/douban', groupedPath)).toBe(false);
    expect(isNavItemActive('/douban?type=custom', '/douban', groupedPath)).toBe(
      true,
    );
    expect(
      isNavItemActive('/douban?type=movie', '/douban', '/douban?type=movie'),
    ).toBe(true);
  });

  it('collapses trailing items into the overflow menu only when needed', () => {
    const widths = [40, 40, 40, 40];
    // 40*4 + 3 个间距 4 = 172
    expect(getVisibleNavCount(widths, 50, 4, 172)).toBe(4);
    // 放不下时为「更多」留位：50 + (4+40)*2 = 138
    expect(getVisibleNavCount(widths, 50, 4, 171)).toBe(2);
    expect(getVisibleNavCount(widths, 50, 4, 138)).toBe(2);
    expect(getVisibleNavCount(widths, 50, 4, 137)).toBe(1);
    expect(getVisibleNavCount(widths, 50, 4, 10)).toBe(1);
  });
});
