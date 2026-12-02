import {
  HEALTH_PANEL_MUTED_CLASS,
  HEALTH_PANEL_STACK_CLASS,
  HealthPanelFooter,
  HealthPanelHeader,
  HealthPanelMetric,
  HealthPanelSection,
  HealthPanelStats,
} from '@/features/admin/components/HealthPanel';
import { formatLastOkDate } from '@/features/admin/lib/health-date';
import { CATEGORY_HEALTH_MIN_SAMPLES } from '@/lib/category-health-policy';
import type { CategoryHealthReportItem } from '@/lib/category-health-types';

import {
  CATEGORY_DAILY_STATUS,
  CATEGORY_HEALTH_CHIP_CLASS,
  CATEGORY_HEALTH_LABEL,
  CATEGORY_HEALTH_SCORE_CLASS,
  formatCategoryLatency,
} from './categoryHealthView';

export function CategoryHealthPanel({
  item,
  days,
}: {
  item: CategoryHealthReportItem;
  days: number;
}) {
  return (
    <div className={HEALTH_PANEL_STACK_CLASS}>
      <HealthPanelHeader
        score={item.score}
        label={CATEGORY_HEALTH_LABEL[item.level]}
        scoreClassName={CATEGORY_HEALTH_SCORE_CLASS[item.level]}
        chipClassName={CATEGORY_HEALTH_CHIP_CLASS[item.level]}
        days={days}
      />
      <HealthPanelSection>
        <HealthPanelMetric
          label='可用率'
          rate={item.availability}
          scored={item.total >= CATEGORY_HEALTH_MIN_SAMPLES}
          sample={`${item.total} 次请求`}
          emptySample={`${item.total} 次请求 · 无样本`}
        />
      </HealthPanelSection>
      <HealthPanelSection>
        <HealthPanelStats
          items={[
            ['有内容', item.okCount],
            ['空', item.emptyCount],
            ['失败', item.errorCount],
          ]}
        />
        <p className='flex items-center justify-between gap-2'>
          <span className={HEALTH_PANEL_MUTED_CLASS}>平均耗时</span>
          <span className='tabular-nums'>
            {item.avgLatencyMs === null
              ? '无样本'
              : formatCategoryLatency(item.avgLatencyMs)}
          </span>
        </p>
      </HealthPanelSection>
      <HealthPanelFooter
        daily={item.daily}
        statuses={CATEGORY_DAILY_STATUS}
        label='最近有内容'
        value={
          item.lastContentDate
            ? formatLastOkDate(item.lastContentDate)
            : '暂无记录'
        }
      />
    </div>
  );
}
