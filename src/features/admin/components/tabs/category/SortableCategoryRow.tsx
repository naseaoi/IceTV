'use client';

import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import type { CSSProperties } from 'react';

import MoreMenu from '@/components/MoreMenu';
import Spinner from '@/components/Spinner';
import { AdminStatusSwitch } from '@/features/admin/components/AdminStatusSwitch';
import { CATEGORY_HEALTH_DAYS } from '@/features/admin/hooks/useCategoryHealth';
import { isRangeSelectEvent } from '@/features/admin/hooks/useKeySelection';
import { checkboxStyles } from '@/features/admin/lib/buttonStyles';
import { CustomCategory } from '@/features/admin/types/internal';
import type { CategoryHealthReportItem } from '@/lib/category-health-types';
import { parseSourceCategoryQuery } from '@/lib/source-category';

import { CategoryHealthStatus } from './CategoryHealthStatus';

const TYPE_LABELS: Record<CustomCategory['type'], string> = {
  movie: '电影',
  tv: '电视剧',
  source: '源站分类',
};

function describeCategory(category: CustomCategory, sourceName?: string) {
  if (category.type !== 'source') return category.query;
  const binding = parseSourceCategoryQuery(category.query);
  if (!binding) return category.query;
  return `${sourceName || binding.sourceKey} · 分类 ${binding.typeId}`;
}

interface SortableCategoryRowProps {
  category: CustomCategory;
  isSelected: boolean;
  isSelectionDisabled?: boolean;
  isFollowingGroupDrag?: boolean;
  onSelect: (checked: boolean, range: boolean) => void;
  sourceName?: string;
  sourceDisabled?: boolean;
  health?: CategoryHealthReportItem;
  healthLoading: boolean;
  healthError: boolean;
  isChecking: boolean;
  onCheck: (category: CustomCategory) => void;
  isSortingDisabled?: boolean;
  isToggleLoading: boolean;
  isDeleteLoading: boolean;
  onToggleEnable: (category: CustomCategory) => void;
  onEdit: (category: CustomCategory) => void;
  onDelete: (category: CustomCategory) => void;
}

export function SortableCategoryRow({
  category,
  isSelected,
  isSelectionDisabled = false,
  isFollowingGroupDrag = false,
  onSelect,
  sourceName,
  sourceDisabled = false,
  health,
  healthLoading,
  healthError,
  isChecking,
  onCheck,
  isSortingDisabled = false,
  isToggleLoading,
  isDeleteLoading,
  onToggleEnable,
  onEdit,
  onDelete,
}: SortableCategoryRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({
      id: `${category.query}:${category.type}`,
      disabled: isSortingDisabled,
    });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  } as CSSProperties;
  const operationsDisabled = isToggleLoading || isDeleteLoading;
  const effectivelyDisabled = !!category.disabled || sourceDisabled;

  const description = describeCategory(category, sourceName);
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`flex flex-wrap items-center gap-3 bg-white px-3 py-3 transition-colors last:rounded-b-xl hover:bg-gray-50 dark:bg-gray-900 dark:hover:bg-white/[0.02] ${isFollowingGroupDrag ? 'opacity-40' : ''}`}
    >
      <button
        type='button'
        className={`shrink-0 text-gray-400 ${isSortingDisabled ? 'cursor-not-allowed opacity-40' : 'cursor-grab'}`}
        style={{ touchAction: isSortingDisabled ? 'auto' : 'none' }}
        {...attributes}
        {...(isSortingDisabled ? {} : listeners)}
        aria-label={`拖动排序 ${category.name || category.query}`}
        aria-disabled={isSortingDisabled}
        disabled={isSortingDisabled}
        aria-describedby={undefined}
        aria-roledescription={undefined}
        tabIndex={-1}
      >
        <GripVertical size={16} />
      </button>
      <input
        type='checkbox'
        aria-label={`选择 ${category.name || category.query}`}
        checked={isSelected}
        disabled={isSelectionDisabled}
        onChange={(event) =>
          onSelect(event.target.checked, isRangeSelectEvent(event))
        }
        className={`shrink-0 ${checkboxStyles}`}
      />
      <div
        className={`min-w-0 flex-1 ${effectivelyDisabled ? 'opacity-50' : ''}`}
      >
        <div className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1'>
          <span
            className='truncate text-sm font-medium text-gray-900 dark:text-gray-100'
            title={category.name || '未命名分类'}
          >
            {category.name || '未命名分类'}
          </span>
          <span className='rounded bg-gray-100 px-1.5 text-xs text-gray-500 dark:bg-white/[0.06] dark:text-gray-400'>
            {TYPE_LABELS[category.type]}
          </span>
          {category.channel && (
            <span className='rounded bg-brand-50 px-1.5 text-xs text-brand-700 dark:bg-brand-500/10 dark:text-brand-300'>
              顶栏
            </span>
          )}
          {effectivelyDisabled && (
            <span className='text-xs text-gray-500 dark:text-gray-400'>
              {sourceDisabled ? '源站已停用' : '已停用'}
            </span>
          )}
        </div>
        <p
          className='mt-1 truncate text-xs text-gray-500 dark:text-gray-400'
          title={description}
        >
          {description}
        </p>
      </div>
      <div className='flex w-full shrink-0 items-center justify-end gap-3 sm:w-auto'>
        {category.type === 'source' && (
          <div
            className='relative w-[5.5rem] shrink-0 pl-6 md:w-[10.5rem]'
            data-category-column='health'
          >
            <CategoryHealthStatus
              item={health}
              loading={healthLoading}
              error={healthError}
              days={CATEGORY_HEALTH_DAYS}
              name={category.name || category.query}
            />
            {isChecking && (
              <span
                role='status'
                aria-label='正在检测分类'
                className='absolute left-0 top-1/2 -translate-y-1/2'
              >
                <Spinner className='h-4 w-4 text-brand-500' />
              </span>
            )}
          </div>
        )}
        <AdminStatusSwitch
          enabled={!effectivelyDisabled}
          disabled={sourceDisabled}
          isLoading={isToggleLoading}
          ariaLabel={`${category.name || category.query}状态`}
          title={sourceDisabled ? '所属源站已停用' : undefined}
          onToggle={() => onToggleEnable(category)}
        />
        <MoreMenu
          label={`${category.name || category.query} 的操作`}
          items={[
            ...(category.type === 'source'
              ? [
                  {
                    label: isChecking ? '检测中' : '检测',
                    onSelect: () => onCheck(category),
                    disabled: isChecking || operationsDisabled,
                  },
                ]
              : []),
            {
              label: '编辑',
              onSelect: () => onEdit(category),
              disabled: operationsDisabled,
            },
            {
              label: '删除',
              onSelect: () => onDelete(category),
              danger: true,
              disabled: operationsDisabled,
            },
          ]}
        />
      </div>
    </li>
  );
}
