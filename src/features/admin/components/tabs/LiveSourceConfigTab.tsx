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
import { SearchX, Tv } from 'lucide-react';
import { useMemo, useState } from 'react';

import { ListEmptyState } from '@/components/ListState';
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
import { LiveSourceAddForm } from '@/features/admin/components/tabs/live-source/LiveSourceAddForm';
import { LiveSourceEditForm } from '@/features/admin/components/tabs/live-source/LiveSourceEditForm';
import { SortableLiveSourceRow } from '@/features/admin/components/tabs/live-source/SortableLiveSourceRow';
import { useAdminSourceActions } from '@/features/admin/hooks/useAdminSourceActions';
import { useKeySelection } from '@/features/admin/hooks/useKeySelection';
import { useLoadingState } from '@/features/admin/hooks/useLoadingState';
import { useSortDraft } from '@/features/admin/hooks/useSortDraft';
import { adminPost } from '@/features/admin/lib/api';
import {
  buttonStyles,
  checkboxStyles,
} from '@/features/admin/lib/buttonStyles';
import { ADMIN_LIST_EMPTY_CLASS } from '@/features/admin/lib/list-layout';
import { sortByName, sortByValueDesc } from '@/features/admin/lib/list-sort';
import { MAX_BATCH_LIVE_SOURCES } from '@/features/admin/lib/live-limits';
import { moveSelectedKeys } from '@/features/admin/lib/move-selected-keys';
import { showError, showSuccess } from '@/features/admin/lib/notifications';
import { LiveDataSource } from '@/features/admin/types/internal';
import { showToast } from '@/lib/toast';
import { getErrorMessage } from '@/lib/user-facing-error';
import { AdminConfig } from '@/types/admin';

type BatchAction = 'batch_enable' | 'batch_disable' | 'batch_delete';
const BATCH_LABELS: Record<BatchAction, string> = {
  batch_enable: '启用',
  batch_disable: '禁用',
  batch_delete: '删除',
};
type LiveStatusFilter = 'all' | 'enabled' | 'disabled';
type LiveSortMode = 'manual' | 'name' | 'channels';

const NO_LIVE_SOURCES: LiveDataSource[] = [];
const getLiveSourceKey = (source: LiveDataSource) => source.key;

