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
import { AlertTriangle, SearchX, Video } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { ListEmptyState, ListLoadingState } from '@/components/ListState';
import ConfirmModal from '@/components/modals/ConfirmModal';
import Select from '@/components/Select';
import {
  useAdminAlerts,
  useRefreshAdminAlerts,
} from '@/features/admin/components/AdminAlertsProvider';
import AdminListToolbar from '@/features/admin/components/AdminListToolbar';
import {
  AdminFloatingDock,
  AdminSaveBarPanel,
} from '@/features/admin/components/AdminSaveBar';
import AdminSearchField from '@/features/admin/components/AdminSearchField';
import AdminSelectionBar from '@/features/admin/components/AdminSelectionBar';
import { BatchSourceMenu } from '@/features/admin/components/tabs/video-source/BatchSourceMenu';
import { SortableSourceRow } from '@/features/admin/components/tabs/video-source/SortableSourceRow';
import {
  getProxyStutterNotice,
  isSourceCleanupCandidate,
  sortByHealth,
} from '@/features/admin/components/tabs/video-source/sourceHealthView';
import { buildSourceRouteViews } from '@/features/admin/components/tabs/video-source/sourceRouteView';
import {
  SOURCE_ROW_HEADER_CLASS,
  SourceColumnHeaders,
} from '@/features/admin/components/tabs/video-source/sourceRowColumns';
import { SourceValidationModal } from '@/features/admin/components/tabs/video-source/SourceValidationModal';
import { VideoSourceAddForm } from '@/features/admin/components/tabs/video-source/VideoSourceAddForm';
import { VideoSourceEditForm } from '@/features/admin/components/tabs/video-source/VideoSourceEditForm';
import { useAdminSourceActions } from '@/features/admin/hooks/useAdminSourceActions';
import { useKeySelection } from '@/features/admin/hooks/useKeySelection';
import { useLoadingState } from '@/features/admin/hooks/useLoadingState';
import { useSortDraft } from '@/features/admin/hooks/useSortDraft';
import { useSourceBatchOperation } from '@/features/admin/hooks/useSourceBatchOperation';
import {
  SOURCE_INSIGHT_DAYS,
  useSourceInsights,
  useSourceUsage,
} from '@/features/admin/hooks/useSourceInsights';
import { useSourceValidation } from '@/features/admin/hooks/useSourceValidation';
import {
  type AdminSourceAlertDetail,
  ADMIN_SOURCE_FOCUS_PARAM,
} from '@/features/admin/lib/admin-alerts';
import {
  buttonStyles,
  checkboxStyles,
} from '@/features/admin/lib/buttonStyles';
import { ADMIN_LIST_EMPTY_CLASS } from '@/features/admin/lib/list-layout';
import { sortByName, sortByValueDesc } from '@/features/admin/lib/list-sort';
import { moveSelectedKeys } from '@/features/admin/lib/move-selected-keys';
import { DataSource } from '@/features/admin/types/internal';
import { useModalState } from '@/hooks/useModalState';
import {
  type SourceProxyMode,
  DEFAULT_SOURCE_PROXY_MODE,
} from '@/lib/proxy-modes';
import type { SourceHealthReportItem } from '@/lib/source-quality-policy';
import { getErrorMessage } from '@/lib/user-facing-error';
import { AdminConfig } from '@/types/admin';

const SOURCE_HEALTH_FILTERS = [
  'all',
  'alert',
  'cleanup',
  'enabled',
  'disabled',
] as const;
type SourceHealthFilter = (typeof SOURCE_HEALTH_FILTERS)[number];

function isSourceHealthFilter(value: string): value is SourceHealthFilter {
  return (SOURCE_HEALTH_FILTERS as readonly string[]).includes(value);
}
const SOURCE_FOCUS_HIGHLIGHT_MS = 4000;
const SOURCE_SORT_MODES = ['manual', 'quality', 'usage', 'name'] as const;
type SourceSortMode = (typeof SOURCE_SORT_MODES)[number];

