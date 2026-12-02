import type { CategoryHealthReportItem } from '@/lib/category-health-types';

import {
  CATEGORY_HEALTH_CHIP_CLASS,
  describeCategoryCheck,
  describeCategoryHealth,
  matchesCategoryStatus,
} from './categoryHealthView';

const item: CategoryHealthReportItem = {
  query: 'a:1',
  level: 'poor',
  score: 40,
  total: 10,
  okCount: 3,
  emptyCount: 2,
  errorCount: 5,
  availability: 0.5,
  avgLatencyMs: 1200,
  lastContentDate: '2026-12-01',
  daily: [],
};

describe('分类运行状态展示与筛选', () => {
  it.each(['poor', 'offline', 'empty'] as const)(
    '待处理包含 %s 和已停用分类',
    (level) => {
      const health = { ...item, level };
      expect(
        matchesCategoryStatus(
          { type: 'source', disabled: false },
          'attention',
          health,
        ),
      ).toBe(true);
      expect(
        matchesCategoryStatus(
          { type: 'source', disabled: true },
          'attention',
          health,
        ),
      ).toBe(true);
      expect(CATEGORY_HEALTH_CHIP_CLASS[level]).toBeTruthy();
    },
  );
  it.each(['good', 'normal', 'insufficient'] as const)(
    '待处理排除 %s',
    (level) => {
      expect(
        matchesCategoryStatus({ type: 'source' }, 'attention', {
          ...item,
          level,
        }),
      ).toBe(false);
    },
  );
  it('待处理排除豆瓣分类与未读取的健康状态', () => {
    expect(matchesCategoryStatus({ type: 'movie' }, 'attention', item)).toBe(
      false,
    );
    expect(matchesCategoryStatus({ type: 'tv' }, 'attention', item)).toBe(
      false,
    );
    expect(matchesCategoryStatus({ type: 'source' }, 'attention')).toBe(false);
  });
  it('启用与禁用筛选独立于健康等级', () => {
    expect(matchesCategoryStatus({ type: 'source' }, 'enabled', item)).toBe(
      true,
    );
    expect(
      matchesCategoryStatus(
        { type: 'source', disabled: true },
        'enabled',
        item,
      ),
    ).toBe(false);
    expect(
      matchesCategoryStatus({ type: 'tv', disabled: true }, 'disabled'),
    ).toBe(true);
    expect(
      matchesCategoryStatus({ type: 'source', disabled: true }, 'all', item),
    ).toBe(true);
  });
  it('详情展示可用率、三种请求数、耗时和 UTC 日期', () => {
    const text = describeCategoryHealth(item, 7).join('\n');
    expect(text).toContain('近 7 天');
    expect(text).toContain('50% · 10 次请求');
    expect(text).toContain('有内容 3 · 空 2 · 失败 5');
    expect(text).toContain('1.2 秒');
    expect(text).toContain('2026-12-01（UTC）');
  });
  it('零可用率与无样本分开表达', () => {
    expect(
      describeCategoryHealth({ ...item, availability: 0 }, 7).join(),
    ).toContain('可用率 0%');
    const text = describeCategoryHealth(
      {
        ...item,
        level: 'insufficient',
        availability: null,
        avgLatencyMs: null,
        lastContentDate: null,
      },
      7,
    ).join();
    expect(text).toContain('可用率 无样本');
    expect(text).toContain('平均耗时 无样本');
    expect(text).toContain('最近有内容 暂无记录');
  });
  it('检测结果分别表达有内容、空结果与业务失败', () => {
    const result = { query: 'a:1', latencyMs: 80, itemCount: 12 };
    expect(describeCategoryCheck({ ...result, outcome: 'ok' })).toBe(
      '有内容 12 条 · 80 毫秒',
    );
    expect(describeCategoryCheck({ ...result, outcome: 'empty' })).toBe(
      '无内容 · 80 毫秒',
    );
    expect(
      describeCategoryCheck({ ...result, outcome: 'error', error: '请求超时' }),
    ).toContain('检测失败：请求超时');
  });
});
