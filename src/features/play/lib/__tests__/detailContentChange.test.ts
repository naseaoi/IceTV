import { hasDetailContentChange } from '@/features/play/lib/detailContentChange';
import type { SearchResult } from '@/lib/types';

function detail(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    id: '1',
    title: '作品',
    poster: '',
    episodes: ['a', 'b'],
    episodes_titles: ['1', '2'],
    source: 'src',
    source_name: '源',
    year: '2026',
    ...overrides,
  };
}

describe('hasDetailContentChange', () => {
  it('后台刷新补齐分组语义时更新详情', () => {
    const prev = detail({
      episode_groups: [
        { label: 'A', count: 1 },
        { label: 'B', count: 1 },
      ],
    });
    expect(
      hasDetailContentChange(prev, { ...prev, episode_group_kind: 'lines' }),
    ).toBe(true);
  });

  it('详情晚到补上短剧分类时视为内容变化', () => {
    expect(
      hasDetailContentChange(detail(), detail({ class: '短剧,古装' })),
    ).toBe(true);
  });

  it('分类变化但短剧判定不变时不视为内容变化', () => {
    expect(
      hasDetailContentChange(
        detail({ class: '爱情' }),
        detail({ class: '都市' }),
      ),
    ).toBe(false);
  });
});
