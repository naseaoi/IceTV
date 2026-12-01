'use client';

import {
  type DragEndEvent,
  closestCenter,
  DndContext,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  restrictToParentElement,
  restrictToVerticalAxis,
} from '@dnd-kit/modifiers';
import {
  arrayMove,
  SortableContext,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { FolderOpen, SearchX } from 'lucide-react';
import { useMemo, useState } from 'react';

import { ListEmptyState } from '@/components/ListState';
import ConfirmModal from '@/components/modals/ConfirmModal';
import Select from '@/components/Select';
import AdminListToolbar from '@/features/admin/components/AdminListToolbar';
import AdminSaveBar from '@/features/admin/components/AdminSaveBar';
import AdminSearchField from '@/features/admin/components/AdminSearchField';
import { CategoryFormModal } from '@/features/admin/components/tabs/category/CategoryFormModal';
import { SortableCategoryRow } from '@/features/admin/components/tabs/category/SortableCategoryRow';
import { useAdminSourceActions } from '@/features/admin/hooks/useAdminSourceActions';
import { useLoadingState } from '@/features/admin/hooks/useLoadingState';
import { useSortDraft } from '@/features/admin/hooks/useSortDraft';
import { buttonStyles } from '@/features/admin/lib/buttonStyles';
import { ADMIN_LIST_EMPTY_CLASS } from '@/features/admin/lib/list-layout';
import { CustomCategory } from '@/features/admin/types/internal';
import { parseSourceCategoryQuery } from '@/lib/source-category';
import { getErrorMessage } from '@/lib/user-facing-error';
import { AdminConfig } from '@/types/admin';

const NO_CATEGORIES: CustomCategory[] = [];
const EMPTY_CATEGORY: CustomCategory = {
  name: '',
  type: 'movie',
  query: '',
  channel: false,
  disabled: false,
  from: 'custom',
};
const getCategoryKey = (category: CustomCategory) =>
  `${category.query}:${category.type}`;

const CategoryConfig = ({
  config,
  refreshConfig,
  onOrderDirtyChange,
}: {
  config: AdminConfig | null;
  refreshConfig: () => Promise<void>;
  onOrderDirtyChange?: (dirty: boolean) => void;
}) => {
  const [formError, setFormError] = useState('');
  const [actionError, setActionError] = useState('');
  const { isLoading, withLoading } = useLoadingState();
  const { runAction } = useAdminSourceActions({
    endpoint: '/api/admin/category',
    refreshConfig,
  });
  const {
    items: categories,
    orderChanged,
    setOrder,
    resetOrder,
  } = useSortDraft(
    config?.CustomCategories ?? NO_CATEGORIES,
    getCategoryKey,
    onOrderDirtyChange,
  );
  const [filterQuery, setFilterQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'enabled' | 'disabled'
  >('all');
  const normalizedQuery = filterQuery.trim().toLowerCase();
  const isFiltering = normalizedQuery.length > 0 || statusFilter !== 'all';
  const visibleRows = useMemo(
    () =>
      categories.filter(
        (item) =>
          (statusFilter === 'all' ||
            (statusFilter === 'disabled' ? item.disabled : !item.disabled)) &&
          [item.name, item.query].some((value) =>
            value?.toLowerCase().includes(normalizedQuery),
          ),
      ),
    [categories, normalizedQuery, statusFilter],
  );
  const sourceNames = useMemo(
    () =>
      new Map(
        (config?.SourceConfig ?? []).map((source) => [source.key, source.name]),
      ),
    [config?.SourceConfig],
  );
  const [form, setForm] = useState<{
    mode: 'add' | 'edit';
    category: CustomCategory;
    original?: Pick<CustomCategory, 'query' | 'type'>;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CustomCategory | null>(null);

  // dnd-kit 传感器
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5, // 轻微位移即可触发
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 150, // 长按 150ms 后触发，避免与滚动冲突
        tolerance: 5,
      },
    }),
  );

  // 通用 API 请求
  const callCategoryApi = async (body: Record<string, unknown>) => {
    setActionError('');
    await runAction({ ...body });
  };

  const handleToggleEnable = (category: CustomCategory) => {
    const action = category.disabled ? 'enable' : 'disable';
    withLoading(`toggleCategory_${category.query}_${category.type}`, () =>
      callCategoryApi({
        action,
        query: category.query,
        type: category.type,
      }),
    ).catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const handleConfirmDelete = () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    withLoading(`deleteCategory_${target.query}_${target.type}`, () =>
      callCategoryApi({
        action: 'delete',
        query: target.query,
        type: target.type,
      }),
    ).catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const openForm = (next: NonNullable<typeof form>) => {
    setFormError('');
    setForm(next);
  };

  const handleSubmitForm = () => {
    if (!form) return;
    const { mode, category, original } = form;
    const fields = {
      name: category.name,
      type: category.type,
      query: category.query,
      channel: !!category.channel,
    };
    setFormError('');
    withLoading('submitCategory', async () => {
      await callCategoryApi(
        mode === 'add'
          ? { action: 'add', ...fields }
          : {
              action: 'edit',
              originalQuery: original?.query,
              originalType: original?.type,
              ...fields,
            },
      );
      setForm(null);
    }).catch((error) => setFormError(getErrorMessage(error, '操作失败')));
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (
      isLoading('saveCategoryOrder') ||
      isFiltering ||
      !over ||
      active.id === over.id
    )
      return;
    const keys = categories.map(getCategoryKey);
    const oldIndex = keys.indexOf(String(active.id));
    const newIndex = keys.indexOf(String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    setOrder(arrayMove(keys, oldIndex, newIndex));
  };

  const handleSaveOrder = () => {
    const order = categories.map(getCategoryKey);
    withLoading('saveCategoryOrder', () =>
      callCategoryApi({ action: 'sort', order }),
    )
      .then(resetOrder)
      .catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  if (!config) {
    return (
      <div className='text-center text-gray-500 dark:text-gray-400'>
        加载中...
      </div>
    );
  }

  return (
    <div className='space-y-6'>
      {actionError && (
        <p role='alert' className='text-sm text-red-600'>
          {actionError}
        </p>
      )}
      <AdminListToolbar
        search={
          <AdminSearchField
            value={filterQuery}
            onChange={setFilterQuery}
            label='搜索分类'
          />
        }
        filters={
          <>
            <Select
              variant='pill'
              align='end'
              value={statusFilter}
              onChange={(value) =>
                setStatusFilter(value as 'all' | 'enabled' | 'disabled')
              }
              options={[
                { value: 'all', label: '全部状态' },
                { value: 'enabled', label: '已启用' },
                { value: 'disabled', label: '已禁用' },
              ]}
              showSelectedIcon={false}
              ariaLabel='筛选分类状态'
            />
          </>
        }
        actions={
          <button
            onClick={() =>
              openForm({ mode: 'add', category: { ...EMPTY_CATEGORY } })
            }
            className={buttonStyles.primary}
          >
            添加分类
          </button>
        }
      />

      <CategoryFormModal
        mode={form?.mode ?? 'add'}
        category={form?.category ?? null}
        sources={config.SourceConfig}
        error={formError}
        onChange={(category) =>
          setForm((current) => (current ? { ...current, category } : current))
        }
        onSubmit={handleSubmitForm}
        onCancel={() => setForm(null)}
        isSubmitting={isLoading('submitCategory')}
      />

      <div
        className='overflow-hidden rounded-xl ring-1 ring-gray-200 dark:ring-white/[0.06] [&:has([role=listbox])]:overflow-visible [&:has([role=menu])]:overflow-visible'
        data-list='category-list'
      >
        <div className='flex h-10 items-center gap-3 rounded-t-xl bg-gray-50 px-3 text-xs text-gray-500 dark:bg-white/[0.03] dark:text-gray-400'>
          <span className='tabular-nums'>{`共 ${visibleRows.length} 个`}</span>
        </div>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
          autoScroll={true}
          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        >
          <SortableContext
            items={visibleRows.map(getCategoryKey)}
            strategy={verticalListSortingStrategy}
          >
            <ul
              aria-label='分类列表'
              className='divide-y divide-gray-200 dark:divide-white/[0.06]'
            >
              {visibleRows.length === 0 && (
                <li>
                  <ListEmptyState
                    className={ADMIN_LIST_EMPTY_CLASS}
                    icon={isFiltering ? <SearchX /> : <FolderOpen />}
                    label={isFiltering ? '没有匹配的分类' : '暂无分类'}
                  />
                </li>
              )}
              {visibleRows.map((category) => (
                <SortableCategoryRow
                  isSortingDisabled={
                    isFiltering || isLoading('saveCategoryOrder')
                  }
                  key={getCategoryKey(category)}
                  category={category}
                  sourceName={
                    category.type === 'source'
                      ? sourceNames.get(
                          parseSourceCategoryQuery(category.query)?.sourceKey ??
                            '',
                        )
                      : undefined
                  }
                  isToggleLoading={isLoading(
                    `toggleCategory_${category.query}_${category.type}`,
                  )}
                  isDeleteLoading={isLoading(
                    `deleteCategory_${category.query}_${category.type}`,
                  )}
                  onToggleEnable={handleToggleEnable}
                  onEdit={(target) =>
                    openForm({
                      mode: 'edit',
                      category: { ...target },
                      original: { query: target.query, type: target.type },
                    })
                  }
                  onDelete={setDeleteTarget}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      </div>

      {orderChanged && (
        <AdminSaveBar
          message='排序已更改'
          saveLabel='保存排序'
          saving={isLoading('saveCategoryOrder')}
          onSave={handleSaveOrder}
          onDiscard={resetOrder}
        />
      )}

      {/* 通用弹窗组件 */}

      <ConfirmModal
        isOpen={!!deleteTarget}
        title='确认删除分类'
        message={
          deleteTarget
            ? `确定要删除分类「${deleteTarget.name || deleteTarget.query}」吗？`
            : undefined
        }
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        confirmText='删除'
        danger
      />
    </div>
  );
};

export default CategoryConfig;
