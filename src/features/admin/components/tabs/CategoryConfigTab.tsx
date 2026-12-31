'use client';

import {
  type DragEndEvent,
  type DragStartEvent,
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
  SortableContext,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { FolderOpen, SearchX } from 'lucide-react';
import { useMemo, useState } from 'react';

import { ListEmptyState, ListLoadingState } from '@/components/ListState';
import LoadErrorState from '@/components/LoadErrorState';
import ConfirmModal from '@/components/modals/ConfirmModal';
import Select from '@/components/Select';
import AdminBatchMenu from '@/features/admin/components/AdminBatchMenu';
import AdminListToolbar from '@/features/admin/components/AdminListToolbar';
import {
  AdminFloatingDock,
  AdminSaveBarPanel,
} from '@/features/admin/components/AdminSaveBar';
import AdminSearchField from '@/features/admin/components/AdminSearchField';
import AdminSelectionBar from '@/features/admin/components/AdminSelectionBar';
import { CategoryFormModal } from '@/features/admin/components/tabs/category/CategoryFormModal';
import {
  type CategoryStatusFilter,
  describeCategoryCheck,
  matchesCategoryStatus,
} from '@/features/admin/components/tabs/category/categoryHealthView';
import { SortableCategoryRow } from '@/features/admin/components/tabs/category/SortableCategoryRow';
import { useAdminSourceActions } from '@/features/admin/hooks/useAdminSourceActions';
import { useCategoryHealth } from '@/features/admin/hooks/useCategoryHealth';
import { useKeySelection } from '@/features/admin/hooks/useKeySelection';
import { useLoadingState } from '@/features/admin/hooks/useLoadingState';
import { useSortDraft } from '@/features/admin/hooks/useSortDraft';
import {
  buttonStyles,
  checkboxStyles,
} from '@/features/admin/lib/buttonStyles';
import { MAX_BATCH_CATEGORIES } from '@/features/admin/lib/category-limits';
import { ADMIN_LIST_EMPTY_CLASS } from '@/features/admin/lib/list-layout';
import { sortByName } from '@/features/admin/lib/list-sort';
import { moveSelectedKeys } from '@/features/admin/lib/move-selected-keys';
import { showError, showSuccess } from '@/features/admin/lib/notifications';
import { CustomCategory } from '@/features/admin/types/internal';
import { parseSourceCategoryQuery } from '@/lib/source-category';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';
import { AdminConfig } from '@/types/admin';

type BatchAction = 'batch_enable' | 'batch_disable' | 'batch_delete';
const BATCH_LABELS: Record<BatchAction, string> = {
  batch_enable: '启用',
  batch_disable: '禁用',
  batch_delete: '删除',
};

const CATEGORY_TYPE_FILTERS = ['all', 'movie', 'tv', 'source'] as const;
type CategoryTypeFilter = (typeof CATEGORY_TYPE_FILTERS)[number];
type CategorySortMode = 'manual' | 'name';

const NO_CATEGORIES: CustomCategory[] = [];
const CATEGORY_LIST_STATE_CLASS = 'min-h-64 px-4 py-8';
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

function findBoundSource(
  category: CustomCategory,
  sourcesByKey: ReadonlyMap<string, AdminConfig['SourceConfig'][number]>,
) {
  if (category.type !== 'source') return undefined;
  const binding = parseSourceCategoryQuery(category.query);
  return binding ? sourcesByKey.get(binding.sourceKey) : undefined;
}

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
  const [statusFilter, setStatusFilter] = useState<CategoryStatusFilter>('all');
  const [typeFilter, setTypeFilter] = useState<CategoryTypeFilter>('all');
  const [sortMode, setSortMode] = useState<CategorySortMode>('manual');
  const categoryHealth = useCategoryHealth(config, !!config);
  const normalizedQuery = filterQuery.trim().toLowerCase();
  const isFiltering =
    normalizedQuery.length > 0 ||
    statusFilter !== 'all' ||
    typeFilter !== 'all';
  const resetView = () => {
    setFilterQuery('');
    setStatusFilter('all');
    setTypeFilter('all');
    setSortMode('manual');
  };
  const sourcesByKey = useMemo(
    () =>
      new Map(
        (config?.SourceConfig ?? []).map((source) => [source.key, source]),
      ),
    [config?.SourceConfig],
  );
  const visibleRows = useMemo(() => {
    const matched = categories.filter(
      (item) =>
        matchesCategoryStatus(
          item,
          statusFilter,
          categoryHealth.health.get(item.query),
          !!findBoundSource(item, sourcesByKey)?.disabled,
        ) &&
        (typeFilter === 'all' || item.type === typeFilter) &&
        [item.name, item.query].some((value) =>
          value?.toLowerCase().includes(normalizedQuery),
        ),
    );
    return sortMode === 'name'
      ? sortByName(matched, (item) => item.name || item.query)
      : matched;
  }, [
    categories,
    sourcesByKey,
    normalizedQuery,
    statusFilter,
    typeFilter,
    sortMode,
    categoryHealth.health,
  ]);
  const visibleKeys = useMemo(
    () => visibleRows.map(getCategoryKey),
    [visibleRows],
  );
  const [form, setForm] = useState<{
    mode: 'add' | 'edit';
    category: CustomCategory;
    original?: Pick<CustomCategory, 'query' | 'type'>;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CustomCategory | null>(null);

  const {
    selected: selectedCategories,
    toggle: toggleCategory,
    toggleAll: toggleAllCategories,
    clear: clearSelection,
    allVisibleSelected: selectAll,
  } = useKeySelection(visibleKeys, config);
  const [groupDragKey, setGroupDragKey] = useState<string | null>(null);
  const [batchTarget, setBatchTarget] = useState<{
    action: BatchAction;
    categories: Pick<CustomCategory, 'type' | 'query'>[];
    skipped: number;
  } | null>(null);
  const batchPending = isLoading('batchCategory');
  const isSortingLocked =
    isFiltering ||
    sortMode !== 'manual' ||
    isLoading('saveCategoryOrder') ||
    batchPending;
  const requestBatchOperation = (action: BatchAction) => {
    const selected = categories.filter((category) =>
      selectedCategories.has(getCategoryKey(category)),
    );
    if (!selected.length || batchPending) return;
    // 源站停用时界面不显示分类自身的开关，批量启停不能改写它
    const targets =
      action === 'batch_delete'
        ? selected
        : selected.filter(
            (category) => !findBoundSource(category, sourcesByKey)?.disabled,
          );
    if (!targets.length) {
      showToast('所选分类的源站均已停用，请先启用源站', 'error');
      return;
    }
    if (targets.length > MAX_BATCH_CATEGORIES) {
      showToast(
        `一次最多操作 ${MAX_BATCH_CATEGORIES} 个分类，当前已选 ${targets.length} 个`,
        'error',
      );
      return;
    }
    setBatchTarget({
      action,
      categories: targets.map(({ type, query }) => ({ type, query })),
      skipped: selected.length - targets.length,
    });
  };
  const handleConfirmBatch = async () => {
    if (!batchTarget || batchPending) return;
    try {
      const { action, categories: targets } = batchTarget;
      await withLoading('batchCategory', () =>
        callCategoryApi({ action, categories: targets }),
      );
      clearSelection();
      showSuccess(`已批量${BATCH_LABELS[batchTarget.action]}分类`);
    } catch (error) {
      showError(error, '批量操作失败');
      throw error;
    }
  };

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

  const handleCheck = async (category: CustomCategory) => {
    try {
      const result = await categoryHealth.check(category.query);
      if (!result) return;
      const message = `${category.name || category.query}：${describeCategoryCheck(result)}`;
      if (result.outcome === 'ok') showSuccess(message);
      else showToast(message, result.outcome === 'error' ? 'error' : 'notice');
    } catch (error) {
      showError(error, '检测分类失败');
    }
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

  const handleDragStart = ({ active }: DragStartEvent) => {
    const key = String(active.id);
    setGroupDragKey(
      selectedCategories.has(key) && selectedCategories.size > 1 ? key : null,
    );
  };
  const handleDragEnd = (event: DragEndEvent) => {
    setGroupDragKey(null);
    const { active, over } = event;
    if (isSortingLocked || !over || active.id === over.id) return;
    const keys = categories.map(getCategoryKey);
    setOrder(
      moveSelectedKeys(
        keys,
        String(active.id),
        String(over.id),
        selectedCategories,
      ),
    );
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
    return <ListLoadingState className={ADMIN_LIST_EMPTY_CLASS} />;
  }

  return (
    <div className='space-y-6'>
      {actionError && (
        <p role='alert' className='text-sm text-red-600'>
          {actionError}
        </p>
      )}
      <AdminListToolbar
        onReset={isFiltering || sortMode !== 'manual' ? resetView : undefined}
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
                setStatusFilter(value as CategoryStatusFilter)
              }
              options={[
                { value: 'all', label: '全部状态' },
                { value: 'enabled', label: '已启用' },
                { value: 'disabled', label: '已禁用' },
                { value: 'attention', label: '待处理' },
              ]}
              showSelectedIcon={false}
              ariaLabel='筛选分类状态'
            />
            <Select
              variant='pill'
              align='end'
              value={typeFilter}
              onChange={(value) =>
                setTypeFilter(
                  (CATEGORY_TYPE_FILTERS as readonly string[]).includes(value)
                    ? (value as CategoryTypeFilter)
                    : 'all',
                )
              }
              options={[
                { value: 'all', label: '全部类型' },
                { value: 'movie', label: '豆瓣电影' },
                { value: 'tv', label: '豆瓣电视剧' },
                { value: 'source', label: '源站分类' },
              ]}
              showSelectedIcon={false}
              ariaLabel='筛选分类类型'
            />
            <Select
              variant='pill'
              align='end'
              value={sortMode}
              onChange={(value) =>
                setSortMode(value === 'name' ? 'name' : 'manual')
              }
              options={[
                { value: 'manual', label: '手动排序' },
                { value: 'name', label: '按名称' },
              ]}
              showSelectedIcon={false}
              ariaLabel='分类排序方式'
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

      {categoryHealth.error &&
        !(statusFilter === 'attention' && visibleRows.length === 0) && (
          <div
            role='alert'
            className='flex flex-wrap items-center gap-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/30 dark:text-red-300'
          >
            <span>{categoryHealth.error}</span>
            <button
              type='button'
              className={buttonStyles.secondary}
              onClick={categoryHealth.refresh}
            >
              重试
            </button>
          </div>
        )}

      <div
        className='overflow-hidden rounded-xl ring-1 ring-gray-200 dark:ring-white/[0.06] [&:has([role=listbox])]:overflow-visible [&:has([role=menu])]:overflow-visible'
        data-list='category-list'
      >
        <div className='flex h-10 items-center gap-3 rounded-t-xl bg-gray-50 px-3 text-xs text-gray-500 dark:bg-white/[0.03] dark:text-gray-400'>
          <input
            type='checkbox'
            aria-label='全选当前分类'
            disabled={visibleRows.length === 0 || batchPending}
            checked={selectAll}
            onChange={(event) => toggleAllCategories(event.target.checked)}
            className={checkboxStyles}
          />
          <span className='tabular-nums'>
            {statusFilter === 'attention' &&
            (categoryHealth.loading || categoryHealth.error)
              ? categoryHealth.loading
                ? '读取运行状态中'
                : '运行状态读取失败'
              : `共 ${visibleRows.length} 个`}
          </span>
        </div>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragCancel={() => setGroupDragKey(null)}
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
                  {statusFilter === 'attention' && categoryHealth.loading ? (
                    <ListLoadingState className={CATEGORY_LIST_STATE_CLASS} />
                  ) : statusFilter === 'attention' && categoryHealth.error ? (
                    <LoadErrorState
                      className={CATEGORY_LIST_STATE_CLASS}
                      message={categoryHealth.error}
                      onRetry={categoryHealth.refresh}
                    />
                  ) : (
                    <ListEmptyState
                      className={
                        statusFilter === 'attention'
                          ? CATEGORY_LIST_STATE_CLASS
                          : ADMIN_LIST_EMPTY_CLASS
                      }
                      icon={isFiltering ? <SearchX /> : <FolderOpen />}
                      label={isFiltering ? '没有匹配的分类' : '暂无分类'}
                    />
                  )}
                </li>
              )}
              {visibleRows.map((category) => (
                <SortableCategoryRow
                  isSortingDisabled={isSortingLocked}
                  key={getCategoryKey(category)}
                  category={category}
                  isSelected={selectedCategories.has(getCategoryKey(category))}
                  isSelectionDisabled={batchPending}
                  isFollowingGroupDrag={
                    groupDragKey !== null &&
                    groupDragKey !== getCategoryKey(category) &&
                    selectedCategories.has(getCategoryKey(category))
                  }
                  onSelect={(checked, range) =>
                    toggleCategory(getCategoryKey(category), checked, range)
                  }
                  health={categoryHealth.health.get(category.query)}
                  healthLoading={categoryHealth.loading}
                  healthError={!!categoryHealth.error}
                  isChecking={categoryHealth.checking.has(category.query)}
                  onCheck={handleCheck}
                  sourceName={findBoundSource(category, sourcesByKey)?.name}
                  sourceDisabled={
                    !!findBoundSource(category, sourcesByKey)?.disabled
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

      {(selectedCategories.size > 0 || orderChanged) && (
        <AdminFloatingDock>
          {selectedCategories.size > 0 && (
            <AdminSelectionBar
              message={`已选 ${selectedCategories.size} 个分类`}
              onClear={() => {
                if (!batchPending) clearSelection();
              }}
            >
              <AdminBatchMenu
                disabled={batchPending}
                groups={[
                  {
                    items: (['batch_enable', 'batch_disable'] as const).map(
                      (action) => ({
                        label: BATCH_LABELS[action],
                        onSelect: () => requestBatchOperation(action),
                      }),
                    ),
                  },
                  {
                    items: [
                      {
                        label: '删除',
                        danger: true,
                        onSelect: () => requestBatchOperation('batch_delete'),
                      },
                    ],
                  },
                ]}
              />
            </AdminSelectionBar>
          )}
          {orderChanged && (
            <AdminSaveBarPanel
              message='排序已更改'
              saveLabel='保存排序'
              saving={isLoading('saveCategoryOrder')}
              onSave={handleSaveOrder}
              onDiscard={resetOrder}
            />
          )}
        </AdminFloatingDock>
      )}
      <ConfirmModal
        isOpen={!!batchTarget}
        title='确认操作'
        message={
          batchTarget
            ? `确定要${BATCH_LABELS[batchTarget.action]}选中的 ${batchTarget.categories.length} 个分类吗？${batchTarget.action === 'batch_delete' ? '此操作不可恢复！' : ''}${batchTarget.skipped ? `另有 ${batchTarget.skipped} 个分类因源站已停用而跳过。` : ''}`
            : undefined
        }
        onClose={() => setBatchTarget(null)}
        onConfirm={handleConfirmBatch}
        danger={batchTarget?.action === 'batch_delete'}
      />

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