function isSourceSortMode(value: string): value is SourceSortMode {
  return (SOURCE_SORT_MODES as readonly string[]).includes(value);
}

function matchesSourceHealthFilter(
  filter: SourceHealthFilter,
  source: DataSource,
  isAlerting: boolean,
  health: SourceHealthReportItem | undefined,
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'alert':
      return isAlerting;
    case 'cleanup':
      return isSourceCleanupCandidate(health);
    case 'enabled':
      return !source.disabled;
    case 'disabled':
      return !!source.disabled;
  }
}
const NO_SOURCES: DataSource[] = [];
const getSourceKey = (source: DataSource) => source.key;

const VideoSourceConfig = ({
  config,
  refreshConfig,
  onOrderDirtyChange,
}: {
  config: AdminConfig | null;
  refreshConfig: () => Promise<void>;
  onOrderDirtyChange?: (dirty: boolean) => void;
}) => {
  const [batchError, setBatchError] = useState('');
  const [batchPending, setBatchPending] = useState(false);
  const [formError, setFormError] = useState('');
  const [actionError, setActionError] = useState('');
  const { isLoading, withLoading } = useLoadingState();
  const { runAction } = useAdminSourceActions({
    endpoint: '/api/admin/source',
    refreshConfig,
  });
  const {
    items: sources,
    orderChanged,
    setOrder,
    resetOrder,
  } = useSortDraft(
    config?.SourceConfig ?? NO_SOURCES,
    getSourceKey,
    onOrderDirtyChange,
  );
  const {
    routeStats,
    proxyFailures,
    playFailures,
    health: sourceHealth,
    routeStatsLoaded,
    healthLoaded,
    refresh: refreshSourceInsights,
  } = useSourceInsights(config, Boolean(config?.SourceConfig));
  const sourceUsage = useSourceUsage(Boolean(config?.SourceConfig));
  const proxyStutterNotice = useMemo(
    () => getProxyStutterNotice(sourceHealth.values()),
    [sourceHealth],
  );
  const sourceRouteStats = useMemo(
    () => buildSourceRouteViews(routeStats, proxyFailures, playFailures),
    [routeStats, proxyFailures, playFailures],
  );
  const adminAlerts = useAdminAlerts();
  const refreshAdminAlerts = useRefreshAdminAlerts();
  const sourceAlerts = useMemo(
    () =>
      new Map(
        adminAlerts.flatMap((alert): [string, AdminSourceAlertDetail][] =>
          alert.sourceDetail
            ? [[alert.sourceDetail.source, alert.sourceDetail]]
            : [],
        ),
      ),
    [adminAlerts],
  );
  const [filterQuery, setFilterQuery] = useState('');
  const [healthFilter, setHealthFilter] = useState<SourceHealthFilter>('all');
  const [routeFilter, setRouteFilter] = useState<'all' | SourceProxyMode>(
    'all',
  );
  const [sortMode, setSortMode] = useState<SourceSortMode>('manual');
  const normalizedQuery = filterQuery.trim().toLowerCase();
  const isFiltering =
    normalizedQuery.length > 0 ||
    healthFilter !== 'all' ||
    routeFilter !== 'all';
  const isSortingLocked =
    isFiltering || sortMode !== 'manual' || isLoading('saveSourceOrder');
  const resetView = () => {
    setFilterQuery('');
    setHealthFilter('all');
    setRouteFilter('all');
    setSortMode('manual');
  };
  const alertCount = useMemo(
    () => sources.filter((item) => sourceAlerts.has(item.key)).length,
    [sources, sourceAlerts],
  );
  const visibleRows = useMemo(() => {
    const matched = sources.filter(
      (item) =>
        matchesSourceHealthFilter(
          healthFilter,
          item,
          sourceAlerts.has(item.key),
          sourceHealth.get(item.key),
        ) &&
        (routeFilter === 'all' ||
          (item.proxyMode ?? DEFAULT_SOURCE_PROXY_MODE) === routeFilter) &&
        [item.name, item.key, item.api, item.detail].some((value) =>
          value?.toLowerCase().includes(normalizedQuery),
        ),
    );
    switch (sortMode) {
      case 'quality':
        return sortByHealth(matched, sourceHealth);
      case 'usage':
        return sortByValueDesc(
          matched,
          (item) => sourceUsage?.get(item.key)?.watchSeconds ?? 0,
        );
      case 'name':
        return sortByName(matched, (item) => item.name);
      default:
        return matched;
    }
  }, [
    sources,
    sourceAlerts,
    sourceHealth,
    sourceUsage,
    healthFilter,
    routeFilter,
    sortMode,
    normalizedQuery,
  ]);
  const visibleKeys = useMemo(
    () => visibleRows.map(getSourceKey),
    [visibleRows],
  );

  // 从告警跳转来时定位到该源：清掉会把它筛掉的条件，滚到该行并短暂高亮，随后移除地址参数
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const focusSourceKey = searchParams.get(ADMIN_SOURCE_FOCUS_PARAM);
  const [highlightedSourceKey, setHighlightedSourceKey] = useState<
    string | null
  >(null);
  useEffect(() => {
    if (!focusSourceKey || !sources.length) return;
    const params = new URLSearchParams(searchParams.toString());
    params.delete(ADMIN_SOURCE_FOCUS_PARAM);
    router.replace(`${pathname}?${params}`, { scroll: false });
    if (!sources.some((item) => item.key === focusSourceKey)) return;
    setFilterQuery('');
    setHealthFilter('all');
    setRouteFilter('all');
    setHighlightedSourceKey(focusSourceKey);
  }, [focusSourceKey, sources, searchParams, router, pathname]);
  useEffect(() => {
    if (!highlightedSourceKey) return;
    const frame = requestAnimationFrame(() => {
      Array.from(document.querySelectorAll<HTMLElement>('[data-source-key]'))
        .find((row) => row.dataset.sourceKey === highlightedSourceKey)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    const timer = setTimeout(
      () => setHighlightedSourceKey(null),
      SOURCE_FOCUS_HIGHLIGHT_MS,
    );
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [highlightedSourceKey]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingSource, setEditingSource] = useState<DataSource | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DataSource | null>(null);
  const [groupDragKey, setGroupDragKey] = useState<string | null>(null);
  const [newSource, setNewSource] = useState<DataSource>({
    name: '',
    key: '',
    api: '',
    detail: '',
    disabled: false,
    from: 'config',
  });

  const {
    selected: selectedSources,
    toggle: handleSelectSource,
    toggleAll: handleSelectAll,
    clear: clearSelection,
    allVisibleSelected: selectAll,
  } = useKeySelection(visibleKeys, config);

  const [showValidationModal, setShowValidationModal, openValidationModal] =
    useModalState(false);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [pendingValidationSourceKeys, setPendingValidationSourceKeys] =
    useState<string[] | null>(null);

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

  const callSourceApi = useCallback(
    async (body: Record<string, unknown>) => {
      setActionError('');
      await runAction({ ...body });
    },
    [runAction],
  );

  const handleToggleEnable = (key: string) => {
    const target = sources.find((s) => s.key === key);
    if (!target) return;
    const action = target.disabled ? 'enable' : 'disable';
    withLoading(`toggleSource_${key}`, () =>
      callSourceApi({ action, key }),
    ).catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const handleChangeProxyMode = (key: string, proxyMode: SourceProxyMode) => {
    const target = sources.find((s) => s.key === key);
    if (
      !target ||
      (target.proxyMode || DEFAULT_SOURCE_PROXY_MODE) === proxyMode
    ) {
      return;
    }
    withLoading(`proxyMode_${key}`, () =>
      callSourceApi({ action: 'set_proxy_mode', key, proxyMode }),
    ).catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const handleToggleNsfw = (key: string) => {
    const target = sources.find((s) => s.key === key);
    if (!target) return;
    withLoading(`nsfw_${key}`, () =>
      callSourceApi({ action: 'set_nsfw', key, nsfw: !target.nsfw }),
    ).catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const handleToggleAdminOnly = (key: string) => {
    const target = sources.find((s) => s.key === key);
    if (!target) return;
    withLoading(`adminOnly_${key}`, () =>
      callSourceApi({
        action: 'set_admin_only',
        key,
        adminOnly: !target.adminOnly,
      }),
    ).catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const handleToggleBrowse = (key: string) => {
    const target = sources.find((s) => s.key === key);
    if (!target) return;
    withLoading(`browseDisabled_${key}`, () =>
      callSourceApi({
        action: 'set_browse_disabled',
        key,
        browseDisabled: !target.browseDisabled,
      }),
    ).catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const handleDelete = (key: string) => {
    const target = sources.find((source) => source.key === key);
    if (!target) return;
    setDeleteTarget(target);
  };

  const handleConfirmDelete = () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    withLoading(`deleteSource_${target.key}`, () =>
      callSourceApi({ action: 'delete', key: target.key }),
    ).catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const handleAddSource = () => {
    if (!newSource.name || !newSource.key || !newSource.api) return;
    setFormError('');
    withLoading('addSource', async () => {
      await callSourceApi({
        action: 'add',
        key: newSource.key,
        name: newSource.name,
        api: newSource.api,
        detail: newSource.detail,
      });
      setNewSource({
        name: '',
        key: '',
        api: '',
        detail: '',
        disabled: false,
        from: 'custom',
      });
      setShowAddForm(false);
    }).catch((error) => setFormError(getErrorMessage(error, '操作失败')));
  };

  const handleEditSource = () => {
    if (!editingSource || !editingSource.name || !editingSource.api) return;
    setFormError('');
    withLoading('editSource', async () => {
      await callSourceApi({
        action: 'edit',
        key: editingSource.key,
        name: editingSource.name,
        api: editingSource.api,
        detail: editingSource.detail || '',
      });
      setEditingSource(null);
    }).catch((error) => setFormError(getErrorMessage(error, '操作失败')));
  };

  const handleDragStart = ({ active }: DragStartEvent) => {
    const key = String(active.id);
    setGroupDragKey(
      selectedSources.has(key) && selectedSources.size > 1 ? key : null,
    );
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setGroupDragKey(null);
    const { active, over } = event;
    if (isSortingLocked || !over || active.id === over.id) return;
    setOrder(
      moveSelectedKeys(
        sources.map(getSourceKey),
        String(active.id),
        String(over.id),
        selectedSources,
      ),
    );
  };

  const handleSaveOrder = () => {
    const order = sources.map((s) => s.key);
    withLoading('saveSourceOrder', () =>
      callSourceApi({ action: 'sort', order }),
    )
      .then(resetOrder)
      .catch((error) => setActionError(getErrorMessage(error, '操作失败')));
  };

  const {
    isValidating,
    error: validationError,
    startValidation,
    getValidationStatus,
  } = useSourceValidation({
    sources,
    onComplete: () => {
      refreshSourceInsights();
      refreshAdminAlerts();
    },
  });

  const handleOpenValidationModal = (sourceKeys?: string[]) => {
    setSearchKeyword('');
    setPendingValidationSourceKeys(sourceKeys || null);
    openValidationModal();
  };

  const handleCloseValidationModal = () => {
    setShowValidationModal(false);
    setSearchKeyword('');
    setPendingValidationSourceKeys(null);
  };

  const handleStartValidation = async () => {
    const keyword = searchKeyword;
    setShowValidationModal(false);
    setSearchKeyword('');
    const sourceKeys = pendingValidationSourceKeys || undefined;
    setPendingValidationSourceKeys(null);
    await withLoading('validateSources', async () => {
      await startValidation(keyword, sourceKeys);
    });
  };

  const handleValidateSource = (key: string) => {
    handleOpenValidationModal([key]);
  };

  const handleBatchValidation = () => {
    if (selectedSources.size === 0) {
      setActionError('请选择至少一个视频源');
      return;
    }
    handleOpenValidationModal(Array.from(selectedSources));
  };

  const { confirmModal, requestBatchOperation } = useSourceBatchOperation({
    selectedSources,
    onClearSelection: clearSelection,
    callSourceApi,
    withLoading,
  });

  if (!config) {
    return <ListLoadingState className={ADMIN_LIST_EMPTY_CLASS} />;
  }

  const isAnyBatchLoading =
    isLoading('batchSource_batch_enable') ||
    isLoading('batchSource_batch_disable') ||
    isLoading('batchSource_batch_delete') ||
    isLoading('batchSource_batch_set_proxy_mode_browser') ||
    isLoading('batchSource_batch_set_proxy_mode_server') ||
    isLoading('batchSource_batch_set_proxy_mode_auto') ||
    isLoading('batchSource_batch_set_browse_disabled') ||
    isLoading('batchSource_batch_set_admin_only_on') ||
    isLoading('batchSource_batch_set_admin_only_off');

  return (
    <div className='space-y-6'>
      {validationError && (
        <p role='alert' className='text-sm text-red-600'>
          {validationError}
        </p>
      )}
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
            label='搜索视频源'
          />
        }
        filters={
          <>
            <Select
              variant='pill'
              align='end'
              value={healthFilter}
              onChange={(value) =>
                setHealthFilter(isSourceHealthFilter(value) ? value : 'all')
              }
              options={[
                { value: 'all', label: '全部状态' },
                ...(alertCount > 0 || healthFilter === 'alert'
                  ? [{ value: 'alert', label: '告警中' }]
                  : []),
                { value: 'cleanup', label: '待清理' },
                { value: 'enabled', label: '已启用' },
                { value: 'disabled', label: '已禁用' },
              ]}
              showSelectedIcon={false}
              ariaLabel='筛选视频源状态'
            />
            <Select
              variant='pill'
              align='end'
              value={routeFilter}
              onChange={(value) =>
                setRouteFilter(value as 'all' | SourceProxyMode)
              }
              options={[
                { value: 'all', label: '全部线路' },
                { value: 'auto', label: '自动' },
                { value: 'browser', label: '直连' },
                { value: 'server', label: '代理' },
                { value: 'relay', label: '清单中转' },
              ]}
              showSelectedIcon={false}
              ariaLabel='筛选视频源线路'
            />
            <Select
              variant='pill'
              align='end'
              value={sortMode}
              onChange={(value) =>
                setSortMode(isSourceSortMode(value) ? value : 'manual')
              }
              options={[
                { value: 'manual', label: '手动排序' },
                { value: 'quality', label: '质量优先' },
                { value: 'usage', label: '观看最多' },
                { value: 'name', label: '按名称' },
              ]}
              showSelectedIcon={false}
              ariaLabel='视频源排序方式'
            />
          </>
        }
        actions={
          <button
            onClick={() => {
              setFormError('');
              setShowAddForm(true);
              setEditingSource(null);
            }}
            className={buttonStyles.primary}
          >
            添加视频源
          </button>
        }
      />

      <VideoSourceAddForm
        error={formError}
        newSource={newSource}
        isOpen={showAddForm}
        onChange={setNewSource}
        onSubmit={handleAddSource}
        onCancel={() => setShowAddForm(false)}
        isSubmitting={isLoading('addSource')}
      />

      <VideoSourceEditForm
        error={formError}
        editingSource={editingSource}
        isOpen={!!editingSource}
        onChange={setEditingSource}
        onSubmit={handleEditSource}
        onCancel={() => setEditingSource(null)}
        isSubmitting={isLoading('editSource')}
      />

      <div
        className='overflow-hidden rounded-xl ring-1 ring-gray-200 dark:ring-white/[0.06] [&:has([role=listbox])]:overflow-visible'
        data-list='source-list'
      >
        <div className={SOURCE_ROW_HEADER_CLASS}>
          <div className='flex h-6 min-w-0 flex-1 items-center gap-3'>
            <input
              type='checkbox'
              aria-label='全选当前视频源'
              disabled={visibleRows.length === 0}
              checked={selectAll}
              onChange={(e) => handleSelectAll(e.target.checked)}
              className={`shrink-0 ${checkboxStyles}`}
            />
            <span className='shrink-0 tabular-nums'>
              共 {visibleRows.length} 个
            </span>
            {/* 放进定高表头，健康数据晚到时不推动列表 */}
            {proxyStutterNotice && (
              <p
                role='status'
                title={proxyStutterNotice}
                className='flex min-w-0 items-center gap-1.5 text-amber-700 dark:text-amber-300'
              >
                <AlertTriangle
                  aria-hidden='true'
                  className='h-3.5 w-3.5 shrink-0'
                />
                <span className='truncate'>{proxyStutterNotice}</span>
              </p>
            )}
          </div>
          <SourceColumnHeaders />
        </div>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setGroupDragKey(null)}
          autoScroll={true}
          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        >
          <SortableContext
            items={visibleRows.map((s) => s.key)}
            strategy={verticalListSortingStrategy}
          >
            <ul
              aria-label='视频源列表'
              className='divide-y divide-gray-200 dark:divide-white/[0.06]'
            >
              {visibleRows.length === 0 && (
                <li>
                  <ListEmptyState
                    className={ADMIN_LIST_EMPTY_CLASS}
                    icon={isFiltering ? <SearchX /> : <Video />}
                    label={isFiltering ? '没有匹配的视频源' : '暂无视频源'}
                  />
                </li>
              )}
              {visibleRows.map((source) => (
                <SortableSourceRow
                  isSortingDisabled={isSortingLocked}
                  key={source.key}
                  source={source}
                  isSelected={selectedSources.has(source.key)}
                  isFollowingGroupDrag={
                    groupDragKey !== null &&
                    groupDragKey !== source.key &&
                    selectedSources.has(source.key)
                  }
                  validationStatus={getValidationStatus(source.key)}
                  sourceRouteStats={sourceRouteStats[source.key] || null}
                  sourceHealth={sourceHealth.get(source.key) || null}
                  sourceAlert={sourceAlerts.get(source.key) || null}
                  isHighlighted={highlightedSourceKey === source.key}
                  healthDays={SOURCE_INSIGHT_DAYS}
                  sourceUsage={sourceUsage?.get(source.key) || null}
                  isHealthLoading={!healthLoaded}
                  isRouteStatsLoading={!routeStatsLoaded}
                  isUsageLoading={sourceUsage === null}
                  isProxyModeLoading={isLoading(`proxyMode_${source.key}`)}
                  isToggleLoading={isLoading(`toggleSource_${source.key}`)}
                  isAdminOnlyLoading={isLoading(`adminOnly_${source.key}`)}
                  isBrowseLoading={isLoading(`browseDisabled_${source.key}`)}
                  isNsfwLoading={isLoading(`nsfw_${source.key}`)}
                  onToggleNsfw={handleToggleNsfw}
                  isDeleteLoading={isLoading(`deleteSource_${source.key}`)}
                  isValidationLoading={isValidating}
                  onSelectSource={handleSelectSource}
                  onChangeProxyMode={handleChangeProxyMode}
                  onToggleEnable={handleToggleEnable}
                  onToggleAdminOnly={handleToggleAdminOnly}
                  onToggleBrowse={handleToggleBrowse}
                  onValidate={handleValidateSource}
                  onEdit={(source) => {
                    setEditingSource(source);
                    setShowAddForm(false);
                  }}
                  onDelete={handleDelete}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      </div>

      {(selectedSources.size > 0 || orderChanged) && (
        <AdminFloatingDock>
          {selectedSources.size > 0 && (
            <AdminSelectionBar
              message={`已选 ${selectedSources.size} 个视频源`}
              onClear={clearSelection}
            >
              <BatchSourceMenu
                selectedCount={selectedSources.size}
                isEnableLoading={isLoading('batchSource_batch_enable')}
                isDisableLoading={isLoading('batchSource_batch_disable')}
                isDeleteLoading={isLoading('batchSource_batch_delete')}
                isValidationLoading={isValidating}
                isBrowserRouteLoading={isLoading(
                  'batchSource_batch_set_proxy_mode_browser',
                )}
                isServerRouteLoading={isLoading(
                  'batchSource_batch_set_proxy_mode_server',
                )}
                isRelayRouteLoading={isLoading(
                  'batchSource_batch_set_proxy_mode_relay',
                )}
                isAutoRouteLoading={isLoading(
                  'batchSource_batch_set_proxy_mode_auto',
                )}
                isAdminOnlyLoading={isLoading(
                  'batchSource_batch_set_admin_only_on',
                )}
                isPublicLoading={isLoading(
                  'batchSource_batch_set_admin_only_off',
                )}
                onEnable={() => requestBatchOperation('batch_enable')}
                onDisable={() => requestBatchOperation('batch_disable')}
                onDelete={() => requestBatchOperation('batch_delete')}
                onValidate={handleBatchValidation}
                onSetProxyMode={(proxyMode) =>
                  requestBatchOperation('batch_set_proxy_mode', { proxyMode })
                }
                isBrowseLoading={isLoading(
                  'batchSource_batch_set_browse_disabled',
                )}
                onSetBrowse={(browseDisabled) =>
                  requestBatchOperation('batch_set_browse_disabled', {
                    browseDisabled,
                  })
                }
                onSetAdminOnly={(adminOnly) =>
                  requestBatchOperation('batch_set_admin_only', { adminOnly })
                }
              />
            </AdminSelectionBar>
          )}
          {orderChanged && (
            <AdminSaveBarPanel
              message='排序已更改'
              saveLabel='保存排序'
              saving={isLoading('saveSourceOrder')}
              onSave={handleSaveOrder}
              onDiscard={resetOrder}
            />
          )}
        </AdminFloatingDock>
      )}

      <SourceValidationModal
        isOpen={showValidationModal}
        searchKeyword={searchKeyword}
        onSearchKeywordChange={setSearchKeyword}
        onClose={handleCloseValidationModal}
        onStart={handleStartValidation}
      />

      <ConfirmModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        onClose={() => {
          if (!batchPending) {
            setBatchError('');
            confirmModal.onCancel();
          }
        }}
        onConfirm={async () => {
          if (batchPending) return;
          setBatchError('');
          setBatchPending(true);
          try {
            await confirmModal.onConfirm();
          } catch (error) {
            setBatchError(getErrorMessage(error, '批量操作失败'));
          } finally {
            setBatchPending(false);
          }
        }}
        confirmText={isAnyBatchLoading ? '操作中...' : '确认'}
        confirmDisabled={batchPending || isAnyBatchLoading}
        cancelClassName={`px-4 py-2 text-sm font-medium ${buttonStyles.secondary}`}
        confirmClassName={`px-4 py-2 text-sm font-medium ${
          isAnyBatchLoading ? buttonStyles.disabled : buttonStyles.primary
        }`}
        containerClassName='max-w-md'
      >
        <p className='text-sm text-gray-600 dark:text-gray-400'>
          {confirmModal.message}
        </p>
        {batchError && (
          <p role='alert' className='mt-3 text-sm text-red-600'>
            {batchError}
          </p>
        )}
      </ConfirmModal>

      <ConfirmModal
        isOpen={!!deleteTarget}
        title='确认删除视频源'
        message={
          deleteTarget
            ? `确定要删除视频源「${deleteTarget.name}」吗？`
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

export default VideoSourceConfig;