const LiveSourceConfig = ({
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
    endpoint: '/api/admin/live',
    refreshConfig,
  });
  const {
    items: liveSources,
    orderChanged,
    setOrder,
    resetOrder,
  } = useSortDraft(
    config?.LiveConfig ?? NO_LIVE_SOURCES,
    getLiveSourceKey,
    onOrderDirtyChange,
  );
  const [filterQuery, setFilterQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<LiveStatusFilter>('all');
  const [sortMode, setSortMode] = useState<LiveSortMode>('manual');
  const normalizedQuery = filterQuery.trim().toLowerCase();
  const isFiltering = normalizedQuery.length > 0 || statusFilter !== 'all';
  const resetView = () => {
    setFilterQuery('');
    setStatusFilter('all');
    setSortMode('manual');
  };
  const visibleRows = useMemo(() => {
    const matched = liveSources.filter(
      (item) =>
        (statusFilter === 'all' ||
          (statusFilter === 'disabled' ? item.disabled : !item.disabled)) &&
        [item.name, item.key, item.url].some((value) =>
          value?.toLowerCase().includes(normalizedQuery),
        ),
    );
    switch (sortMode) {
      case 'name':
        return sortByName(matched, (item) => item.name);
      case 'channels':
        return sortByValueDesc(matched, (item) => item.channelNumber ?? 0);
      default:
        return matched;
    }
  }, [liveSources, normalizedQuery, statusFilter, sortMode]);
  const visibleKeys = useMemo(
    () => visibleRows.map(getLiveSourceKey),
    [visibleRows],
  );
  const {
    selected: selectedLiveSources,
    toggle: toggleLiveSource,
    toggleAll: toggleAllLiveSources,
    clear: clearSelection,
    allVisibleSelected: selectAll,
  } = useKeySelection(visibleKeys, config);
  const [groupDragKey, setGroupDragKey] = useState<string | null>(null);
  const [batchTarget, setBatchTarget] = useState<{
    action: BatchAction;
    keys: string[];
  } | null>(null);
  const batchPending = isLoading('batchLiveSource');
  const isSortingLocked =
    isFiltering ||
    sortMode !== 'manual' ||
    isLoading('saveLiveSourceOrder') ||
    batchPending;
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingLiveSource, setEditingLiveSource] =
    useState<LiveDataSource | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LiveDataSource | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [newLiveSource, setNewLiveSource] = useState<LiveDataSource>({
    name: '',
    key: '',
    url: '',
    ua: '',
    epg: '',
    disabled: false,
    from: 'custom',
  });

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 150,
        tolerance: 5,
      },
    }),
  );

  const callLiveSourceApi = async (body: Record<string, unknown>) => {
    setActionError('');
    await runAction({ ...body });
  };

  const handleToggleEnable = (key: string) => {
    const target = liveSources.find((s) => s.key === key);
    if (!target) return;
    const action = target.disabled ? 'enable' : 'disable';
    withLoading(`toggleLiveSource_${key}`, () =>
      callLiveSourceApi({ action, key }),
    ).catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const handleDelete = (key: string) => {
    const target = liveSources.find((source) => source.key === key);
    if (!target) return;
    setDeleteTarget(target);
  };

  const handleConfirmDelete = () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    withLoading(`deleteLiveSource_${target.key}`, () =>
      callLiveSourceApi({ action: 'delete', key: target.key }),
    ).catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const handleRefreshLiveSources = async () => {
    if (isRefreshing) return;

    await withLoading('refreshLiveSources', async () => {
      setIsRefreshing(true);
      try {
        const result = await adminPost<{
          refreshed: number;
          failed: { key: string; name: string }[];
          liveDisabled?: boolean;
        }>('/api/admin/live/refresh', {}, '刷新失败');
        await refreshConfig();
        if (result.liveDisabled) {
          showToast('直播未开启，已跳过刷新', 'info');
        } else if (result.failed.length > 0) {
          showToast(
            `已刷新 ${result.refreshed} 个直播源，${result.failed.length} 个失败：${result.failed.map((source) => source.name).join('、')}`,
            'error',
          );
        } else {
          showToast('直播源已刷新', 'success');
        }
      } catch (err) {
        showError(err, '刷新失败');
      } finally {
        setIsRefreshing(false);
      }
    });
  };

  const handleAddLiveSource = () => {
    if (!newLiveSource.name || !newLiveSource.key || !newLiveSource.url) return;
    setFormError('');
    withLoading('addLiveSource', async () => {
      await callLiveSourceApi({
        action: 'add',
        key: newLiveSource.key,
        name: newLiveSource.name,
        url: newLiveSource.url,
        ua: newLiveSource.ua,
        epg: newLiveSource.epg,
      });
      setNewLiveSource({
        name: '',
        key: '',
        url: '',
        epg: '',
        ua: '',
        disabled: false,
        from: 'custom',
      });
      setShowAddForm(false);
    }).catch((error) => setFormError(getErrorMessage(error, '操作失败')));
  };

  const handleEditLiveSource = () => {
    if (!editingLiveSource || !editingLiveSource.name || !editingLiveSource.url)
      return;
    setFormError('');
    withLoading('editLiveSource', async () => {
      await callLiveSourceApi({
        action: 'edit',
        key: editingLiveSource.key,
        name: editingLiveSource.name,
        url: editingLiveSource.url,
        ua: editingLiveSource.ua,
        epg: editingLiveSource.epg,
      });
      setEditingLiveSource(null);
    }).catch((error) => setFormError(getErrorMessage(error, '操作失败')));
  };

  const handleCancelEdit = () => {
    setEditingLiveSource(null);
  };

  const requestBatchOperation = (action: BatchAction) => {
    const keys = liveSources
      .map(getLiveSourceKey)
      .filter((key) => selectedLiveSources.has(key));
    if (!keys.length || batchPending) return;
    if (keys.length > MAX_BATCH_LIVE_SOURCES) {
      showToast(
        `一次最多操作 ${MAX_BATCH_LIVE_SOURCES} 个直播源，当前已选 ${keys.length} 个`,
        'error',
      );
      return;
    }
    setBatchTarget({ action, keys });
  };

  const handleConfirmBatch = async () => {
    if (!batchTarget || batchPending) return;
    try {
      await withLoading('batchLiveSource', () =>
        callLiveSourceApi({
          action: batchTarget.action,
          keys: batchTarget.keys,
        }),
      );
      clearSelection();
      showSuccess(`已批量${BATCH_LABELS[batchTarget.action]}直播源`);
    } catch (error) {
      showError(error, '批量操作失败');
      throw error;
    }
  };

  const handleDragStart = ({ active }: DragStartEvent) => {
    const key = String(active.id);
    setGroupDragKey(
      selectedLiveSources.has(key) && selectedLiveSources.size > 1 ? key : null,
    );
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setGroupDragKey(null);
    const { active, over } = event;
    if (isSortingLocked || !over || active.id === over.id) return;
    setOrder(
      moveSelectedKeys(
        liveSources.map(getLiveSourceKey),
        String(active.id),
        String(over.id),
        selectedLiveSources,
      ),
    );
  };

  const handleSaveOrder = () => {
    const order = liveSources.map((s) => s.key);
    withLoading('saveLiveSourceOrder', () =>
      callLiveSourceApi({ action: 'sort', order }),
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
        onReset={isFiltering || sortMode !== 'manual' ? resetView : undefined}
        search={
          <AdminSearchField
            value={filterQuery}
            onChange={setFilterQuery}
            label='搜索直播源'
          />
        }
        filters={
          <>
            <Select
              variant='pill'
              align='end'
              value={statusFilter}
              onChange={(value) => setStatusFilter(value as LiveStatusFilter)}
              options={[
                { value: 'all', label: '全部状态' },
                { value: 'enabled', label: '已启用' },
                { value: 'disabled', label: '已禁用' },
              ]}
              showSelectedIcon={false}
              ariaLabel='筛选直播源状态'
            />
            <Select
              variant='pill'
              align='end'
              value={sortMode}
              onChange={(value) => setSortMode(value as LiveSortMode)}
              options={[
                { value: 'manual', label: '手动排序' },
                { value: 'channels', label: '频道最多' },
                { value: 'name', label: '按名称' },
              ]}
              showSelectedIcon={false}
              ariaLabel='直播源排序方式'
            />
          </>
        }
        actions={
          <button
            onClick={() => {
              setFormError('');
              setShowAddForm(true);
              setEditingLiveSource(null);
            }}
            className={buttonStyles.primary}
          >
            添加直播源
          </button>
        }
      />

      <LiveSourceAddForm
        error={formError}
        newLiveSource={newLiveSource}
        isOpen={showAddForm}
        onChange={setNewLiveSource}
        onSubmit={handleAddLiveSource}
        onCancel={() => setShowAddForm(false)}
        isSubmitting={isLoading('addLiveSource')}
      />

      <LiveSourceEditForm
        error={formError}
        editingLiveSource={editingLiveSource}
        isOpen={!!editingLiveSource}
        onChange={setEditingLiveSource}
        onSubmit={handleEditLiveSource}
        onCancel={handleCancelEdit}
        isSubmitting={isLoading('editLiveSource')}
      />

      <div
        className='overflow-hidden rounded-xl ring-1 ring-gray-200 dark:ring-white/[0.06] [&:has([role=listbox])]:overflow-visible [&:has([role=menu])]:overflow-visible'
        data-list='live-source-list'
      >
        <div className='flex h-10 items-center gap-3 rounded-t-xl bg-gray-50 px-3 text-xs text-gray-500 dark:bg-white/[0.03] dark:text-gray-400'>
          <input
            type='checkbox'
            aria-label='全选当前直播源'
            disabled={visibleRows.length === 0 || batchPending}
            checked={selectAll}
            onChange={(event) => toggleAllLiveSources(event.target.checked)}
            className={checkboxStyles}
          />
          <span className='tabular-nums'>{`共 ${visibleRows.length} 个`}</span>
          <button
            onClick={handleRefreshLiveSources}
            disabled={isRefreshing || isLoading('refreshLiveSources')}
            className={`ml-auto ${buttonStyles.outline}`}
          >
            {isRefreshing || isLoading('refreshLiveSources')
              ? '刷新中...'
              : '刷新直播源'}
          </button>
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
            items={visibleRows.map((s) => s.key)}
            strategy={verticalListSortingStrategy}
          >
            <ul
              aria-label='直播源列表'
              className='divide-y divide-gray-200 dark:divide-white/[0.06]'
            >
              {visibleRows.length === 0 && (
                <li>
                  <ListEmptyState
                    className={ADMIN_LIST_EMPTY_CLASS}
                    icon={isFiltering ? <SearchX /> : <Tv />}
                    label={isFiltering ? '没有匹配的直播源' : '暂无直播源'}
                  />
                </li>
              )}
              {visibleRows.map((liveSource) => (
                <SortableLiveSourceRow
                  isSortingDisabled={isSortingLocked}
                  key={liveSource.key}
                  liveSource={liveSource}
                  isSelected={selectedLiveSources.has(liveSource.key)}
                  isSelectionDisabled={batchPending}
                  isFollowingGroupDrag={
                    groupDragKey !== null &&
                    groupDragKey !== liveSource.key &&
                    selectedLiveSources.has(liveSource.key)
                  }
                  onSelect={(checked, range) =>
                    toggleLiveSource(liveSource.key, checked, range)
                  }
                  isToggleLoading={isLoading(
                    `toggleLiveSource_${liveSource.key}`,
                  )}
                  isEditLoading={isLoading('editLiveSource')}
                  isDeleteLoading={isLoading(
                    `deleteLiveSource_${liveSource.key}`,
                  )}
                  onToggleEnable={handleToggleEnable}
                  onEdit={setEditingLiveSource}
                  onDelete={handleDelete}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      </div>

      {(selectedLiveSources.size > 0 || orderChanged) && (
        <AdminFloatingDock>
          {selectedLiveSources.size > 0 && (
            <AdminSelectionBar
              message={`已选 ${selectedLiveSources.size} 个直播源`}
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
              saving={isLoading('saveLiveSourceOrder')}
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
            ? `确定要${BATCH_LABELS[batchTarget.action]}选中的 ${batchTarget.keys.length} 个直播源吗？${batchTarget.action === 'batch_delete' ? '此操作不可恢复！' : ''}`
            : undefined
        }
        onClose={() => setBatchTarget(null)}
        onConfirm={handleConfirmBatch}
        danger={batchTarget?.action === 'batch_delete'}
      />

      <ConfirmModal
        isOpen={!!deleteTarget}
        title='确认删除直播源'
        message={
          deleteTarget
            ? `确定要删除直播源「${deleteTarget.name}」吗？`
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

export default LiveSourceConfig;
